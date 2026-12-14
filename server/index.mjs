import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { createTask, transitionTask, TaskEngineError, TASK_STATUSES } from "./task-engine.mjs";
import { getSnapshot, initializeStore, storageInfo, transact } from "./store.mjs";

const port = Number.parseInt(process.env.API_PORT || "8787", 10);
const maxBodyBytes = 32 * 1024;

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  response.end(body);
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    let size = 0;

    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBodyBytes) {
        reject(new TaskEngineError("Размер запроса превышает 32 КБ.", 413, "payload_too_large"));
        request.destroy();
        return;
      }
      body += chunk.toString("utf8");
    });

    request.on("end", () => {
      if (!body) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new TaskEngineError("Тело запроса должно содержать корректный JSON.", 400, "invalid_json"));
      }
    });

    request.on("error", reject);
  });
}

function notFound(response) {
  sendJson(response, 404, {
    error: { code: "not_found", message: "Маршрут или объект не найден." },
  });
}

async function handleRequest(request, response) {
  const url = new URL(request.url || "/", "http://127.0.0.1");

  if (request.method === "GET" && url.pathname === "/api/health") {
    sendJson(response, 200, {
      status: "ok",
      service: "nexus-core-api",
      version: "0.2.0",
      storage: storageInfo.type,
      authentication: "not-enabled",
      aiExecution: "not-connected",
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/projects") {
    const snapshot = getSnapshot();
    sendJson(response, 200, { projects: snapshot.projects });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/tasks") {
    const snapshot = getSnapshot();
    const projectId = url.searchParams.get("projectId");
    const tasks = projectId
      ? snapshot.tasks.filter((task) => task.projectId === projectId)
      : snapshot.tasks;
    sendJson(response, 200, { tasks });
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/events") {
    const snapshot = getSnapshot();
    sendJson(response, 200, { events: snapshot.events.slice(0, 100) });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/tasks") {
    const body = await readJson(request);
    const task = createTask(body);
    const saved = await transact((draft) => {
      const projectExists = draft.projects.some((project) => project.id === task.projectId);
      if (!projectExists) {
        throw new TaskEngineError("Указанный проект не найден.", 404, "project_not_found");
      }
      draft.tasks.unshift(task);
      draft.events.unshift({
        id: randomUUID(),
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

  const taskStatusMatch = url.pathname.match(/^\/api\/tasks\/([^/]+)\/status$/u);
  if (request.method === "PATCH" && taskStatusMatch) {
    const taskId = decodeURIComponent(taskStatusMatch[1]);
    const body = await readJson(request);
    const nextStatus = body.status;

    if (!Object.values(TASK_STATUSES).includes(nextStatus)) {
      throw new TaskEngineError("Неизвестный статус задачи.", 422, "invalid_status");
    }

    const updated = await transact((draft) => {
      const index = draft.tasks.findIndex((task) => task.id === taskId);
      if (index < 0) {
        throw new TaskEngineError("Задача не найдена.", 404, "task_not_found");
      }

      const previousStatus = draft.tasks[index].status;
      const task = transitionTask(draft.tasks[index], nextStatus);
      draft.tasks[index] = task;
      draft.events.unshift({
        id: randomUUID(),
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
    const taskId = decodeURIComponent(taskMatch[1]);
    const snapshot = getSnapshot();
    const task = snapshot.tasks.find((item) => item.id === taskId);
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

const server = createServer(async (request, response) => {
  try {
    await handleRequest(request, response);
  } catch (error) {
    if (response.headersSent || response.destroyed) {
      return;
    }

    const statusCode = Number.isInteger(error.statusCode) ? error.statusCode : 500;
    if (statusCode >= 500) {
      console.error("[NEXUS API]", error);
    }

    sendJson(response, statusCode, {
      error: {
        code: error.code || "internal_error",
        message: statusCode >= 500 ? "Внутренняя ошибка NEXUS API." : error.message,
      },
    });
  }
});

server.listen(port, "127.0.0.1", () => {
  console.info("NEXUS Core API запущен: http://127.0.0.1:" + port);
  console.info("Локальное хранилище: " + storageInfo.file);
});

function shutdown() {
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
