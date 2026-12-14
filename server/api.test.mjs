import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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

test("HTTP API creates, transitions and persists tasks", async () => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), "nexus-core-api-"));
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

    const createResponse = await fetch(baseUrl + "/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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

    const eventsResponse = await fetch(baseUrl + "/api/events");
    const events = (await eventsResponse.json()).events;
    assert.equal(events.some((event) => event.taskId === created.id && event.type === "task.created"), true);

    const persisted = JSON.parse(await readFile(path.join(dataDirectory, "nexus-store.json"), "utf8"));
    assert.equal(persisted.tasks.some((task) => task.id === created.id && task.status === "completed"), true);
  } finally {
    await stopChild(child);
    await rm(dataDirectory, { recursive: true, force: true });
  }
});
