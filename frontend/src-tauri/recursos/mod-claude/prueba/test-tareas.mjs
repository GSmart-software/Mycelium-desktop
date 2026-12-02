/**
 * La lista de tareas de Claude Code en la sección Tareas del panel (`DEF-234`,
 * `aplicarTarea` de `hooks/pasos.js`): TaskCreate y TaskUpdate la cambian;
 * TaskList y TaskGet la ponen al día con lo que tiene el motor. Las formas de
 * entrada y de resultado son las de los tipos del motor (2.1.333).
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-tareas.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { HERRAMIENTAS_TAREAS, aplicarTarea, planDeTodoWrite } from "../hooks/pasos.js";

const plan = (m) => planDeTodoWrite([...m.values()]);

test("TaskCreate y TaskUpdate arman el plan, con los ids del motor", () => {
  const m = new Map();
  assert.equal(aplicarTarea(m, "TaskCreate", { subject: "Leer la spec", description: "x", activeForm: "Leyendo la spec" }, { task: { id: "1", subject: "Leer la spec" } }), true);
  assert.equal(aplicarTarea(m, "TaskCreate", { subject: "Probar", description: "y" }, { task: { id: "2", subject: "Probar" } }), true);
  assert.equal(aplicarTarea(m, "TaskUpdate", { taskId: "1", status: "in_progress" }, { success: true, taskId: "1", updatedFields: ["status"] }), true);
  assert.deepEqual(plan(m), [
    { texto: "Leer la spec", estado: "en_curso", forma_activa: "Leyendo la spec" },
    { texto: "Probar", estado: "pendiente" },
  ]);
  aplicarTarea(m, "TaskUpdate", { taskId: "1", status: "completed" }, { success: true });
  aplicarTarea(m, "TaskUpdate", { taskId: "2", subject: "Probar en la app" }, { success: true });
  assert.deepEqual(plan(m).map((x) => [x.texto, x.estado]), [["Leer la spec", "hecho"], ["Probar en la app", "pendiente"]]);
  // Borrada: sale de la lista.
  assert.equal(aplicarTarea(m, "TaskUpdate", { taskId: "2", status: "deleted" }, { success: true }), true);
  assert.equal(m.size, 1);
});

test("sin id en el resultado, el siguiente número; un TaskUpdate que el motor rechazó no cambia nada", () => {
  const m = new Map();
  aplicarTarea(m, "TaskCreate", { subject: "Uno" }, {});
  aplicarTarea(m, "TaskCreate", { subject: "Dos" }, undefined);
  assert.deepEqual([...m.keys()], ["1", "2"]);
  assert.equal(aplicarTarea(m, "TaskUpdate", { taskId: "1", status: "completed" }, { success: false, error: "no existe" }), false);
  assert.equal(m.get("1").status, "pending");
  assert.equal(aplicarTarea(m, "TaskCreate", { description: "sin título" }, {}), false);
});

test("una tarea que este proceso no vio crear: entra con su título, o espera a TaskList", () => {
  const m = new Map();
  // Sin título no se puede mostrar: no inventa una fila.
  assert.equal(aplicarTarea(m, "TaskUpdate", { taskId: "7", status: "in_progress" }, { success: true }), false);
  assert.equal(m.size, 0);
  assert.equal(aplicarTarea(m, "TaskUpdate", { taskId: "7", subject: "Compilar", status: "in_progress" }, { success: true }), true);
  assert.deepEqual(plan(m), [{ texto: "Compilar", estado: "en_curso" }]);
});

test("TaskList reemplaza la lista por la del motor; TaskGet pone al día una", () => {
  const m = new Map([["1", { content: "Vieja", status: "pending", activeForm: "Haciendo lo viejo" }], ["9", { content: "Ya no está", status: "pending" }]]);
  const r = {
    tasks: [
      { id: "1", subject: "Vieja renombrada", status: "in_progress", blockedBy: [] },
      { id: "2", subject: "Nueva de un subagente", status: "pending", owner: "a1", blockedBy: ["1"] },
    ],
  };
  assert.equal(aplicarTarea(m, "TaskList", {}, r), true);
  assert.deepEqual([...m.keys()], ["1", "2"]);
  assert.deepEqual(plan(m)[0], { texto: "Vieja renombrada", estado: "en_curso", forma_activa: "Haciendo lo viejo" });
  assert.equal(aplicarTarea(m, "TaskGet", { taskId: "2" }, { task: { id: "2", subject: "Nueva de un subagente", description: "", status: "completed", blocks: [], blockedBy: [] } }), true);
  assert.equal(m.get("2").status, "completed");
  assert.equal(aplicarTarea(m, "TaskGet", { taskId: "5" }, { task: null }), false);
  assert.equal(aplicarTarea(m, "TaskList", {}, {}), false, "sin lista no se toca nada");
  assert.equal(m.size, 2);
});

test("las herramientas de tareas son estas cuatro", () => {
  assert.deepEqual([...HERRAMIENTAS_TAREAS].sort(), ["TaskCreate", "TaskGet", "TaskList", "TaskUpdate"]);
  assert.equal(aplicarTarea(new Map(), "TodoWrite", { todos: [] }, {}), false);
});
