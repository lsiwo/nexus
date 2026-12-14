import { randomUUID } from "node:crypto";

export const TASK_STATUSES = Object.freeze({
  QUEUED: "queued",
  IN_PROGRESS: "in_progress",
  COMPLETED: "completed",
});

const ALLOWED_TRANSITIONS = Object.freeze({
  queued: ["in_progress"],
  in_progress: ["completed"],
  completed: ["queued"],
});

const ALLOWED_TASK_INPUT_KEYS = new Set(["title", "description", "projectId", "constraints", "acceptanceCriteria"]);
const ALLOWED_BRIEF_INPUT_KEYS = new Set(["expectedVersion", "goal", "context", "constraints", "acceptanceCriteria"]);
const DEFAULT_ACCEPTANCE_CRITERIA = Object.freeze([
  "Результат соответствует сформулированной цели.",
  "Заявленные файлы и ссылки доступны.",
  "Непроверенные пункты явно отмечены.",
]);
const MAX_BRIEF_VERSIONS = 100;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const BIDI_OVERRIDE_CHARACTERS = /[\u202a-\u202e\u2066-\u2069]/u;

export class TaskEngineError extends Error {
  constructor(message, statusCode = 400, code = "task_engine_error") {
    super(message);
    this.name = "TaskEngineError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function inferCategory(title) {
  const value = title.toLocaleLowerCase("ru-RU");

  if (/(сайт|лендинг|веб|приложен|разработ|код|интерфейс)/u.test(value)) return "Разработка";
  if (/(анализ|исслед|рынок|конкурент|сравн|найди|изучи)/u.test(value)) return "Исследование";
  if (/(документ|отч[её]т|презентац|таблиц|текст|письмо)/u.test(value)) return "Документы";
  if (/(бюджет|тариф|цена|стоим|финанс|выручк)/u.test(value)) return "Экономика";

  return "Общая задача";
}

export function buildTaskPlan() {
  return [
    {
      id: randomUUID(),
      title: "Уточнить результат",
      description: "Зафиксировать ожидаемый результат, исходные данные и ограничения.",
      status: "pending",
      order: 1,
    },
    {
      id: randomUUID(),
      title: "Подготовить план выполнения",
      description: "Разбить работу на шаги и определить необходимые инструменты.",
      status: "pending",
      order: 2,
    },
    {
      id: randomUUID(),
      title: "Выполнить и проверить",
      description: "Подготовить результат и проверить его по критериям приёмки.",
      status: "pending",
      order: 3,
    },
  ];
}


function normalizeBriefText(value, field, { min = 0, max = 5000 } = {}) {
  if (typeof value !== "string") {
    throw new TaskEngineError("Поле " + field + " должно быть текстом.", 422, "invalid_brief_field");
  }
  const normalized = value.trim();
  if (normalized.length < min || normalized.length > max) {
    throw new TaskEngineError("Поле " + field + " должно содержать от " + min + " до " + max + " символов.", 422, "invalid_brief_field");
  }
  if (CONTROL_CHARACTERS.test(normalized) || BIDI_OVERRIDE_CHARACTERS.test(normalized)) {
    throw new TaskEngineError("Поле " + field + " содержит недопустимые управляющие символы.", 422, "invalid_brief_text");
  }
  return normalized;
}

function normalizeBriefList(value, field, fallback = [], { minItems = 0, maxItems = 10, maxItemLength = 300 } = {}) {
  if (value === undefined) value = fallback;
  if (!Array.isArray(value) || value.length < minItems || value.length > maxItems) {
    throw new TaskEngineError("Поле " + field + " должно содержать от " + minItems + " до " + maxItems + " пунктов.", 422, "invalid_brief_list");
  }
  return value.map((item) => normalizeBriefText(item, field, { min: 3, max: maxItemLength }));
}

function initialBriefVersion(task) {
  const brief = task.brief && typeof task.brief === "object" ? task.brief : {};
  return {
    version: 1,
    goal: typeof brief.goal === "string" ? brief.goal : task.title,
    context: typeof brief.context === "string" ? brief.context : task.description || "",
    constraints: Array.isArray(brief.constraints) ? brief.constraints : [],
    acceptanceCriteria: Array.isArray(brief.acceptanceCriteria) && brief.acceptanceCriteria.length
      ? brief.acceptanceCriteria
      : [...DEFAULT_ACCEPTANCE_CRITERIA],
    createdAt: task.createdAt || task.updatedAt || new Date(0).toISOString(),
    createdBy: null,
  };
}

export function createTask(input, now = new Date()) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TaskEngineError("Ожидался объект с описанием задачи.");
  }

  for (const key of Object.keys(input)) {
    if (!ALLOWED_TASK_INPUT_KEYS.has(key)) {
      throw new TaskEngineError("Неизвестное поле задачи: " + key + ".", 422, "unknown_task_field");
    }
  }

  const title = typeof input.title === "string" ? input.title.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  const projectId = typeof input.projectId === "string" && input.projectId.trim()
    ? input.projectId.trim()
    : "project_nexus";

  if (title.length < 3) {
    throw new TaskEngineError("Опиши задачу минимум тремя символами.", 422, "invalid_title");
  }
  if (title.length > 180) {
    throw new TaskEngineError("Название задачи не должно превышать 180 символов.", 422, "title_too_long");
  }
  if (description.length > 5000) {
    throw new TaskEngineError("Описание задачи не должно превышать 5000 символов.", 422, "description_too_long");
  }
  if (CONTROL_CHARACTERS.test(title) || CONTROL_CHARACTERS.test(description)) {
    throw new TaskEngineError("Текст содержит недопустимые управляющие символы.", 422, "control_character");
  }
  if (BIDI_OVERRIDE_CHARACTERS.test(title) || BIDI_OVERRIDE_CHARACTERS.test(description)) {
    throw new TaskEngineError("Текст содержит управляющие символы направления, которые могут подменять отображение.", 422, "bidi_control_character");
  }
  if (projectId.length > 80 || !/^[a-zA-Z0-9_-]+$/u.test(projectId)) {
    throw new TaskEngineError("Некорректный идентификатор проекта.", 422, "invalid_project_id");
  }

  const constraints = normalizeBriefList(input.constraints, "constraints", []);
  const acceptanceCriteria = normalizeBriefList(input.acceptanceCriteria, "acceptanceCriteria", DEFAULT_ACCEPTANCE_CRITERIA, { minItems: 1 });
  const timestamp = now.toISOString();
  const brief = {
    goal: title,
    context: description,
    constraints,
    acceptanceCriteria,
  };

  return {
    id: randomUUID(),
    projectId,
    title,
    description,
    detail: description || "Создана в NEXUS Core · план ожидает выполнения.",
    category: inferCategory(title),
    status: TASK_STATUSES.QUEUED,
    brief,
    briefVersions: [{ version: 1, ...brief, createdAt: timestamp, createdBy: null }],
    plan: buildTaskPlan(),
    createdAt: timestamp,
    updatedAt: timestamp,
    completedAt: null,
  };
}

