import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { createTask, reviseTaskBrief, transitionTask, TaskEngineError, TASK_STATUSES } from "./task-engine.mjs";
import { bindStoreOwner, getOwnerSnapshot, getStoreOwnerId, initializeStore, storageInfo, transactForOwner } from "./store.mjs";
import { getAllowedOrigins, RateLimiter, validateIncomingRequest } from "./security.mjs";
import { AuthError, AuthService } from "./auth.mjs";
import { AuditLog } from "./audit.mjs";
import { authorizeToolRequest, classifyToolRequest, getAgentExecutionStatus } from "./agent-policy.mjs";
import { getLlmProviderStatus } from "./llm-provider.mjs";
import { generateTaskPlan } from "./task-planner.mjs";
import path from "node:path";

const port = Number(process.env.API_PORT ?? "8787");
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error("API_PORT должен быть целым числом от 1024 до 65535.");
}

if (process.env.NODE_ENV === "production") {
  throw new Error("Публичный production-запуск NEXUS заблокирован до PostgreSQL, multi-tenant изоляции, TLS edge и независимого security review.");
}

const maxBodyBytes = 32 * 1024;
const allowedOrigins = getAllowedOrigins();
const rateLimiter = new RateLimiter({
  windowMs: 60_000,
  readLimit: 180,
  writeLimit: 20,
  maxClients: 1024,
});
const loginLimiter = new RateLimiter({
  windowMs: 15 * 60_000,
  readLimit: 30,
  writeLimit: 5,
  maxClients: 1024,
});
const setupLimiter = new RateLimiter({
  windowMs: 60 * 60_000,
  readLimit: 10,
  writeLimit: 3,
  maxClients: 1024,
});
const agentPlanLimiter = new RateLimiter({
  windowMs: 60_000,
  readLimit: 5,
  writeLimit: 4,
  maxClients: 256,
});
const activeAgentRuns = new Set();
const auth = new AuthService({
  file: path.join(path.dirname(storageInfo.file), "nexus-auth.json"),
  legacyFile: process.env.NEXUS_DATA_DIR ? null : path.join(process.cwd(), "data", "nexus-auth.json"),
});
const audit = new AuditLog({
  file: path.join(path.dirname(storageInfo.file), "nexus-audit.jsonl"),
});

function sendJson(response, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "Vary": "Origin",
    "X-Request-Id": response.requestId || randomUUID(),
    ...extraHeaders,
  });
  response.end(body);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;

  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBodyBytes) {
      tooLarge = true;
      continue;
    }
    chunks.push(chunk);
  }

  if (tooLarge) {
    throw new TaskEngineError("Размер запроса превышает 32 КБ.", 413, "payload_too_large");
  }
  if (size === 0) return {};

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new TaskEngineError("Тело запроса должно содержать корректный JSON.", 400, "invalid_json");
  }
}

function notFound(response) {
  sendJson(response, 404, {
    error: { code: "not_found", message: "Маршрут или объект не найден." },
  });
}

function invalidTaskId(rawId) {
  let taskId;
  try {
    taskId = decodeURIComponent(rawId);
  } catch {
    throw new TaskEngineError("Некорректный идентификатор задачи.", 400, "invalid_task_id");
  }

  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(taskId)) {
    throw new TaskEngineError("Некорректный идентификатор задачи.", 400, "invalid_task_id");
  }
  return taskId;
}

