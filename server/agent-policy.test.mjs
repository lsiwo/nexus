import test from "node:test";
import assert from "node:assert/strict";
import { authorizeToolRequest, getAgentExecutionStatus } from "./agent-policy.mjs";

test("agent execution is explicitly disabled and exposes no registered tools", () => {
  const status = getAgentExecutionStatus();
  assert.equal(status.enabled, false);
  assert.equal(status.executionAvailable, false);
  assert.equal(status.policy, "default-deny");
  assert.deepEqual(status.registeredTools, []);
  assert.match(status.reason, /sandbox isolation/u);
});

test("default-deny policy rejects every proposed tool category", () => {
  const proposals = [
    { tool: "shell.execute", arguments: { command: "whoami" } },
    { tool: "filesystem.read", arguments: { path: "/etc/passwd" } },
    { tool: "filesystem.write", arguments: { path: "../outside", content: "x" } },
    { tool: "network.fetch", arguments: { url: "http://127.0.0.1/" } },
    { tool: "browser.navigate", arguments: { url: "https://example.com" } },
    { tool: "email.send", arguments: { to: "someone@example.com" } },
    { tool: "unknown.tool", arguments: {} },
    null,
    "shell.execute",
  ];

  for (const proposal of proposals) {
    const decision = authorizeToolRequest(proposal);
    assert.equal(decision.allowed, false);
    assert.equal(decision.code, "agent_execution_disabled");
  }
});

test("tool authorization does not echo untrusted arguments or secrets", () => {
  const secret = "synthetic-secret-must-not-appear";
  const decision = authorizeToolRequest({
    tool: "shell.execute",
    arguments: { command: "echo " + secret },
    apiKey: secret,
  });
  assert.equal(JSON.stringify(decision).includes(secret), false);
  assert.equal(Object.hasOwn(decision, "arguments"), false);
});
