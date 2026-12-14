import test from "node:test";
import assert from "node:assert/strict";
import { createTask, transitionTask, TaskEngineError, TASK_STATUSES } from "./task-engine.mjs";

test("создаёт задачу с brief и планом из трёх шагов", () => {
  const task = createTask({
    title: "Сделать сайт для кофейни",
    description: "Нужен адаптивный лендинг.",
  }, new Date("2026-12-14T12:00:00.000Z"));

  assert.equal(task.title, "Сделать сайт для кофейни");
  assert.equal(task.category, "Разработка");
  assert.equal(task.status, TASK_STATUSES.QUEUED);
  assert.equal(task.brief.goal, task.title);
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

test("отклоняет управляющие bidi-символы, маскирующие текст", () => {
  assert.throws(
    () => createTask({ title: "safe\\u202Etxt" }),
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
