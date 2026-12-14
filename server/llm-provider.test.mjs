import test from "node:test";
import assert from "node:assert/strict";
import { completeChat, getLlmProviderConfig, getLlmProviderStatus } from "./llm-provider.mjs";

test("provider stays unconfigured until a model is selected", () => {
  const status = getLlmProviderStatus({});
  assert.equal(status.ready, false);
  assert.equal(status.mode, "local");
  assert.match(status.reason, /NEXUS_LLM_MODEL/u);
});

test("local loopback provider can be configured without an API key", () => {
  const config = getLlmProviderConfig({
    NEXUS_LLM_BASE_URL: "http://127.0.0.1:11434/v1/",
    NEXUS_LLM_MODEL: "qwen-local",
  });
  assert.equal(config.configured, true);
  assert.equal(config.mode, "local");
  assert.equal(config.baseUrl, "http://127.0.0.1:11434/v1");
  assert.equal(config.apiKey, "");
});

test("cloud provider requires HTTPS and a server-side API key", () => {
  const insecure = getLlmProviderConfig({
    NEXUS_LLM_BASE_URL: "http://api.example.com/v1",
    NEXUS_LLM_MODEL: "model",
    NEXUS_LLM_API_KEY: "secret",
  });
  assert.equal(insecure.configured, false);
  assert.match(insecure.reason, /HTTPS/u);

  const missingKey = getLlmProviderConfig({
    NEXUS_LLM_BASE_URL: "https://api.example.com/v1",
    NEXUS_LLM_MODEL: "model",
  });
  assert.equal(missingKey.configured, false);
  assert.match(missingKey.reason, /API_KEY/u);
});

test("cloud provider rejects private and local hostnames", () => {
  const config = getLlmProviderConfig({
    NEXUS_LLM_BASE_URL: "https://metadata.google.internal/v1",
    NEXUS_LLM_MODEL: "model",
    NEXUS_LLM_API_KEY: "secret",
  });
  assert.equal(config.configured, false);
});

test("chat completion sends no tools and keeps the API key in the server request", async () => {
  let capturedUrl = "";
  let capturedOptions;
  const result = await completeChat([{ role: "user", content: "hello" }], {
    env: {
      NEXUS_LLM_BASE_URL: "http://127.0.0.1:11434/v1",
      NEXUS_LLM_MODEL: "test-model",
      NEXUS_LLM_API_KEY: "test-secret",
    },
    fetchImpl: async (url, options) => {
      capturedUrl = url;
      capturedOptions = options;
      return new Response(JSON.stringify({
        choices: [{ message: { content: "test response" } }],
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });

  assert.equal(capturedUrl, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(capturedOptions.headers.Authorization, "Bearer test-secret");
  const body = JSON.parse(capturedOptions.body);
  assert.equal(body.model, "test-model");
  assert.equal(Object.hasOwn(body, "tools"), false);
  assert.equal(result.content, "test response");
  assert.equal(result.model, "test-model");
});

test("provider errors do not expose upstream response bodies", async () => {
  await assert.rejects(
    completeChat([{ role: "user", content: "hello" }], {
      env: {
        NEXUS_LLM_BASE_URL: "http://127.0.0.1:11434/v1",
        NEXUS_LLM_MODEL: "test-model",
      },
      fetchImpl: async () => new Response("secret upstream details", { status: 500 }),
    }),
    (error) => error.code === "agent_provider_error" && !error.message.includes("secret upstream details"),
  );
});
