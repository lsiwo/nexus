import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readFile } from "node:fs/promises";
import path from "node:path";

const ZERO_HASH = "0".repeat(64);
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const HASH_PATTERN = /^[0-9a-f]{64}$/u;
const ALLOWED_TYPES = new Set([
  "auth.owner.created",
  "auth.login.accepted",
  "auth.login.rejected",
  "auth.login.rate_limited",
  "auth.setup.rate_limited",
  "auth.setup.recovery_blocked",
  "auth.logout",
  "agent.tool.authorization_denied",
]);
const ALLOWED_DECISIONS = new Set(["allowed", "denied", "rate_limited"]);
const ALLOWED_TOOL_CATEGORIES = new Set([
  "shell",
  "filesystem_read",
  "filesystem_write",
  "network",
  "browser",
  "messaging",
  "calendar",
  "payments",
  "unknown",
]);
const AGENT_DENIAL_TYPE = "agent.tool.authorization_denied";
const INPUT_KEYS = new Set(["type", "actorId", "requestId", "targetId", "decision", "toolCategory"]);
const RECORD_KEYS = new Set([
  "sequence",
  "timestamp",
  "type",
  "actorId",
  "requestId",
  "targetId",
  "decision",
  "previousHash",
  "hash",
]);
const RECORD_KEYS_WITH_TOOL_CATEGORY = new Set([...RECORD_KEYS, "toolCategory"]);

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function makePayload(sequence, timestamp, event, previousHash) {
  const payload = {
    sequence,
    timestamp,
    type: event.type,
    actorId: event.actorId,
    requestId: event.requestId,
    targetId: event.targetId,
    decision: event.decision,
    previousHash,
  };
  if (event.toolCategory !== undefined) payload.toolCategory = event.toolCategory;
  return payload;
}

function normalizeEvent(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Audit event must be an object.");
  }
  const keys = Object.keys(input);
  if (keys.some((key) => !INPUT_KEYS.has(key))) {
    throw new TypeError("Audit event contains unsupported fields.");
  }
  if (!ALLOWED_TYPES.has(input.type)) {
    throw new TypeError("Audit event type is not allowlisted.");
  }
  if (typeof input.requestId !== "string" || !UUID_PATTERN.test(input.requestId)) {
    throw new TypeError("Audit event requires a valid requestId.");
  }
  if (!ALLOWED_DECISIONS.has(input.decision)) {
    throw new TypeError("Audit event decision is invalid.");
  }
  const actorId = input.actorId ?? null;
  const targetId = input.targetId ?? null;
  if (actorId !== null && (typeof actorId !== "string" || !UUID_PATTERN.test(actorId))) {
    throw new TypeError("Audit actorId must be a UUID or null.");
  }
  if (targetId !== null && (typeof targetId !== "string" || !UUID_PATTERN.test(targetId))) {
    throw new TypeError("Audit targetId must be a UUID or null.");
  }

  let toolCategory;
  if (input.type === AGENT_DENIAL_TYPE) {
    if (input.decision !== "denied") {
      throw new TypeError("Agent authorization audit events must record a denied decision.");
    }
    if (!ALLOWED_TOOL_CATEGORIES.has(input.toolCategory)) {
      throw new TypeError("Agent authorization audit event requires an allowlisted tool category.");
    }
    toolCategory = input.toolCategory;
  } else if (input.toolCategory !== undefined) {
    throw new TypeError("Tool category is only valid for agent authorization audit events.");
  }

  return {
    type: input.type,
    actorId,
    requestId: input.requestId,
    targetId,
    decision: input.decision,
    ...(toolCategory === undefined ? {} : { toolCategory }),
  };
}

