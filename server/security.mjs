import { isIP } from "node:net";

const DEFAULT_ALLOWED_ORIGINS = [
  "http://127.0.0.1:5173",
  "http://localhost:5173",
];

function isLoopbackAddress(address) {
  if (typeof address !== "string") return false;
  if (address === "::1" || address === "::ffff:127.0.0.1") return true;
  if (address.startsWith("::ffff:")) {
    return isLoopbackAddress(address.slice(7));
  }
  if (isIP(address) !== 4) return false;
  return address.split(".")[0] === "127";
}

function isLoopbackHostname(hostname) {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/gu, "");
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

export function getAllowedOrigins(raw = process.env.NEXUS_ALLOWED_ORIGINS) {
  const values = raw === undefined
    ? DEFAULT_ALLOWED_ORIGINS
    : raw.split(",").map((value) => value.trim()).filter(Boolean);

  const origins = new Set();
  for (const value of values) {
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error("NEXUS_ALLOWED_ORIGINS содержит некорректный origin.");
    }

    if (
      parsed.protocol !== "http:" ||
      parsed.username ||
      parsed.password ||
      parsed.origin !== value ||
      !isLoopbackHostname(parsed.hostname)
    ) {
      throw new Error("В локальном режиме разрешены только точные HTTP origins loopback-интерфейса.");
    }
    origins.add(parsed.origin);
  }

  return origins;
}

export function validateIncomingRequest(request, { port, allowedOrigins = getAllowedOrigins() }) {
  if (!isLoopbackAddress(request.socket?.remoteAddress)) {
    return { allowed: false, statusCode: 403, code: "loopback_only" };
  }

  const hostHeader = request.headers?.host;
  let host;
  try {
    host = new URL("http://" + hostHeader);
  } catch {
    return { allowed: false, statusCode: 421, code: "invalid_host" };
  }

  if (
    !isLoopbackHostname(host.hostname) ||
    host.port !== String(port) ||
    host.pathname !== "/" ||
    host.search ||
    host.hash ||
    host.username ||
    host.password
  ) {
    return { allowed: false, statusCode: 421, code: "host_not_allowed" };
  }

  const requestTarget = request.url || "/";
  if (
    !requestTarget.startsWith("/") ||
    requestTarget.startsWith("//") ||
    requestTarget.length > 2048 ||
    /[\u0000-\u001f\u007f]/u.test(requestTarget)
  ) {
    return { allowed: false, statusCode: 400, code: "invalid_request_target" };
  }

  const fetchSite = request.headers?.["sec-fetch-site"];
  if (fetchSite === "cross-site") {
    return { allowed: false, statusCode: 403, code: "cross_site_request" };
  }

  const origin = request.headers?.origin;
  if (origin !== undefined) {
    if (typeof origin !== "string" || !allowedOrigins.has(origin)) {
      return { allowed: false, statusCode: 403, code: "origin_not_allowed" };
    }
  }
  if ((request.method === "POST" || request.method === "PATCH") && origin === undefined) {
    return { allowed: false, statusCode: 403, code: "origin_required" };
  }

  if (request.method === "POST" || request.method === "PATCH") {
    const contentType = request.headers?.["content-type"] || "";
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/iu.test(contentType)) {
      return { allowed: false, statusCode: 415, code: "json_required" };
    }

    if (request.headers?.["sec-fetch-mode"] === "navigate") {
      return { allowed: false, statusCode: 403, code: "navigation_write_blocked" };
    }
  }

  return { allowed: true };
}

export class RateLimiter {
  constructor({
    windowMs = 60_000,
    readLimit = 120,
    writeLimit = 20,
    maxClients = 1024,
  } = {}) {
    this.windowMs = windowMs;
    this.readLimit = readLimit;
    this.writeLimit = writeLimit;
    this.maxClients = maxClients;
    this.clients = new Map();
  }

  consume(key, method, now = Date.now()) {
    const isRead = method === "GET";
    const limit = isRead ? this.readLimit : this.writeLimit;
    const bucketKey = key + (isRead ? ":read" : ":write");

    if (this.clients.size >= this.maxClients) {
      for (const [clientKey, bucket] of this.clients) {
        if (now - bucket.startedAt >= this.windowMs) this.clients.delete(clientKey);
      }
      if (this.clients.size >= this.maxClients && !this.clients.has(bucketKey)) {
        return { allowed: false, retryAfterSeconds: Math.ceil(this.windowMs / 1000) };
      }
    }

    let bucket = this.clients.get(bucketKey);

    if (!bucket || now - bucket.startedAt >= this.windowMs) {
      bucket = { startedAt: now, count: 0 };
      this.clients.set(bucketKey, bucket);
    }

    if (bucket.count >= limit) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.startedAt + this.windowMs - now) / 1000)),
      };
    }

    bucket.count += 1;
    return { allowed: true, remaining: limit - bucket.count };
  }
}
