import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIRECTORY = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIRECTORY = path.resolve(SCRIPT_DIRECTORY, "../db/migrations");
const ADVISORY_LOCK_CLASS = 20261214;
const ADVISORY_LOCK_OBJECT = 1;

function quotePsqlIncludePath(value) {
  const normalized = path.resolve(value).replaceAll("\\", "/");
  if (normalized.includes("'") || normalized.includes("\n") || normalized.includes("\r")) {
    throw new Error("Migration path contains unsupported characters.");
  }
  return "'" + normalized + "'";
}

export function buildMigrationScript(migrations) {
  const lines = [
    `SELECT pg_advisory_lock(${ADVISORY_LOCK_CLASS}, ${ADVISORY_LOCK_OBJECT});`,
    "CREATE SCHEMA IF NOT EXISTS nexus;",
    `CREATE TABLE IF NOT EXISTS nexus.schema_migrations (
      version text PRIMARY KEY,
      checksum text NOT NULL CHECK (checksum ~ '^[a-f0-9]{64}$'),
      applied_at timestamptz NOT NULL DEFAULT now()
    );`,
  ];

  for (const migration of migrations) {
    if (!/^[0-9]{3}_[a-z0-9_]+\.sql$/u.test(migration.fileName)) {
      throw new Error("Invalid migration filename: " + migration.fileName);
    }
    if (!/^[a-f0-9]{64}$/u.test(migration.checksum)) {
      throw new Error("Invalid SHA-256 checksum for migration " + migration.fileName);
    }
    const version = migration.fileName.slice(0, -4);
    const variable = "migration_" + version + "_applied";
    const includePath = quotePsqlIncludePath(migration.filePath);

    lines.push(
      `DO $$
      DECLARE stored_checksum text;
      BEGIN
        SELECT checksum INTO stored_checksum
        FROM nexus.schema_migrations
        WHERE version = '${version}';
        IF FOUND AND stored_checksum <> '${migration.checksum}' THEN
          RAISE EXCEPTION 'Checksum mismatch for migration ${version}; refusing to continue.';
        END IF;
      END
      $$;`,
      `SELECT EXISTS (
        SELECT 1 FROM nexus.schema_migrations WHERE version = '${version}'
      ) AS ${variable} \\gset`,
      `\\if :${variable}`,
      `  \\echo 'Skipping already-applied migration ${version}'`,
      "\\else",
      "  BEGIN;",
      `  \\i ${includePath}`,
      `  INSERT INTO nexus.schema_migrations(version, checksum) VALUES ('${version}', '${migration.checksum}');`,
      "  COMMIT;",
      "\\endif",
    );
  }

  lines.push(
    `SELECT pg_advisory_unlock(${ADVISORY_LOCK_CLASS}, ${ADVISORY_LOCK_OBJECT});`,
  );
  return lines.join("\n") + "\n";
}

function runPsql(databaseUrl, input) {
  return new Promise((resolve, reject) => {
    let connectionArgument;
    let environment;
    try {
      const connectionUrl = new URL(databaseUrl);
      if (!["postgres:", "postgresql:"].includes(connectionUrl.protocol)) {
        throw new Error("DATABASE_URL must use postgres:// or postgresql://.");
      }
      const password = decodeURIComponent(connectionUrl.password);
      connectionUrl.password = "";
      connectionArgument = connectionUrl.toString();
      environment = { ...process.env, ...(password ? { PGPASSWORD: password } : {}) };
      delete environment.DATABASE_URL;
    } catch (error) {
      reject(error);
      return;
    }

    const child = spawn("psql", [
      "--no-psqlrc",
      "--set=ON_ERROR_STOP=1",
      "--dbname",
      connectionArgument,
    ], { stdio: ["pipe", "inherit", "inherit"], env: environment });

    child.once("error", (error) => {
      reject(new Error("Unable to start psql. Install PostgreSQL client tools and ensure psql is on PATH.", { cause: error }));
    });
    child.once("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error("PostgreSQL migration runner failed with psql exit code " + code + "."));
    });
    child.stdin.end(input);
  });
}

export async function runMigrations({ databaseUrl = process.env.DATABASE_URL, migrationsDirectory = MIGRATIONS_DIRECTORY } = {}) {
  if (typeof databaseUrl !== "string" || !databaseUrl.trim()) {
    throw new Error("DATABASE_URL is required; no database connection was attempted.");
  }

  const names = (await readdir(migrationsDirectory))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  const migrations = [];
  for (const fileName of names) {
    if (!/^[0-9]{3}_[a-z0-9_]+\.sql$/u.test(fileName)) {
      throw new Error("Invalid migration filename: " + fileName);
    }
    const filePath = path.resolve(migrationsDirectory, fileName);
    const content = await readFile(filePath);
    migrations.push({
      fileName,
      filePath,
      checksum: createHash("sha256").update(content).digest("hex"),
    });
  }

  await runPsql(databaseUrl, buildMigrationScript(migrations));
  return { appliedOrVerified: migrations.map(({ fileName }) => fileName) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runMigrations()
    .then(({ appliedOrVerified }) => {
      for (const fileName of appliedOrVerified) process.stdout.write("[NEXUS DB] verified " + fileName + "\n");
      if (appliedOrVerified.length === 0) process.stdout.write("[NEXUS DB] no migrations found\n");
    })
    .catch((error) => {
      process.stderr.write("[NEXUS DB] " + error.message + "\n");
      process.exitCode = 1;
    });
}
