import test from "node:test";
import assert from "node:assert/strict";
import { createTask, reviseTaskBrief, transitionTask, TaskEngineError, TASK_STATUSES } from "./task-engine.mjs";

test("создаёт задачу с brief и планом из трёх шагов", () => {
  const task = createTask({
    title: "Сделать сайт для кофейни",
    description: "Нужен адаптивный лендинг.",
  }, new Date("2026-12-14T12:00:00.000Z"));

  assert.equal(task.title, "Сделать сайт для кофейни");
  assert.equal(task.category, "Разработка");
  assert.equal(task.status, TASK_STATUSES.QUEUED);
  assert.equal(task.brief.goal, task.title);
  assert.equal(task.briefVersions.length, 1);
  assert.equal(task.briefVersions[0].version, 1);
  assert.equal(task.plan.length, 3);
  assert.equal(task.plan.every((step) => step.status === "pending"), true);
});

test("отклоняет пустое и слишком длинное название", () => {
  assert.throws(
    () => createTask({ title: "  " }),
    (error) => error instanceof TaskEngineError && error.code === "invalid_title",
  );
  assert.throws(
    () => createTask({ title: "x".repeat(181) }),
    (error) => error instanceof TaskEngineError && error.code === "title_too_long",
  );
  assert.throws(
    () => createTask({ title: "Задача" + String.fromCharCode(0) + "admin" }),
    (error) => error instanceof TaskEngineError && error.code === "control_character",
  );
});

test("отклоняет неизвестные поля и некорректный projectId", () => {
  assert.throws(
    () => createTask({ title: "Проверить вход", isAdmin: true }),
    (error) => error instanceof TaskEngineError && error.code === "unknown_task_field",
  );
  assert.throws(
    () => createTask({ title: "Проверить вход", projectId: "../other" }),
    (error) => error instanceof TaskEngineError && error.code === "invalid_project_id",
  );
});

test("отклоняет управляющие bidi-символы, маскирующие текст", () => {
  assert.throws(
    () => createTask({ title: "safe" + String.fromCharCode(0x202e) + "txt" }),
    (error) => error instanceof TaskEngineError && error.code === "bidi_control_character",
  );
});

test("разрешает только последовательный жизненный цикл задачи", () => {
  const created = createTask({ title: "Проверить рынок РФ" });
  const started = transitionTask(created, TASK_STATUSES.IN_PROGRESS);
  const completed = transitionTask(started, TASK_STATUSES.COMPLETED);
  const reopened = transitionTask(completed, TASK_STATUSES.QUEUED);

  assert.equal(started.plan[0].status, "in_progress");
  assert.equal(completed.plan.every((step) => step.status === "completed"), true);
  assert.equal(reopened.plan.every((step) => step.status === "pending"), true);
  assert.equal(reopened.status, TASK_STATUSES.QUEUED);
});

test("запрещает перепрыгивать через статусы", () => {
  const created = createTask({ title: "Собрать прототип" });
  assert.throws(
    () => transitionTask(created, TASK_STATUSES.COMPLETED),
    (error) => error instanceof TaskEngineError && error.code === "invalid_status_transition",
  );
});


test("creates immutable brief versions with an expected-version check", () => {
  const created = createTask({ title: "Подготовить обзор рынка", description: "Первичный контекст" });
  const revised = reviseTaskBrief(created, {
    expectedVersion: 1,
    goal: "Подготовить обзор российского рынка",
    context: "Сравнить конкурентов и сегменты.",
    constraints: ["Использовать только проверяемые источники."],
    acceptanceCriteria: ["Есть сравнение минимум пяти конкурентов.", "Выводы подкреплены источниками."],
  }, "owner-uuid", new Date("2026-12-14T14:00:00.000Z"));

  assert.equal(revised.title, "Подготовить обзор российского рынка");
  assert.equal(revised.briefVersions.length, 2);
  assert.equal(revised.briefVersions[0].goal, "Подготовить обзор рынка");
  assert.equal(revised.briefVersions[1].version, 2);
  assert.equal(revised.briefVersions[1].createdBy, "owner-uuid");
  assert.equal(revised.brief.acceptanceCriteria.length, 2);
  assert.equal(revised.updatedAt, "2026-12-14T14:00:00.000Z");
});

test("rejects stale brief revisions instead of overwriting newer work", () => {
  const created = createTask({ title: "Подготовить отчёт" });
  const revised = reviseTaskBrief(created, {
    expectedVersion: 1,
    context: "Добавить финансовый анализ.",
  }, "owner");
  assert.throws(
    () => reviseTaskBrief(revised, { expectedVersion: 1, context: "Старое изменение." }, "owner"),
    (error) => error instanceof TaskEngineError && error.code === "brief_version_conflict" && error.statusCode === 409,
  );
});

test("validates brief fields and refuses no-op revisions", () => {
  const created = createTask({ title: "Подготовить план" });
  assert.throws(
    () => reviseTaskBrief(created, { expectedVersion: 1, isAdmin: true }, "owner"),
    (error) => error instanceof TaskEngineError && error.code === "unknown_brief_field",
  );
  assert.throws(
    () => reviseTaskBrief(created, { expectedVersion: 1, goal: "x" }, "owner"),
    (error) => error instanceof TaskEngineError && error.code === "invalid_brief_field",
  );
  assert.throws(
    () => reviseTaskBrief(created, { expectedVersion: 1, acceptanceCriteria: [] }, "owner"),
    (error) => error instanceof TaskEngineError && error.code === "invalid_brief_list",
  );
  assert.throws(
    () => reviseTaskBrief(created, { expectedVersion: 1, context: created.brief.context }, "owner"),
    (error) => error instanceof TaskEngineError && error.code === "brief_unchanged",
  );
});

test("synthesizes the first brief version for tasks from older storage", () => {
  const created = createTask({ title: "Проверить совместимость" });
  const legacy = { ...created };
  delete legacy.briefVersions;
  const revised = reviseTaskBrief(legacy, {
    expectedVersion: 1,
    context: "Проверить миграцию старых задач.",
  }, "owner");
  assert.equal(revised.briefVersions.length, 2);
  assert.equal(revised.briefVersions[0].version, 1);
  assert.equal(revised.briefVersions[1].version, 2);
});