async function handleRequest(request, response) {
  const url = new URL(request.url || "/", "http://127.0.0.1");

  if (request.method === "GET" && url.pathname === "/api/health") {
    sendJson(response, 200, {
      status: "ok",
      service: "nexus-core-api",
      version: "0.5.0",
      storage: storageInfo.type,
      networkScope: "loopback-only",
      authentication: "single-owner-session-cookie",
      aiExecution: getLlmProviderStatus().ready ? "planning-only" : "not-configured",
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/auth/status") {
    sendJson(response, 200, auth.getStatus(request));
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/auth/setup") {
    const limit = setupLimiter.consume(request.socket.remoteAddress || "unknown", request.method);
    if (!limit.allowed) {
      await audit.append({ type: "auth.setup.rate_limited", requestId: request.requestId, decision: "rate_limited" });
      sendJson(response, 429, { error: { code: "setup_rate_limited", message: "Слишком много попыток первичной настройки." } }, { "Retry-After": String(limit.retryAfterSeconds) });
      return;
    }
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !["username", "password", "setupToken"].includes(key))) {
      throw new TaskEngineError("Ожидались только поля username, password и setupToken.", 422, "invalid_auth_payload");
    }
    if (getStoreOwnerId()) {
      await audit.append({ type: "auth.setup.recovery_blocked", requestId: request.requestId, decision: "denied" });
      throw new AuthError("Рабочие данные уже привязаны к прежней учётной записи, но её файл авторизации отсутствует. Создание нового владельца заблокировано для защиты данных; требуется восстановление прежней учётной записи.", 409, "owner_recovery_required");
    }
    const user = await auth.setupOwner(body.username, body.password, body.setupToken);
    await bindStoreOwner(user.id);
    await audit.append({ type: "auth.owner.created", actorId: user.id, targetId: user.id, requestId: request.requestId, decision: "allowed" });
    console.info("[NEXUS auth] first owner created", { requestId: request.requestId, userId: user.id });
    const session = auth.createSession();
    sendJson(response, 201, { user }, { "Set-Cookie": auth.cookie(session.token) });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/auth/login") {
    const limit = loginLimiter.consume(request.socket.remoteAddress || "unknown", request.method);
    if (!limit.allowed) {
      await audit.append({ type: "auth.login.rate_limited", requestId: request.requestId, decision: "rate_limited" });
      console.warn("[NEXUS auth] login rate limited", { requestId: request.requestId });
      sendJson(response, 429, { error: { code: "login_rate_limited", message: "Слишком много попыток входа. Попробуйте позже." } }, { "Retry-After": String(limit.retryAfterSeconds) });
      return;
    }
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => !["username", "password"].includes(key))) {
      throw new TaskEngineError("Ожидались только поля username и password.", 422, "invalid_auth_payload");
    }
    const user = await auth.verifyCredentials(body.username, body.password);
    if (!user) {
      await audit.append({ type: "auth.login.rejected", requestId: request.requestId, decision: "denied" });
      console.warn("[NEXUS auth] login rejected", { requestId: request.requestId, code: "invalid_credentials" });
      throw new AuthError("Неверное имя пользователя или пароль.", 401, "invalid_credentials");
    }
    await bindStoreOwner(user.id);
    await audit.append({ type: "auth.login.accepted", actorId: user.id, targetId: user.id, requestId: request.requestId, decision: "allowed" });
    console.info("[NEXUS auth] login accepted", { requestId: request.requestId, userId: user.id });
    const session = auth.createSession();
    sendJson(response, 200, { user }, { "Set-Cookie": auth.cookie(session.token) });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/auth/logout") {
    const user = auth.getSession(request);
    auth.destroySession(request);
    if (user) {
      await audit.append({ type: "auth.logout", actorId: user.id, targetId: user.id, requestId: request.requestId, decision: "allowed" });
      console.info("[NEXUS auth] logout", { requestId: request.requestId, userId: user.id });
    }
    sendJson(response, 200, { ok: true }, { "Set-Cookie": auth.clearCookie() });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/auth/me") {
    const user = auth.getSession(request);
    if (!user) throw new AuthError("Требуется войти в NEXUS.", 401, "authentication_required");
    sendJson(response, 200, { user });
    return;
  }

  const user = auth.getSession(request);
  if (!user) throw new AuthError("Требуется войти в NEXUS.", 401, "authentication_required");
  await bindStoreOwner(user.id);

  if (request.method === "GET" && url.pathname === "/api/agent/status") {
    sendJson(response, 200, { agent: getAgentExecutionStatus() });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/agents/status") {
    const provider = getLlmProviderStatus();
    sendJson(response, 200, {
      planner: {
        id: "task-planner",
        name: "Task Architect",
        ready: provider.ready,
        mode: provider.mode,
        model: provider.model,
        reason: provider.reason,
        toolsEnabled: false,
      },
      toolExecution: getAgentExecutionStatus(),
    });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/agents/plan") {
    const limit = agentPlanLimiter.consume(user.id, request.method);
    if (!limit.allowed) {
      sendJson(response, 429, {
        error: { code: "agent_rate_limited", message: "Слишком часто запускается ИИ-планировщик. Повторите попытку позже." },
      }, { "Retry-After": String(limit.retryAfterSeconds) });
      return;
    }
    if (activeAgentRuns.has(user.id)) {
      throw new TaskEngineError("Предыдущий запуск ИИ-агента ещё выполняется.", 409, "agent_run_in_progress");
    }

    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 || !Object.hasOwn(body, "taskId")) {
      throw new TaskEngineError("Ожидался объект только с полем taskId.", 422, "invalid_agent_payload");
    }
    const taskId = invalidTaskId(body.taskId);
    const snapshot = getOwnerSnapshot(user.id);
    const task = snapshot.tasks.find((item) => item.id === taskId && item.ownerId === user.id);
    if (!task) throw new TaskEngineError("Задача не найдена.", 404, "task_not_found");
    const briefVersion = task.briefVersions?.[task.briefVersions.length - 1]?.version || 1;

    activeAgentRuns.add(user.id);
    try {
      const agentPlan = await generateTaskPlan(task);
      const updated = await transactForOwner(user.id, (draft) => {
        const index = draft.tasks.findIndex((item) => item.id === taskId && item.ownerId === user.id);
        if (index < 0) throw new TaskEngineError("Задача не найдена.", 404, "task_not_found");
        const current = draft.tasks[index];
        const currentBriefVersion = current.briefVersions?.[current.briefVersions.length - 1]?.version || 1;
        if (currentBriefVersion !== briefVersion) {
          throw new TaskEngineError("Бриф изменился во время работы агента. Запустите планирование повторно.", 409, "agent_brief_conflict");
        }

        current.agentPlan = agentPlan;
        current.plan = agentPlan.steps.map((step, index) => ({
          id: step.id,
          title: step.title,
          description: step.description,
          deliverable: step.deliverable,
          acceptanceCriteria: step.acceptanceCriteria,
          status: "pending",
          order: index + 1,
        }));
        current.updatedAt = agentPlan.generatedAt;
        draft.events.unshift({
          id: randomUUID(),
          ownerId: user.id,
          type: "agent.plan.generated",
          taskId: current.id,
          title: current.title,
          createdAt: agentPlan.generatedAt,
        });
        draft.events = draft.events.slice(0, 500);
        return current;
      });
      sendJson(response, 200, { task: updated, agentPlan: updated.agentPlan });
    } finally {
      activeAgentRuns.delete(user.id);
    }
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/agent/tools/authorize") {
    const body = await readJson(request);
    const decision = authorizeToolRequest(body);
    await audit.append({
      type: "agent.tool.authorization_denied",
      actorId: user.id,
      requestId: request.requestId,
      decision: "denied",
      toolCategory: classifyToolRequest(body),
    });
    sendJson(response, 403, { decision });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/audit") {
    const rawLimit = url.searchParams.get("limit");
    const rawOffset = url.searchParams.get("offset");
    const limit = rawLimit === null ? 100 : /^\d{1,6}$/u.test(rawLimit) ? Number(rawLimit) : NaN;
    const offset = rawOffset === null ? 0 : /^\d{1,7}$/u.test(rawOffset) ? Number(rawOffset) : NaN;
    try {
      const page = audit.list({
        type: url.searchParams.get("type") || undefined,
        decision: url.searchParams.get("decision") || undefined,
        limit,
        offset,
      });
      sendJson(response, 200, page);
    } catch {
      throw new TaskEngineError("Параметры фильтра журнала аудита некорректны.", 400, "invalid_audit_filter");
    }
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/audit/export") {
    sendJson(response, 200, audit.exportRecords(), {
      "Content-Disposition": "attachment; filename=\"nexus-audit.json\"",
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/projects") {
    const snapshot = getOwnerSnapshot(user.id);
    sendJson(response, 200, { projects: snapshot.projects });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/tasks") {
    const snapshot = getOwnerSnapshot(user.id);
    const projectId = url.searchParams.get("projectId");
    if (projectId && !/^[a-zA-Z0-9_-]{1,80}$/u.test(projectId)) {
      throw new TaskEngineError("Некорректный идентификатор проекта.", 400, "invalid_project_id");
    }
    const tasks = projectId
      ? snapshot.tasks.filter((task) => task.projectId === projectId)
      : snapshot.tasks;
    sendJson(response, 200, { tasks });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/events") {
    const snapshot = getOwnerSnapshot(user.id);
    sendJson(response, 200, { events: snapshot.events.slice(0, 100) });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/tasks") {
    const body = await readJson(request);
    const task = createTask(body);
    task.ownerId = user.id;
    if (task.briefVersions?.[0]) task.briefVersions[0].createdBy = user.id;
    const saved = await transactForOwner(user.id, (draft) => {
      const projectExists = draft.projects.some((project) => project.id === task.projectId && project.ownerId === user.id);
      if (!projectExists) {
        throw new TaskEngineError("Указанный проект не найден.", 404, "project_not_found");
      }
      draft.tasks.unshift(task);
      draft.events.unshift({
        id: randomUUID(),
        ownerId: user.id,
        type: "task.created",
        taskId: task.id,
        title: task.title,
        status: task.status,
        createdAt: task.createdAt,
      });
      draft.events = draft.events.slice(0, 500);
      return task;
    });
    sendJson(response, 201, { task: saved });
    return;
  }

  const taskBriefMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/brief$/u);
  if (request.method === "PATCH" && taskBriefMatch) {
    const taskId = invalidTaskId(taskBriefMatch[1]);
    const body = await readJson(request);
    const updated = await transactForOwner(user.id, (draft) => {
      const index = draft.tasks.findIndex((task) => task.id === taskId && task.ownerId === user.id);
      if (index < 0) {
        throw new TaskEngineError("Задача не найдена.", 404, "task_not_found");
      }

      const task = reviseTaskBrief(draft.tasks[index], body, user.id);
      draft.tasks[index] = task;
      draft.events.unshift({
        id: randomUUID(),
        ownerId: user.id,
        type: "task.brief_updated",
        taskId: task.id,
        title: task.title,
        briefVersion: task.briefVersions[task.briefVersions.length - 1].version,
        createdAt: task.updatedAt,
      });
      draft.events = draft.events.slice(0, 500);
      return task;
    });

    sendJson(response, 200, { task: updated });
    return;
  }

  const taskStatusMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/status$/u);
  if (request.method === "PATCH" && taskStatusMatch) {
    const taskId = invalidTaskId(taskStatusMatch[1]);
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => key !== "status")) {
      throw new TaskEngineError("Ожидался объект только с полем status.", 422, "invalid_status_payload");
    }
    const nextStatus = body.status;

    if (!Object.values(TASK_STATUSES).includes(nextStatus)) {
      throw new TaskEngineError("Неизвестный статус задачи.", 422, "invalid_status");
    }

    const updated = await transactForOwner(user.id, (draft) => {
      const index = draft.tasks.findIndex((task) => task.id === taskId && task.ownerId === user.id);
      if (index < 0) {
        throw new TaskEngineError("Задача не найдена.", 404, "task_not_found");
      }

      const previousStatus = draft.tasks[index].status;
      const task = transitionTask(draft.tasks[index], nextStatus);
      draft.tasks[index] = task;
      draft.events.unshift({
        id: randomUUID(),
        ownerId: user.id,
        type: "task.status_changed",
        taskId: task.id,
        title: task.title,
        from: previousStatus,
        to: nextStatus,
        createdAt: task.updatedAt,
      });
      draft.events = draft.events.slice(0, 500);
      return task;
    });

    sendJson(response, 200, { task: updated });
    return;
  }

  const taskMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)$/u);
  if (request.method === "GET" && taskMatch) {
    const taskId = invalidTaskId(taskMatch[1]);
    const snapshot = getOwnerSnapshot(user.id);
    const task = snapshot.tasks.find((item) => item.id === taskId && item.ownerId === user.id);
    if (!task) {
      notFound(response);
      return;
    }
    sendJson(response, 200, { task });
    return;
  }

  notFound(response);
}

