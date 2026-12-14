import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import { readFile, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

async function reservePort() {
  const probe = createNetServer();
  await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const address = probe.address();
  if (!address || typeof address === "string") {
    throw new Error("Не удалось получить свободный порт для API-теста.");
  }
  const port = address.port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForApi(child, baseUrl) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error("NEXUS API завершился до запуска (код " + child.exitCode + ").");
    }
    try {
      const response = await fetch(baseUrl + "/api/health");
      if (response.ok) return;
    } catch {
      // The server is still starting.
    }
    await delay(100);
  }
  throw new Error("NEXUS API не запустился за 5 секунд.");
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await Promise.race([exited, delay(3000)]);
}

test("blocks production startup until authentication and authorization exist", () => {
  const result = spawnSync(process.execPath, ["server/index.mjs"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: "production",
      API_PORT: "8787",
      NEXUS_DATA_DIR: path.join(os.tmpdir(), "nexus-production-must-not-start"),
    },
    encoding: "utf8",
    timeout: 3000,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Публичный production-запуск NEXUS заблокирован/u);
});

test("HTTP API creates, transitions and persists tasks with security controls", async () => {
  const dataDirectory = path.join(os.tmpdir(), "nexus-core-api-" + randomUUID());
  const port = await reservePort();
  const baseUrl = "http://127.0.0.1:" + port;
  let child;
  let serverOutput = "";
  let serverError = "";

  try {
    child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        API_PORT: String(port),
        NEXUS_DATA_DIR: dataDirectory,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { serverOutput += chunk; });
    child.stderr.on("data", (chunk) => { serverError += chunk; });

    await waitForApi(child, baseUrl);
    await delay(50);
    const setupToken = serverOutput.match(/Одноразовый код первичной настройки: ([A-Za-z0-9_-]{43})/u)?.[1];
    assert.ok(setupToken, "API must print a one-time first-run setup code to its local terminal");

    const healthResponse = await fetch(baseUrl + "/api/health");
    const health = await healthResponse.json();
    assert.equal(health.status, "ok");
    assert.equal(health.authentication, "single-owner-session-cookie");
    assert.equal(health.networkScope, "loopback-only");
    assert.equal(healthResponse.headers.get("x-content-type-options"), "nosniff");
    assert.equal(healthResponse.headers.get("x-frame-options"), "DENY");
    assert.equal(healthResponse.headers.get("content-security-policy")?.includes("default-src 'none'"), true);

    const initialAuthStatus = await fetch(baseUrl + "/api/auth/status");
    const initialAuth = await initialAuthStatus.json();
    assert.equal(initialAuth.setupRequired, true);
    assert.equal(initialAuth.bootstrapToken, undefined);

    const unauthenticatedTasks = await fetch(baseUrl + "/api/tasks");
    assert.equal(unauthenticatedTasks.status, 401);
    const unauthenticatedAudit = await fetch(baseUrl + "/api/audit");
    assert.equal(unauthenticatedAudit.status, 401);

    const weakSetup = await fetch(baseUrl + "/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" },
      body: JSON.stringify({ username: "owner", password: "short", setupToken }),
    });
    assert.equal(weakSetup.status, 422);

    const setupResponse = await fetch(baseUrl + "/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" },
      body: JSON.stringify({ username: "owner", password: "test password test password", setupToken }),
    });
    assert.equal(setupResponse.status, 201);
    const setupPayload = await setupResponse.json();
    const ownerId = setupPayload.user.id;
    assert.match(ownerId, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu);
    const sessionCookie = setupResponse.headers.get("set-cookie")?.split(";")[0];
    assert.ok(sessionCookie);
    const agentStatus = await fetch(baseUrl + "/api/agent/status", { headers: { Cookie: sessionCookie } });
    assert.equal(agentStatus.status, 200);
    const agentStatusPayload = await agentStatus.json();
    assert.equal(agentStatusPayload.agent.enabled, false);
    assert.equal(agentStatusPayload.agent.executionAvailable, false);
    assert.deepEqual(agentStatusPayload.agent.registeredTools, []);

    const deniedTool = await fetch(baseUrl + "/api/agent/tools/authorize", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173", Cookie: sessionCookie },
      body: JSON.stringify({ tool: "shell.execute", arguments: { command: "whoami" } }),
    });
    assert.equal(deniedTool.status, 403);
    assert.equal((await deniedTool.json()).decision.code, "agent_execution_disabled");

    const unauthenticatedAgentStatus = await fetch(baseUrl + "/api/agent/status");
    assert.equal(unauthenticatedAgentStatus.status, 401);

    const auditFile = path.join(dataDirectory, "nexus-audit.jsonl");
    let auditRecords = (await readFile(auditFile, "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line));
    assert.equal(auditRecords.some((record) => record.type === "auth.owner.created" && record.actorId === ownerId), true);
    assert.equal((await stat(auditFile)).mode & 0o777, 0o600);

    const filteredAuditResponse = await fetch(baseUrl + "/api/audit?type=auth.owner.created", { headers: { Cookie: sessionCookie } });
    assert.equal(filteredAuditResponse.status, 200);
    const filteredAudit = await filteredAuditResponse.json();
    assert.equal(filteredAudit.total, 1);
    assert.equal(filteredAudit.events[0].type, "auth.owner.created");

    const invalidAuditFilter = await fetch(baseUrl + "/api/audit?limit=not-a-number", { headers: { Cookie: sessionCookie } });
    assert.equal(invalidAuditFilter.status, 400);
    assert.equal((await invalidAuditFilter.json()).error.code, "invalid_audit_filter");

    const auditExport = await fetch(baseUrl + "/api/audit/export", { headers: { Cookie: sessionCookie } });
    assert.equal(auditExport.status, 200);
    assert.equal((auditExport.headers.get("content-disposition") || "").includes('filename="nexus-audit.json"'), true);
    assert.equal((await auditExport.json()).events.length, 1);

    const authenticatedStatus = await fetch(baseUrl + "/api/auth/status", { headers: { Cookie: sessionCookie } });
    assert.equal((await authenticatedStatus.json()).authenticated, true);

    const meResponse = await fetch(baseUrl + "/api/auth/me", { headers: { Cookie: sessionCookie } });
    assert.equal((await meResponse.json()).user.username, "owner");

    const wrongLogin = await fetch(baseUrl + "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" },
      body: JSON.stringify({ username: "owner", password: "wrong-password-value" }),
    });
    assert.equal(wrongLogin.status, 401);
    auditRecords = (await readFile(auditFile, "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line));
    assert.equal(auditRecords.some((record) => record.type === "auth.login.rejected" && record.decision === "denied"), true);

    const duplicateSetup = await fetch(baseUrl + "/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" },
      body: JSON.stringify({ username: "attacker", password: "test password test password", setupToken }),
    });
    assert.equal(duplicateSetup.status, 409);

    const crossOrigin = await fetch(baseUrl + "/api/tasks", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://attacker.example",
      },
      body: JSON.stringify({ title: "Запрос с чужого сайта" }),
    });
    assert.equal(crossOrigin.status, 403);
    assert.equal((await crossOrigin.json()).error.code, "origin_not_allowed");

    const crossSite = await fetch(baseUrl + "/api/tasks", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:5173",
        "Sec-Fetch-Site": "cross-site",
      },
      body: JSON.stringify({ title: "Запрос из cross-site контекста" }),
    });
    assert.equal(crossSite.status, 403);

    const wrongContentType = await fetch(baseUrl + "/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "text/plain", Origin: "http://127.0.0.1:5173" },
      body: JSON.stringify({ title: "Неправильный Content-Type" }),
    });
    assert.equal(wrongContentType.status, 415);

    const malformedJson = await fetch(baseUrl + "/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173", Cookie: sessionCookie },
      body: "{invalid",
    });
    assert.equal(malformedJson.status, 400);

    const oversized = await fetch(baseUrl + "/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173", Cookie: sessionCookie },
      body: JSON.stringify({ title: "Большой запрос", description: "x".repeat(40_000) }),
    });
    assert.equal(oversized.status, 413);

    const unknownField = await fetch(baseUrl + "/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173", Cookie: sessionCookie },
      body: JSON.stringify({ title: "Попытка передать лишнее", isAdmin: true }),
    });
    assert.equal(unknownField.status, 422);

    const createResponse = await fetch(baseUrl + "/api/tasks", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:5173",
        Cookie: sessionCookie,
      },
      body: JSON.stringify({
        title: "Создать интеграционный тест",
        projectId: "project_nexus",
      }),
    });
    assert.equal(createResponse.status, 201);
    const created = (await createResponse.json()).task;
    assert.equal(created.status, "queued");
    assert.equal(created.plan.length, 3);
    assert.equal(created.briefVersions[0].version, 1);
    assert.equal(created.briefVersions[0].createdBy, ownerId);

    const briefRevision = await fetch(baseUrl + "/api/tasks/" + created.id + "/brief", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173", Cookie: sessionCookie },
      body: JSON.stringify({
        expectedVersion: 1,
        goal: "Создать проверенный интеграционный тест",
        context: "Проверить полный цикл работы API и хранение данных.",
        constraints: ["Не использовать внешние сервисы."],
        acceptanceCriteria: ["Тесты проходят в CI.", "Данные привязаны к владельцу."],
      }),
    });
    const briefRevisionBody = await briefRevision.text();
    assert.equal(briefRevision.status, 200, briefRevisionBody + "\\n" + serverError);
    const revised = JSON.parse(briefRevisionBody).task;
    assert.equal(revised.briefVersions.length, 2);
    assert.equal(revised.briefVersions[0].goal, created.title);
    assert.equal(revised.briefVersions[1].version, 2);
    assert.equal(revised.briefVersions[1].createdBy, ownerId);
    assert.equal(revised.brief.acceptanceCriteria.length, 2);

    const staleBriefRevision = await fetch(baseUrl + "/api/tasks/" + created.id + "/brief", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173", Cookie: sessionCookie },
      body: JSON.stringify({ expectedVersion: 1, context: "Устаревшая редакция." }),
    });
    assert.equal(staleBriefRevision.status, 409);
    assert.equal((await staleBriefRevision.json()).error.code, "brief_version_conflict");

    const startedResponse = await fetch(baseUrl + "/api/tasks/" + created.id + "/status", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173", Cookie: sessionCookie },
      body: JSON.stringify({ status: "in_progress" }),
    });
    assert.equal(startedResponse.status, 200);
    const started = (await startedResponse.json()).task;
    assert.equal(started.status, "in_progress");
    assert.equal(started.plan[0].status, "in_progress");

    const completedResponse = await fetch(baseUrl + "/api/tasks/" + created.id + "/status", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173", Cookie: sessionCookie },
      body: JSON.stringify({ status: "completed" }),
    });
    assert.equal(completedResponse.status, 200);
    const completed = (await completedResponse.json()).task;
    assert.equal(completed.status, "completed");
    assert.equal(completed.plan.every((step) => step.status === "completed"), true);

    const invalidTransition = await fetch(baseUrl + "/api/tasks/" + created.id + "/status", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173", Cookie: sessionCookie },
      body: JSON.stringify({ status: "in_progress" }),
    });
    assert.equal(invalidTransition.status, 409);

    const malformedId = await fetch(baseUrl + "/api/tasks/not-a-uuid", { headers: { Cookie: sessionCookie } });
    assert.equal(malformedId.status, 400);

    const invalidProjectFilter = await fetch(baseUrl + "/api/tasks?projectId=..%2Fother", { headers: { Cookie: sessionCookie } });
    assert.equal(invalidProjectFilter.status, 400);

    const extraStatusField = await fetch(baseUrl + "/api/tasks/" + created.id + "/status", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173", Cookie: sessionCookie },
      body: JSON.stringify({ status: "queued", isAdmin: true }),
    });
    assert.equal(extraStatusField.status, 422);

    const eventsResponse = await fetch(baseUrl + "/api/events", { headers: { Cookie: sessionCookie } });
    const events = (await eventsResponse.json()).events;
    assert.equal(events.some((event) => event.taskId === created.id && event.type === "task.created"), true);
    assert.equal(events.some((event) => event.taskId === created.id && event.type === "task.brief_updated" && event.briefVersion === 2), true);

    const persisted = JSON.parse(await readFile(path.join(dataDirectory, "nexus-store.json"), "utf8"));
    assert.equal(persisted.schemaVersion, 2);
    assert.equal(persisted.ownerId, ownerId);
    assert.equal(persisted.projects.every((project) => project.ownerId === ownerId), true);
    assert.equal(persisted.tasks.every((task) => task.ownerId === ownerId), true);
    assert.equal(persisted.events.every((event) => event.ownerId === ownerId), true);
    assert.equal(persisted.tasks.some((task) => task.id === created.id && task.status === "completed" && task.ownerId === ownerId && task.briefVersions.length === 2), true);
    const dataFileStat = await stat(path.join(dataDirectory, "nexus-store.json"));
    const directoryStat = await stat(dataDirectory);
    assert.equal(dataFileStat.mode & 0o777, 0o600);
    assert.equal(directoryStat.mode & 0o777, 0o700);

    const logoutResponse = await fetch(baseUrl + "/api/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173", Cookie: sessionCookie },
      body: "{}",
    });
    assert.equal(logoutResponse.status, 200);
    assert.match(logoutResponse.headers.get("set-cookie") || "", /Max-Age=0/u);
    const afterLogout = await fetch(baseUrl + "/api/tasks", { headers: { Cookie: sessionCookie } });
    assert.equal(afterLogout.status, 401);

    const loginAgain = await fetch(baseUrl + "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" },
      body: JSON.stringify({ username: "owner", password: "test password test password" }),
    });
    assert.equal(loginAgain.status, 200);
    auditRecords = (await readFile(auditFile, "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line));
    assert.equal(auditRecords.some((record) => record.type === "auth.login.accepted" && record.actorId === ownerId), true);
    const renewedCookie = loginAgain.headers.get("set-cookie")?.split(";")[0];
    assert.ok(renewedCookie);
    assert.notEqual(renewedCookie, sessionCookie);
    const renewedAccess = await fetch(baseUrl + "/api/tasks", { headers: { Cookie: renewedCookie } });
    assert.equal(renewedAccess.status, 200);
    const finalLogout = await fetch(baseUrl + "/api/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173", Cookie: renewedCookie },
      body: "{}",
    });
    assert.equal(finalLogout.status, 200);
    auditRecords = (await readFile(auditFile, "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line));
    assert.equal(auditRecords.some((record) => record.type === "auth.logout" && record.actorId === ownerId), true);
    assert.equal(auditRecords.every((record, index) => record.sequence === index + 1), true);
    assert.equal(auditRecords.some((record) => JSON.stringify(record).includes("test password test password")), false);
  } finally {
    await stopChild(child);
    await rm(dataDirectory, { recursive: true, force: true });
  }
});


