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
    const migratedStore = JSON.parse(await readFile(newFile, "utf8"));
    assert.equal(migratedStore.schemaVersion, 2);
    assert.equal(migratedStore.ownerId, null);
    assert.equal(migratedStore.projects[0].id, "legacy-project");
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


test("binds workspace records to one owner and rejects another owner", async () => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), "nexus-store-owner-"));
  try {
    const moduleUrl = new URL("./store.mjs", import.meta.url).href;
    const ownerId = "11111111-1111-4111-8111-111111111111";
    const otherOwnerId = "22222222-2222-4222-8222-222222222222";
    const script = `import { initializeStore, bindStoreOwner, getOwnerSnapshot, transactForOwner } from ${JSON.stringify(moduleUrl)};
await initializeStore();
await bindStoreOwner(${JSON.stringify(ownerId)});
const snapshot = getOwnerSnapshot(${JSON.stringify(ownerId)});
let readDenied = false;
let writeDenied = false;
let rebindDenied = false;
try { getOwnerSnapshot(${JSON.stringify(otherOwnerId)}); } catch (error) { readDenied = error.code === "store_owner_mismatch"; }
try { await transactForOwner(${JSON.stringify(otherOwnerId)}, (draft) => { draft.projects.length = 0; }); } catch (error) { writeDenied = error.code === "store_owner_mismatch"; }
try { await bindStoreOwner(${JSON.stringify(otherOwnerId)}); } catch (error) { rebindDenied = error.code === "store_owner_mismatch"; }
const persisted = JSON.parse(await (await import("node:fs/promises")).readFile((await import("node:path")).join(${JSON.stringify(dataDirectory)}, "nexus-store.json"), "utf8"));
process.stdout.write(JSON.stringify({
  ownerId: snapshot.ownerId,
  allRecordsBound: [...snapshot.projects, ...snapshot.tasks, ...snapshot.events].every((record) => record.ownerId === ${JSON.stringify(ownerId)}),
  readDenied,
  writeDenied,
  rebindDenied,
  persistedOwnerId: persisted.ownerId,
}));
`;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: process.cwd(),
      env: { ...process.env, NEXUS_DATA_DIR: dataDirectory },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.ownerId, ownerId);
    assert.equal(output.persistedOwnerId, ownerId);
    assert.equal(output.allRecordsBound, true);
    assert.equal(output.readDenied, true);
    assert.equal(output.writeDenied, true);
    assert.equal(output.rebindDenied, true);
  } finally {
    await rm(dataDirectory, { recursive: true, force: true });
  }
});


test("detects a bound record owner even if the top-level owner marker is missing", async () => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), "nexus-store-owner-marker-"));
  try {
    const moduleUrl = new URL("./store.mjs", import.meta.url).href;
    const ownerId = "55555555-5555-4555-8555-555555555555";
    const prepareScript = `import { initializeStore, bindStoreOwner, storageInfo } from ${JSON.stringify(moduleUrl)};
import { readFile, writeFile } from "node:fs/promises";
await initializeStore();
await bindStoreOwner(${JSON.stringify(ownerId)});
const state = JSON.parse(await readFile(storageInfo.file, "utf8"));
state.ownerId = null;
await writeFile(storageInfo.file, JSON.stringify(state));
`;
    const prepared = spawnSync(process.execPath, ["--input-type=module", "-e", prepareScript], {
      cwd: process.cwd(),
      env: { ...process.env, NEXUS_DATA_DIR: dataDirectory },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(prepared.status, 0, prepared.stderr);

    const inspectScript = `import { initializeStore, getStoreOwnerId } from ${JSON.stringify(moduleUrl)};
await initializeStore();
process.stdout.write(getStoreOwnerId() || "none");
`;
    const inspected = spawnSync(process.execPath, ["--input-type=module", "-e", inspectScript], {
      cwd: process.cwd(),
      env: { ...process.env, NEXUS_DATA_DIR: dataDirectory },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(inspected.status, 0, inspected.stderr);
    assert.equal(inspected.stdout, ownerId);
  } finally {
    await rm(dataDirectory, { recursive: true, force: true });
  }
});
