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
  assert.match(result.stderr, /запуск API в production заблокирован/u);
});

test("HTTP API creates, transitions and persists tasks with security controls", async () => {
  const dataDirectory = path.join(os.tmpdir(), "nexus-core-api-" + randomUUID());
  const port = await reservePort();
  const baseUrl = "http://127.0.0.1:" + port;
  let child;

  try {
    child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        API_PORT: String(port),
        NEXUS_DATA_DIR: dataDirectory,
      },
      stdio: "ignore",
    });

    await waitForApi(child, baseUrl);

    const healthResponse = await fetch(baseUrl + "/api/health");
    const health = await healthResponse.json();
    assert.equal(health.status, "ok");
    assert.equal(health.authentication, "not-enabled");
    assert.equal(health.networkScope, "loopback-only");
    assert.equal(healthResponse.headers.get("x-content-type-options"), "nosniff");
    assert.equal(healthResponse.headers.get("x-frame-options"), "DENY");
    assert.equal(healthResponse.headers.get("content-security-policy")?.includes("default-src 'none'"), true);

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
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ title: "Неправильный Content-Type" }),
    });
    assert.equal(wrongContentType.status, 415);

    const malformedJson = await fetch(baseUrl + "/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{invalid",
    });
    assert.equal(malformedJson.status, 400);

    const oversized = await fetch(baseUrl + "/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Большой запрос", description: "x".repeat(40_000) }),
    });
    assert.equal(oversized.status, 413);

    const unknownField = await fetch(baseUrl + "/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Попытка передать лишнее", isAdmin: true }),
    });
    assert.equal(unknownField.status, 422);

    const createResponse = await fetch(baseUrl + "/api/tasks", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:5173",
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

    const startedResponse = await fetch(baseUrl + "/api/tasks/" + created.id + "/status", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "in_progress" }),
    });
    assert.equal(startedResponse.status, 200);
    const started = (await startedResponse.json()).task;
    assert.equal(started.status, "in_progress");
    assert.equal(started.plan[0].status, "in_progress");

    const completedResponse = await fetch(baseUrl + "/api/tasks/" + created.id + "/status", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "completed" }),
    });
    assert.equal(completedResponse.status, 200);
    const completed = (await completedResponse.json()).task;
    assert.equal(completed.status, "completed");
    assert.equal(completed.plan.every((step) => step.status === "completed"), true);

    const invalidTransition = await fetch(baseUrl + "/api/tasks/" + created.id + "/status", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "in_progress" }),
    });
    assert.equal(invalidTransition.status, 409);

    const malformedId = await fetch(baseUrl + "/api/tasks/not-a-uuid");
    assert.equal(malformedId.status, 400);

    const invalidProjectFilter = await fetch(baseUrl + "/api/tasks?projectId=..%2Fother");
    assert.equal(invalidProjectFilter.status, 400);

    const extraStatusField = await fetch(baseUrl + "/api/tasks/" + created.id + "/status", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "queued", isAdmin: true }),
    });
    assert.equal(extraStatusField.status, 422);

    const eventsResponse = await fetch(baseUrl + "/api/events");
    const events = (await eventsResponse.json()).events;
    assert.equal(events.some((event) => event.taskId === created.id && event.type === "task.created"), true);

    const persisted = JSON.parse(await readFile(path.join(dataDirectory, "nexus-store.json"), "utf8"));
    assert.equal(persisted.tasks.some((task) => task.id === created.id && task.status === "completed"), true);
    const dataFileStat = await stat(path.join(dataDirectory, "nexus-store.json"));
    const directoryStat = await stat(dataDirectory);
    assert.equal(dataFileStat.mode & 0o777, 0o600);
    assert.equal(directoryStat.mode & 0o777, 0o700);
  } finally {
    await stopChild(child);
    await rm(dataDirectory, { recursive: true, force: true });
  }
});
