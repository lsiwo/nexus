import { chmod, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createTask, transitionTask, TASK_STATUSES } from "./task-engine.mjs";

const defaultDataRoot = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, "NEXUS", "data")
  : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "nexus");
const customDataDirectory = Boolean(process.env.NEXUS_DATA_DIR);
const dataDirectory = path.resolve(process.env.NEXUS_DATA_DIR || defaultDataRoot);
const dataFile = path.join(dataDirectory, "nexus-store.json");
const legacyDataFile = customDataDirectory ? null : path.resolve(process.cwd(), "data", "nexus-store.json");
const OWNER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export class StoreOwnershipError extends Error {
  constructor(message = "Хранилище NEXUS привязано к другой учётной записи.") {
    super(message);
    this.name = "StoreOwnershipError";
    this.statusCode = 403;
    this.code = "store_owner_mismatch";
  }
}

let state;
let writeQueue = Promise.resolve();

function makeEvent(type, task, createdAt, extra = {}) {
  return {
    id: randomUUID(),
    type,
    taskId: task.id,
    title: task.title,
    createdAt,
    ...extra,
  };
}

function createSeedState() {
  const projectNexus = {
    id: "project_nexus",
    name: "Запуск NEXUS",
    description: "Разработка продукта, исследование рынка и подготовка MVP.",
    status: "active",
    createdAt: "2026-12-14T07:00:00.000Z",
    updatedAt: "2026-12-14T07:00:00.000Z",
  };
  const projectPersonal = {
    id: "project_personal",
    name: "Личные задачи",
    description: "Исследования, идеи и небольшие поручения.",
    status: "draft",
    createdAt: "2026-12-14T07:00:00.000Z",
    updatedAt: "2026-12-14T07:00:00.000Z",
  };

  let first = createTask({
    title: "Собрать структуру лендинга",
    description: "Экран, оффер, сценарий первого запуска",
    projectId: projectNexus.id,
  }, new Date("2026-12-14T07:42:00.000Z"));
  first = transitionTask(first, TASK_STATUSES.IN_PROGRESS, new Date("2026-12-14T07:43:00.000Z"));
  first = transitionTask(first, TASK_STATUSES.COMPLETED, new Date("2026-12-14T07:44:00.000Z"));

  let second = createTask({
    title: "Проверить конкурентов в РФ",
    description: "Найти свободную нишу и сформулировать отличие",
    projectId: projectNexus.id,
  }, new Date("2026-12-14T07:38:00.000Z"));
  second = transitionTask(second, TASK_STATUSES.IN_PROGRESS, new Date("2026-12-14T07:39:00.000Z"));

  const third = createTask({
    title: "Подготовить модель тарифов",
    description: "Лимиты, себестоимость, маржинальность",
    projectId: projectNexus.id,
  }, new Date("2026-12-14T07:35:00.000Z"));

  return {
    schemaVersion: 2,
    ownerId: null,
    projects: [projectNexus, projectPersonal],
    tasks: [first, second, third],
    events: [
      makeEvent("task.completed", first, first.completedAt, { status: first.status }),
      makeEvent("task.started", second, second.updatedAt, { status: second.status }),
      makeEvent("task.created", third, third.createdAt, { status: third.status }),
    ],
  };
}

async function ensurePrivateDirectory() {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  if (process.platform !== "win32") await chmod(dataDirectory, 0o700);
}

async function persist() {
  await ensurePrivateDirectory();
  const temporaryFile = dataFile + "." + process.pid + "." + randomUUID() + ".tmp";
  let handle;

  try {
    handle = await open(temporaryFile, "wx", 0o600);
    await handle.writeFile(JSON.stringify(state, null, 2), "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporaryFile, dataFile);
    if (process.platform !== "win32") await chmod(dataFile, 0o600);
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    await unlink(temporaryFile).catch(() => undefined);
    throw error;
  }
}

export async function initializeStore() {
  await ensurePrivateDirectory();

  let content = null;
  let sourceFile = dataFile;
  try {
    content = await readFile(dataFile, "utf8");
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw new Error("Не удалось прочитать хранилище NEXUS: " + error.message);
    }
    if (legacyDataFile && legacyDataFile !== dataFile) {
      try {
        content = await readFile(legacyDataFile, "utf8");
        sourceFile = legacyDataFile;
      } catch (legacyError) {
        if (legacyError?.code !== "ENOENT") {
          throw new Error("Не удалось прочитать старое хранилище NEXUS: " + legacyError.message);
        }
      }
    }
  }

  if (content === null) {
    state = createSeedState();
    await persist();
    return getSnapshot();
  }

  let schemaUpgraded = false;
  try {
    const parsed = JSON.parse(content);
    if (
      !parsed ||
      ![1, 2].includes(parsed.schemaVersion) ||
      !Array.isArray(parsed.projects) ||
      !Array.isArray(parsed.tasks) ||
      !Array.isArray(parsed.events) ||
      [...(parsed.projects || []), ...(parsed.tasks || []), ...(parsed.events || [])].some((record) =>
        !record || typeof record !== "object" || Array.isArray(record) ||
        (record.ownerId !== undefined && record.ownerId !== null && !OWNER_ID_PATTERN.test(record.ownerId))
      )
    ) {
      throw new Error("Файл NEXUS storage имеет неподдерживаемую структуру.");
    }

    if (parsed.schemaVersion === 1) {
      parsed.schemaVersion = 2;
      parsed.ownerId = null;
      schemaUpgraded = true;
    } else if (parsed.ownerId !== null && !OWNER_ID_PATTERN.test(parsed.ownerId || "")) {
      throw new Error("Файл NEXUS storage содержит некорректный ownerId.");
    }

    state = parsed;
  } catch (error) {
    throw new Error("Не удалось прочитать хранилище NEXUS: " + error.message);
  }

  if (process.platform !== "win32") {
    await chmod(sourceFile, 0o600);
    if (sourceFile === legacyDataFile) await chmod(path.dirname(sourceFile), 0o700);
  }

  if (sourceFile !== dataFile || schemaUpgraded) await persist();
  return getSnapshot();
}