function verifyRecord(record, expectedSequence, previousHash) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new Error("Audit log contains a non-object record.");
  }
  const keys = Object.keys(record);
  const hasToolCategory = Object.hasOwn(record, "toolCategory");
  const expectedKeys = hasToolCategory ? RECORD_KEYS_WITH_TOOL_CATEGORY : RECORD_KEYS;
  if (keys.length !== expectedKeys.size || keys.some((key) => !expectedKeys.has(key))) {
    throw new Error("Audit log record has an invalid schema.");
  }
  if (record.type === AGENT_DENIAL_TYPE) {
    if (!hasToolCategory || !ALLOWED_TOOL_CATEGORIES.has(record.toolCategory) || record.decision !== "denied") {
      throw new Error("Agent authorization audit record has an invalid tool category or decision.");
    }
  } else if (hasToolCategory) {
    throw new Error("Non-agent audit record cannot contain a tool category.");
  }
  if (!Number.isSafeInteger(record.sequence) || record.sequence !== expectedSequence) {
    throw new Error("Audit log sequence is discontinuous.");
  }
  if (
    typeof record.timestamp !== "string" ||
    !Number.isFinite(Date.parse(record.timestamp)) ||
    new Date(record.timestamp).toISOString() !== record.timestamp
  ) {
    throw new Error("Audit log timestamp is invalid.");
  }
  if (!ALLOWED_TYPES.has(record.type) || !ALLOWED_DECISIONS.has(record.decision)) {
    throw new Error("Audit log contains an unknown event type or decision.");
  }
  if (record.actorId !== null && (typeof record.actorId !== "string" || !UUID_PATTERN.test(record.actorId))) {
    throw new Error("Audit log actorId is invalid.");
  }
  if (record.targetId !== null && (typeof record.targetId !== "string" || !UUID_PATTERN.test(record.targetId))) {
    throw new Error("Audit log targetId is invalid.");
  }
  if (typeof record.requestId !== "string" || !UUID_PATTERN.test(record.requestId)) {
    throw new Error("Audit log requestId is invalid.");
  }
  if (record.previousHash !== previousHash || !HASH_PATTERN.test(record.previousHash)) {
    throw new Error("Audit log hash chain is broken.");
  }
  if (typeof record.hash !== "string" || !HASH_PATTERN.test(record.hash)) {
    throw new Error("Audit log record hash is invalid.");
  }

  const event = {
    type: record.type,
    actorId: record.actorId,
    requestId: record.requestId,
    targetId: record.targetId,
    decision: record.decision,
    ...(hasToolCategory ? { toolCategory: record.toolCategory } : {}),
  };
  const payload = makePayload(record.sequence, record.timestamp, event, record.previousHash);
  if (sha256(JSON.stringify(payload)) !== record.hash) {
    throw new Error("Audit log integrity verification failed.");
  }
  return record.hash;
}

export class AuditLog {
  constructor({ file, maxBytes = DEFAULT_MAX_BYTES, now = () => new Date().toISOString() } = {}) {
    if (typeof file !== "string" || !file.trim()) {
      throw new TypeError("Audit log file path is required.");
    }
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024) {
      throw new TypeError("Audit log maxBytes must be an integer of at least 1024.");
    }
    if (typeof now !== "function") throw new TypeError("Audit log clock must be a function.");