test("refuses to create a replacement owner when workspace data is already bound", async () => {
  const dataDirectory = path.join(os.tmpdir(), "nexus-owner-recovery-" + randomUUID());
  const port = await reservePort();
  const baseUrl = "http://127.0.0.1:" + port;
  const storeModuleUrl = new URL("./store.mjs", import.meta.url).href;
  const ownerId = "33333333-3333-4333-8333-333333333333";
  let child;

  try {
    const prepareScript = `import { initializeStore, bindStoreOwner } from ${JSON.stringify(storeModuleUrl)};
await initializeStore();
await bindStoreOwner(${JSON.stringify(ownerId)});`;
    const prepared = spawnSync(process.execPath, ["--input-type=module", "-e", prepareScript], {
      cwd: process.cwd(),
      env: { ...process.env, NEXUS_DATA_DIR: dataDirectory },
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.equal(prepared.status, 0, prepared.stderr);

    let serverOutput = "";
    child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: process.cwd(),
      env: { ...process.env, API_PORT: String(port), NEXUS_DATA_DIR: dataDirectory },
      stdio: ["ignore", "pipe", "ignore"],
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { serverOutput += chunk; });

    await waitForApi(child, baseUrl);
    await delay(50);
    const setupToken = serverOutput.match(/Одноразовый код первичной настройки: ([A-Za-z0-9_-]{43})/u)?.[1];
    assert.ok(setupToken);

    const response = await fetch(baseUrl + "/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" },
      body: JSON.stringify({ username: "owner", password: "test password test password", setupToken }),
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, "owner_recovery_required");
    const recoveryAudit = (await readFile(path.join(dataDirectory, "nexus-audit.jsonl"), "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line));
    assert.equal(recoveryAudit.some((record) => record.type === "auth.setup.recovery_blocked" && record.decision === "denied"), true);
    await assert.rejects(stat(path.join(dataDirectory, "nexus-auth.json")), { code: "ENOENT" });
  } finally {
    await stopChild(child);
    await rm(dataDirectory, { recursive: true, force: true });
  }
});