export function getSnapshot() {
  if (!state) {
    throw new Error("Хранилище ещё не инициализировано.");
  }
  return structuredClone(state);
}

export function transact(mutator) {
  const operation = writeQueue.then(async () => {
    if (!state) {
      throw new Error("Хранилище ещё не инициализировано.");
    }

    const previous = structuredClone(state);
    try {
      const result = mutator(state);
      await persist();
      return structuredClone(result);
    } catch (error) {
      state = previous;
      throw error;
    }
  });

  writeQueue = operation.catch(() => undefined);
  return operation;
}


export async function bindStoreOwner(ownerId) {
  if (typeof ownerId !== "string" || !OWNER_ID_PATTERN.test(ownerId)) {
    throw new StoreOwnershipError("Для привязки хранилища требуется корректный идентификатор владельца.");
  }
  if (!state) throw new Error("Хранилище ещё не инициализировано.");

  const collections = ["projects", "tasks", "events"];
  const alreadyBound = state.ownerId === ownerId &&
    collections.every((name) => state[name].every((record) => record.ownerId === ownerId)) &&
    state.tasks.every((task) => !task.briefVersions?.length || task.briefVersions[0].createdBy === ownerId);
  if (alreadyBound) return { ownerId, changed: false };

  return transact((draft) => {
    if (draft.ownerId && draft.ownerId !== ownerId) throw new StoreOwnershipError();
    for (const name of collections) {
      for (const record of draft[name]) {
        if (record.ownerId && record.ownerId !== ownerId) throw new StoreOwnershipError();
        record.ownerId = ownerId;
        if (name === "tasks" && record.briefVersions?.length && record.briefVersions[0].createdBy === null) {
          record.briefVersions[0].createdBy = ownerId;
        }
      }
    }
    draft.ownerId = ownerId;
    return { ownerId, changed: true };
  });
}

export function getStoreOwnerId() {
  if (!state) throw new Error("Хранилище ещё не инициализировано.");
  const ownerIds = new Set(
    ["projects", "tasks", "events"].flatMap((name) =>
      state[name].map((record) => record.ownerId).filter(Boolean)
    )
  );
  if (ownerIds.size > 1) {
    throw new StoreOwnershipError("В хранилище обнаружены записи разных владельцев; первичная настройка заблокирована.");
  }
  const recordOwnerId = ownerIds.values().next().value || null;
  if (state.ownerId && recordOwnerId && state.ownerId !== recordOwnerId) {
    throw new StoreOwnershipError("Метка владельца хранилища не совпадает с владельцем записей.");
  }
  return state.ownerId || recordOwnerId || null;
}

export function getOwnerSnapshot(ownerId) {
  if (typeof ownerId !== "string" || !OWNER_ID_PATTERN.test(ownerId) || !state || state.ownerId !== ownerId) {
    throw new StoreOwnershipError();
  }
  const snapshot = getSnapshot();
  return {
    ...snapshot,
    projects: snapshot.projects.filter((record) => record.ownerId === ownerId),
    tasks: snapshot.tasks.filter((record) => record.ownerId === ownerId),
    events: snapshot.events.filter((record) => record.ownerId === ownerId),
  };
}

export function transactForOwner(ownerId, mutator) {
  if (typeof ownerId !== "string" || !OWNER_ID_PATTERN.test(ownerId) || typeof mutator !== "function") {
    throw new StoreOwnershipError("Некорректный контекст владельца для изменения хранилища.");
  }
  return transact((draft) => {
    if (draft.ownerId !== ownerId) throw new StoreOwnershipError();
    return mutator(draft);
  });
}

export const storageInfo = Object.freeze({
  type: "local-json",
  file: dataFile,
});
