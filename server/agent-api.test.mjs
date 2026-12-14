import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
  if (!address || typeof address === "string") throw new Error("Не удалось получить свободный порт.");
  const port = address.port;
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForApi(child, baseUrl) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error("NEXUS API завершился до запуска.");
    try {
      const response = await fetch(baseUrl + "/api/health");
      if (response.ok) return;
    } catch {
      // The API is still starting.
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

test("denied agent tool requests are audited without persisting arguments or secrets", async () => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), "nexus-agent-api-" + randomUUID()));
  const port = await reservePort();
  const baseUrl = "http://127.0.0.1:" + port;
  let child;
  let serverOutput = "";

  try {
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

    const setup = await fetch(baseUrl + "/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:5173" },
      body: JSON.stringify({
        username: "owner",
        password: "test password test password",
        setupToken,
      }),
    });
    assert.equal(setup.status, 201);
    const user = (await setup.json()).user;
    const cookie = setup.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);

    const secret = "synthetic-agent-secret-never-store";
    const response = await fetch(baseUrl + "/api/agent/tools/authorize", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:5173",
        Cookie: cookie,
      },
      body: JSON.stringify({
        tool: "shell.execute",
        arguments: { command: "echo " + secret },
        apiKey: secret,
      }),
    });
    assert.equal(response.status, 403);
    const payload = await response.json();
    assert.equal(payload.decision.allowed, false);
    assert.equal(payload.decision.code, "agent_execution_disabled");

    const auditFile = path.join(dataDirectory, "nexus-audit.jsonl");
    const records = (await readFile(auditFile, "utf8")).trimEnd().split("\n").map((line) => JSON.parse(line));
    const denied = records.find((record) => record.type === "agent.tool.authorization_denied");
    assert.ok(denied);
    assert.equal(denied.actorId, user.id);
    assert.equal(denied.decision, "denied");
    assert.equal(denied.toolCategory, "shell");
    assert.equal(JSON.stringify(records).includes(secret), false);
    assert.equal(JSON.stringify(records).includes("shell.execute"), false);
    assert.equal(JSON.stringify(records).includes("echo"), false);

    const auditResponse = await fetch(baseUrl + "/api/audit?type=agent.tool.authorization_denied", {
      headers: { Cookie: cookie },
    });
    assert.equal(auditResponse.status, 200);
    const auditPayload = await auditResponse.json();
    assert.equal(auditPayload.total, 1);
    assert.equal(auditPayload.events[0].toolCategory, "shell");
  } finally {
    await stopChild(child);
    await rm(dataDirectory, { recursive: true, force: true });
  }
});
