import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

test("migrates legacy workspace JSON into the per-user data directory", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "nexus-store-migrate-"));
  try {
    const projectRoot = path.join(root, "legacy-project");
    const legacyDirectory = path.join(projectRoot, "data");
    const localAppData = path.join(root, "LocalAppData");
    const newDirectory = path.join(localAppData, "NEXUS", "data");
    const legacyFile = path.join(legacyDirectory, "nexus-store.json");
    const newFile = path.join(newDirectory, "nexus-store.json");
    await mkdir(legacyDirectory, { recursive: true });
    await mkdir(localAppData, { recursive: true });
    await writeFile(legacyFile, JSON.stringify({
      schemaVersion: 1,
      projects: [{ id: "legacy-project", name: "Migrated project" }],
      tasks: [],
      events: [],
    }));

    const moduleUrl = new URL("./store.mjs", import.meta.url).href;
    const script = `import { initializeStore, storageInfo } from ${JSON.stringify(moduleUrl)};
const snapshot = await initializeStore();
process.stdout.write(JSON.stringify({ file: storageInfo.file, projectName: snapshot.projects[0]?.name }));`;
    const environment = { ...process.env, LOCALAPPDATA: localAppData, NEXUS_DATA_DIR: "" };
    delete environment.XDG_DATA_HOME;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: projectRoot,
      env: environment,
      encoding: "utf8",
      timeout: 10_000,
    });

    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.file, newFile);
    assert.equal(output.projectName, "Migrated project");
    assert.equal(JSON.parse(await readFile(newFile, "utf8")).projects[0].id, "legacy-project");
    assert.equal(JSON.parse(await readFile(legacyFile, "utf8")).projects[0].id, "legacy-project");

    if (process.platform !== "win32") {
      assert.equal((await stat(newDirectory)).mode & 0o777, 0o700);
      assert.equal((await stat(newFile)).mode & 0o777, 0o600);
      assert.equal((await stat(legacyFile)).mode & 0o777, 0o600);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