await initializeStore();
await audit.initialize();
const authState = await auth.initialize();
if (authState.bootstrapToken) {
  console.info("[NEXUS] Одноразовый код первичной настройки: " + authState.bootstrapToken);
  authState.bootstrapToken = null;
}

const server = createServer({ maxHeaderSize: 8 * 1024 }, async (request, response) => {
  request.requestId = randomUUID();
  response.requestId = request.requestId;

  try {
    // Throttle rejected requests too, including invalid-origin and malformed-host floods.
    const rate = rateLimiter.consume(request.socket.remoteAddress || "unknown", request.method);
    if (!rate.allowed) {
      sendJson(response, 429, {
        error: {
          code: "rate_limit_exceeded",
          message: "Слишком много запросов. Повторите попытку позже.",
          requestId: request.requestId,
        },
      }, { "Retry-After": String(rate.retryAfterSeconds) });
      return;
    }

    const security = validateIncomingRequest(request, { port, allowedOrigins });
    if (!security.allowed) {
      console.warn("[NEXUS security] blocked request", {
        requestId: request.requestId,
        code: security.code,
        method: request.method,
      });
      sendJson(response, security.statusCode, {
        error: {
          code: security.code,
          message: "Запрос отклонён политикой безопасности NEXUS.",
          requestId: request.requestId,
        },
      });
      return;
    }

    if (!["GET", "POST", "PATCH"].includes(request.method)) {
      sendJson(response, 405, {
        error: { code: "method_not_allowed", message: "Метод запроса не поддерживается." },
      }, { Allow: "GET, POST, PATCH" });
      return;
    }

    await handleRequest(request, response);
  } catch (error) {
    if (response.headersSent || response.destroyed) return;

    const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
    if (statusCode >= 500) {
      console.error("[NEXUS API]", {
        requestId: request.requestId,
        name: error.name,
        message: error.message,
      });
    }

    sendJson(response, statusCode, {
      error: {
        code: error.code || "internal_error",
        message: statusCode >= 500 ? "Внутренняя ошибка NEXUS API." : error.message,
        requestId: request.requestId,
      },
    });
  }
});

server.maxConnections = 128;
server.headersTimeout = 10_000;
server.requestTimeout = 15_000;
server.keepAliveTimeout = 5_000;
server.maxRequestsPerSocket = 100;
server.on("clientError", (_error, socket) => {
  if (socket.writable) {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
  }
});

server.listen(port, "127.0.0.1", () => {
  console.info("NEXUS Core API запущен: http://127.0.0.1:" + port);
  console.info("Сетевой режим: loopback-only");
  console.info("Разрешённые frontend origins: " + [...allowedOrigins].join(", "));
  console.info("Локальное хранилище: " + storageInfo.file);
});

function shutdown() {
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