    this.file = path.resolve(file);
    this.maxBytes = maxBytes;
    this.now = now;
    this.sequence = 0;
    this.previousHash = ZERO_HASH;
    this.records = [];
    this.initialized = false;
    this.writeQueue = Promise.resolve();
  }

  async initialize() {
    if (this.initialized) return this.getStatus();
    this.records = [];

    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    if (process.platform !== "win32") await chmod(path.dirname(this.file), 0o700);

    let content;
    try {
      const info = await lstat(this.file);
      if (!info.isFile() || info.isSymbolicLink()) {
        throw new Error("Audit log path must be a regular file, not a symlink.");
      }
      if (info.size > this.maxBytes) throw new Error("Audit log exceeds its configured size limit.");
      content = await readFile(this.file, "utf8");
      if (process.platform !== "win32") await chmod(this.file, 0o600);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      const handle = await open(this.file, "wx", 0o600);
      await handle.close();
      content = "";
    }

    if (content && !content.endsWith("\n")) {
      throw new Error("Audit log ends with an incomplete record.");
    }

    let sequence = 0;
    let previousHash = ZERO_HASH;
    const lines = content ? content.slice(0, -1).split("\n") : [];
    for (const line of lines) {
      if (!line) throw new Error("Audit log contains an empty record.");
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        throw new Error("Audit log contains invalid JSON.");
      }
      previousHash = verifyRecord(record, sequence + 1, previousHash);
      this.records.push(record);
      sequence += 1;
    }

    this.sequence = sequence;
    this.previousHash = previousHash;
    this.initialized = true;
    return this.getStatus();
  }

  getStatus() {
    if (!this.initialized) throw new Error("Audit log has not been initialized.");
    return { sequence: this.sequence, headHash: this.previousHash };
  }

  list(options = {}) {
    if (!this.initialized) throw new Error("Audit log has not been initialized.");
    if (!options || typeof options !== "object" || Array.isArray(options)) {
      throw new TypeError("Audit list options must be an object.");
    }
    const allowedKeys = new Set(["type", "decision", "limit", "offset"]);
    if (Object.keys(options).some((key) => !allowedKeys.has(key))) {
      throw new TypeError("Audit list options contain unsupported fields.");
    }
    if (options.type !== undefined && !ALLOWED_TYPES.has(options.type)) {
      throw new TypeError("Audit event type filter is not allowlisted.");
    }
    if (options.decision !== undefined && !ALLOWED_DECISIONS.has(options.decision)) {
      throw new TypeError("Audit decision filter is invalid.");
    }
    const limit = options.limit ?? 100;
    const offset = options.offset ?? 0;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      throw new TypeError("Audit list limit must be an integer from 1 to 200.");
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) {
      throw new TypeError("Audit list offset is invalid.");
    }

    const filtered = this.records.filter((record) =>
      (options.type === undefined || record.type === options.type) &&
      (options.decision === undefined || record.decision === options.decision)
    );
    const newestFirst = filtered.slice().reverse();
    return {
      events: structuredClone(newestFirst.slice(offset, offset + limit)),
      total: filtered.length,
      limit,
      offset,
    };
  }

  exportRecords() {
    if (!this.initialized) throw new Error("Audit log has not been initialized.");
    return {
      schemaVersion: 2,
      exportedAt: this.now(),
      events: structuredClone(this.records),
    };
  }

  append(input) {
    let event;
    try {
      event = normalizeEvent(input);
    } catch (error) {
      return Promise.reject(error);
    }
    const operation = this.writeQueue.then(async () => {
      if (!this.initialized) throw new Error("Audit log has not been initialized.");

      const timestamp = this.now();
      if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) {
        throw new Error("Audit log clock returned an invalid timestamp.");
      }
      const payload = makePayload(this.sequence + 1, timestamp, event, this.previousHash);
      const hash = sha256(JSON.stringify(payload));
      const line = JSON.stringify({ ...payload, hash }) + "\n";
      const current = await lstat(this.file);
      if (!current.isFile() || current.isSymbolicLink()) {
        throw new Error("Audit log path must remain a regular file, not a symlink.");
      }
      if (current.size + Buffer.byteLength(line, "utf8") > this.maxBytes) {
        throw new Error("Audit log size limit reached; archive and review the log before continuing.");
      }

      const flags = constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW || 0);
      const handle = await open(this.file, flags, 0o600);
      try {
        await handle.writeFile(line, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      if (process.platform !== "win32") await chmod(this.file, 0o600);

      const record = { ...payload, hash };
      this.records.push(record);
      this.sequence += 1;
      this.previousHash = hash;
      return { sequence: this.sequence, hash };
    });
    this.writeQueue = operation.catch(() => undefined);
    return operation;
  }
}
