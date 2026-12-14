import test from "node:test";
import assert from "node:assert/strict";
import { getAllowedOrigins, RateLimiter, validateIncomingRequest } from "./security.mjs";

function makeRequest(overrides = {}) {
  return {
    method: "GET",
    url: "/api/health",
    headers: { host: "127.0.0.1:8787" },
    socket: { remoteAddress: "127.0.0.1" },
    ...overrides,
  };
}

test("accepts a loopback request from the local Vite origin", () => {
  const request = makeRequest({
    headers: {
      host: "127.0.0.1:8787",
      origin: "http://127.0.0.1:5173",
      "sec-fetch-site": "same-origin",
    },
  });
  assert.deepEqual(validateIncomingRequest(request, { port: 8787 }), { allowed: true });
});

test("rejects DNS-rebinding Host headers and non-loopback clients", () => {
  const hostAttack = makeRequest({ headers: { host: "attacker.example:8787" } });
  assert.equal(validateIncomingRequest(hostAttack, { port: 8787 }).code, "host_not_allowed");

  const remoteClient = makeRequest({ socket: { remoteAddress: "203.0.113.10" } });
  assert.equal(validateIncomingRequest(remoteClient, { port: 8787 }).code, "loopback_only");
});

test("rejects cross-origin browser requests and cross-site fetch metadata", () => {
  const badOrigin = makeRequest({
    headers: { host: "127.0.0.1:8787", origin: "https://attacker.example" },
  });
  assert.equal(validateIncomingRequest(badOrigin, { port: 8787 }).code, "origin_not_allowed");

  const crossSite = makeRequest({
    headers: { host: "127.0.0.1:8787", "sec-fetch-site": "cross-site" },
  });
  assert.equal(validateIncomingRequest(crossSite, { port: 8787 }).code, "cross_site_request");
});

test("requires JSON content type for state-changing requests", () => {
  const request = makeRequest({
    method: "POST",
    url: "/api/tasks",
    headers: { host: "127.0.0.1:8787", origin: "http://127.0.0.1:5173", "content-type": "text/plain" },
  });
  assert.equal(validateIncomingRequest(request, { port: 8787 }).code, "json_required");
});

test("rejects unsafe allowed-origin configuration", () => {
  assert.throws(() => getAllowedOrigins("https://example.com"));
  assert.throws(() => getAllowedOrigins("*"));
  assert.deepEqual([...getAllowedOrigins("http://localhost:5173")], ["http://localhost:5173"]);
});

test("rate limiter caps reads and writes and expires old windows", () => {
  const limiter = new RateLimiter({ windowMs: 1000, readLimit: 2, writeLimit: 1 });
  assert.equal(limiter.consume("127.0.0.1", "GET", 1000).allowed, true);
  assert.equal(limiter.consume("127.0.0.1", "GET", 1001).allowed, true);
  assert.equal(limiter.consume("127.0.0.1", "GET", 1002).allowed, false);

  assert.equal(limiter.consume("127.0.0.1", "POST", 1000).allowed, true);
  const blocked = limiter.consume("127.0.0.1", "POST", 1001);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 1);
  assert.equal(limiter.consume("127.0.0.1", "POST", 2000).allowed, true);
});

test("requires an explicit allowed Origin for state-changing requests", () => {
  const missingOrigin = makeRequest({
    method: "POST",
    url: "/api/tasks",
    headers: { host: "127.0.0.1:8787", "content-type": "application/json" },
  });
  assert.equal(validateIncomingRequest(missingOrigin, { port: 8787 }).code, "origin_required");
});