export function reviseTaskBrief(task, input, actorId, now = new Date()) {
  if (!task || typeof task !== "object") {
    throw new TaskEngineError("Задача не найдена.", 404, "task_not_found");
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TaskEngineError("Ожидался объект с новой версией брифа.", 422, "invalid_brief_payload");
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_BRIEF_INPUT_KEYS.has(key)) {
      throw new TaskEngineError("Неизвестное поле брифа: " + key + ".", 422, "unknown_brief_field");
    }
  }
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) {
    throw new TaskEngineError("Укажите актуальный номер версии брифа.", 422, "invalid_brief_version");
  }

  const versions = Array.isArray(task.briefVersions) && task.briefVersions.length
    ? task.briefVersions
    : [initialBriefVersion(task)];
  const currentVersion = versions[versions.length - 1]?.version;
  if (input.expectedVersion !== currentVersion) {
    throw new TaskEngineError("Бриф уже изменился. Обновите данные и повторите правку.", 409, "brief_version_conflict");
  }
  if (currentVersion >= MAX_BRIEF_VERSIONS) {
    throw new TaskEngineError("Достигнут лимит версий брифа для этой задачи.", 409, "brief_version_limit");
  }

  const current = task.brief && typeof task.brief === "object" ? task.brief : initialBriefVersion(task);
  const goal = normalizeBriefText(input.goal === undefined ? current.goal : input.goal, "goal", { min: 3, max: 180 });
  const context = normalizeBriefText(input.context === undefined ? current.context || "" : input.context, "context", { min: 0, max: 5000 });
  const constraints = normalizeBriefList(input.constraints, "constraints", Array.isArray(current.constraints) ? current.constraints : []);
  const acceptanceCriteria = normalizeBriefList(
    input.acceptanceCriteria,
    "acceptanceCriteria",
    Array.isArray(current.acceptanceCriteria) && current.acceptanceCriteria.length ? current.acceptanceCriteria : DEFAULT_ACCEPTANCE_CRITERIA,
    { minItems: 1 },
  );

  if (
    goal === current.goal &&
    context === (current.context || "") &&
    JSON.stringify(constraints) === JSON.stringify(current.constraints || []) &&
    JSON.stringify(acceptanceCriteria) === JSON.stringify(current.acceptanceCriteria || [])
  ) {
    throw new TaskEngineError("Новая версия брифа не содержит изменений.", 422, "brief_unchanged");
  }
  if (typeof actorId !== "string" || actorId.length < 1 || actorId.length > 128) {
    throw new TaskEngineError("Не удалось определить автора изменения.", 403, "brief_actor_required");
  }

  const timestamp = now.toISOString();
  const brief = { goal, context, constraints, acceptanceCriteria };
  const version = {
    version: currentVersion + 1,
    ...brief,
    createdAt: timestamp,
    createdBy: actorId,
  };

  return {
    ...task,
    title: goal,
    description: context,
    detail: context || "Бриф обновлён в NEXUS Core.",
    category: inferCategory(goal),
    brief,
    briefVersions: [...versions, version],
    updatedAt: timestamp,
  };
}

export function transitionTask(task, nextStatus, now = new Date()) {
  if (!task || typeof task !== "object") {
    throw new TaskEngineError("Задача не найдена.", 404, "task_not_found");
  }

  const allowed = ALLOWED_TRANSITIONS[task.status] || [];
  if (!allowed.includes(nextStatus)) {
    throw new TaskEngineError(
      "Недопустимый переход статуса: " + task.status + " → " + String(nextStatus) + ".",
      409,
      "invalid_status_transition",
    );
  }

  const timestamp = now.toISOString();
  let plan = task.plan || [];

  if (nextStatus === TASK_STATUSES.IN_PROGRESS) {
    plan = plan.map((step, index) => ({
      ...step,
      status: index === 0 ? "in_progress" : "pending",
    }));
  } else if (nextStatus === TASK_STATUSES.COMPLETED) {
    plan = plan.map((step) => ({ ...step, status: "completed" }));
  } else if (nextStatus === TASK_STATUSES.QUEUED) {
    plan = plan.map((step) => ({ ...step, status: "pending" }));
  }

  return {
    ...task,
    status: nextStatus,
    plan,
    updatedAt: timestamp,
    completedAt: nextStatus === TASK_STATUSES.COMPLETED ? timestamp : null,
  };
}
