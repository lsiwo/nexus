import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AuditLog } from "./audit.mjs";

const actorId = "11111111-1111-4111-8111-111111111111";
const requestIds = [
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
  "44444444-4444-4444-8444-444444444444",
];

async function withAudit(callback, options = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "nexus-audit-test-"));
  try {
    const log = new AuditLog({ file: path.join(directory, "nexus-audit.jsonl"), ...options });
    await log.initialize();
    await callback(log, directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("writes serialized, hash-chained audit records and verifies them on restart", async () => {
  await withAudit(async (log, directory) => {
    const results = await Promise.all([
      log.append({ type: "auth.owner.created", actorId, targetId: actorId, requestId: requestIds[0], decision: "allowed" }),
      log.append({ type: "auth.login.accepted", actorId, targetId: actorId, requestId: requestIds[1], decision: "allowed" }),
      log.append({ type: "auth.logout", actorId, targetId: actorId, requestId: requestIds[2], decision: "allowed" }),
    ]);

    assert.deepEqual(results.map((item) => item.sequence), [1, 2, 3]);
    assert.equal(log.getStatus().sequence, 3);

    const file = path.join(directory, "nexus-audit.jsonl");
    const records = (await readFile(file, "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(records.map((record) => record.sequence), [1, 2, 3]);
    assert.equal(records[0].previousHash, "0".repeat(64));
    assert.equal(records[1].previousHash, records[0].hash);
    assert.equal(records[2].previousHash, records[1].hash);
    assert.equal(records.every((record) => record.actorId === actorId), true);
    assert.equal(records.some((record) => JSON.stringify(record).includes("password")), false);

    if (process.platform !== "win32") {
      assert.equal((await stat(file)).mode & 0o777, 0o600);
      assert.equal((await stat(directory)).mode & 0o777, 0o700);
    }

    const restarted = new AuditLog({ file });
    const status = await restarted.initialize();
    assert.equal(status.sequence, 3);
    assert.equal(status.headHash, records[2].hash);
  });
});

test("records denied agent proposals by safe category and verifies mixed legacy/new hash chains", async () => {
  await withAudit(async (log, directory) => {
    const secret = "synthetic-agent-secret-never-store";
    await log.append({
      type: "auth.login.accepted",
      actorId,
      requestId: requestIds[0],
      decision: "allowed",
    });
    await log.append({
      type: "agent.tool.authorization_denied",
      actorId,
      requestId: requestIds[1],
      decision: "denied",
      toolCategory: "shell",
    });

    const file = path.join(directory, "nexus-audit.jsonl");
    const records = (await readFile(file, "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line));
    assert.equal(Object.hasOwn(records[0], "toolCategory"), false);
    assert.equal(records[1].toolCategory, "shell");
    assert.equal(records[1].previousHash, records[0].hash);
    assert.equal(JSON.stringify(records).includes(secret), false);
    assert.equal(JSON.stringify(records).includes("shell.execute"), false);

    const restarted = new AuditLog({ file });
    const status = await restarted.initialize();
    assert.equal(status.sequence, 2);
    const denied = restarted.list({ type: "agent.tool.authorization_denied" });
    assert.equal(denied.total, 1);
    assert.equal(denied.events[0].toolCategory, "shell");
  });
});

test("rejects tampered, truncated, and malformed audit logs", async () => {
  await withAudit(async (log, directory) => {
    const file = path.join(directory, "nexus-audit.jsonl");
    await log.append({ type: "auth.login.accepted", actorId, requestId: requestIds[0], decision: "allowed" });
    const original = await readFile(file, "utf8");
    await writeFile(file, original.replace("auth.login.accepted", "auth.login.rejected"));
    const tampered = new AuditLog({ file });
    await assert.rejects(tampered.initialize(), /integrity verification failed/u);

    await writeFile(file, "{truncated");
    const truncated = new AuditLog({ file });
    await assert.rejects(truncated.initialize(), /incomplete record/u);
  });
});

test("rejects arbitrary fields, non-allowlisted events, and invalid identities", async () => {
  await withAudit(async (log) => {
    await assert.rejects(
      log.append({ type: "auth.login.accepted", actorId, requestId: requestIds[0], decision: "allowed", password: "never-log-this" }),
      /unsupported fields/u,
    );
    await assert.rejects(
      log.append({ type: "shell.execute", actorId, requestId: requestIds[0], decision: "allowed" }),
      /not allowlisted/u,
    );
    await assert.rejects(
      log.append({ type: "auth.login.accepted", actorId: "not-a-uuid", requestId: requestIds[0], decision: "allowed" }),
      /actorId/u,
    );
    await assert.rejects(
      log.append({
        type: "agent.tool.authorization_denied",
        actorId,
        requestId: requestIds[0],
        decision: "allowed",
        toolCategory: "shell",
      }),
      /denied decision/u,
    );
    await assert.rejects(
      log.append({
        type: "agent.tool.authorization_denied",
        actorId,
        requestId: requestIds[0],
        decision: "denied",
        toolCategory: "arbitrary-secret",
      }),
      /allowlisted tool category/u,
    );
    await assert.rejects(
      log.append({
        type: "auth.login.accepted",
        actorId,
        requestId: requestIds[0],
        decision: "allowed",
        toolCategory: "shell",
      }),
      /only valid for agent/u,
    );
    assert.equal(log.getStatus().sequence, 0);
  });
});

test("stops appending at the configured size limit", async () => {
  await withAudit(async (log) => {
    let sizeLimitReached = false;
    for (let index = 0; index < 20; index += 1) {
      try {
        await log.append({
          type: "auth.login.rejected",
          requestId: requestIds[index % requestIds.length],
          decision: "denied",
        });
      } catch (error) {
        sizeLimitReached = /size limit reached/u.test(error.message);
        break;
      }
    }
    assert.equal(sizeLimitReached, true);
  }, { maxBytes: 1024 });
});

test("refuses to follow a symlink as the audit log", async () => {
  if (process.platform === "win32") return;
  const directory = await mkdtemp(path.join(os.tmpdir(), "nexus-audit-symlink-"));
  try {
    const target = path.join(directory, "target.jsonl");
    const link = path.join(directory, "nexus-audit.jsonl");
    await writeFile(target, "");
    await symlink(target, link);
    const log = new AuditLog({ file: link });
    await assert.rejects(log.initialize(), /regular file, not a symlink/u);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("filters, paginates, and exports only validated audit events", async () => {
  await withAudit(async (log) => {
    await log.append({ type: "auth.owner.created", actorId, requestId: requestIds[0], decision: "allowed" });
    await log.append({ type: "auth.login.rejected", requestId: requestIds[1], decision: "denied" });
    await log.append({ type: "auth.login.accepted", actorId, requestId: requestIds[2], decision: "allowed" });

    const rejected = log.list({ type: "auth.login.rejected" });
    assert.equal(rejected.total, 1);
    assert.equal(rejected.events[0].type, "auth.login.rejected");

    const allowed = log.list({ decision: "allowed", limit: 1 });
    assert.equal(allowed.total, 2);
    assert.equal(allowed.events[0].type, "auth.login.accepted");

    const next = log.list({ decision: "allowed", limit: 1, offset: 1 });
    assert.equal(next.events[0].type, "auth.owner.created");

    const exported = log.exportRecords();
    assert.equal(exported.schemaVersion, 2);
    assert.equal(exported.events.length, 3);
    assert.equal(exported.events.some((record) => Object.hasOwn(record, "password")), false);

    assert.throws(() => log.list({ type: "shell.execute" }), /not allowlisted/u);
    assert.throws(() => log.list({ limit: 201 }), /limit/u);
    assert.throws(() => log.list({ raw: true }), /unsupported fields/u);
  });
});
