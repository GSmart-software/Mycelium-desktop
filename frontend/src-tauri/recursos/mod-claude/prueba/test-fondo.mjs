/**
 * Las tareas en segundo plano (`FUN-M-64`, `hooks/fondo.js`): un comando con
 * `run_in_background` o un monitor entran a la lista por el resultado de su
 * paso; salen por el aviso del motor (`<task-notification>`), por `TaskStop` o
 * porque `classic.Stop` ya no las nombra en `background_tasks`. Cada cambio
 * manda la lista entera (`tareas_fondo`).
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-fondo.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { conciliar, finDeAviso, finesEnTranscripcion, listaDeTareas, tareaDeResultado, tareaDetenida } from "../hooks/fondo.js";

const VAULT = "C:\\Vault";

test("un comando en segundo plano y un monitor entran por su resultado; uno en primer plano no", () => {
  const bash = tareaDeResultado("Bash", { command: "npm run dev", description: "Levantar el servidor", run_in_background: true }, { result: { backgroundTaskId: "b7" } }, 100);
  assert.deepEqual(bash, { id: "b7", clase: "comando", comando: "npm run dev", descripcion: "Levantar el servidor", desde: 100 });
  const mon = tareaDeResultado("Monitor", { description: "logs del build", command: "tail -f x.log", timeout_ms: 1 }, { result: { taskId: "m1", timeoutMs: 1 } }, 200, "ag1");
  assert.deepEqual(mon, { id: "m1", clase: "monitor", descripcion: "logs del build", comando: "tail -f x.log", desde: 200, agente: "ag1" });
  assert.equal(tareaDeResultado("Bash", { command: "ls" }, { result: { exitCode: 0 } }, 1), null);
  assert.equal(tareaDeResultado("Read", { file_path: "a" }, { result: { backgroundTaskId: "x" } }, 1), null);
  // Un comando muy largo viaja recortado.
  const largo = tareaDeResultado("PowerShell", { command: "x".repeat(900) }, { result: { backgroundTaskId: "p" } }, 1);
  assert.equal(largo.comando.length, 300);
});

test("el aviso de fin y TaskStop dicen qué tarea terminó; el evento de un monitor que sigue, no", () => {
  const aviso = "<task-notification>\n<task-id>b7</task-id>\n<status>completed</status>\n<summary>Background command completed</summary>\n</task-notification>";
  assert.deepEqual(finDeAviso(aviso), { id: "b7", estado: "completed" });
  assert.deepEqual(finDeAviso(aviso.replace("completed</status>", "killed</status>")), { id: "b7", estado: "killed" });
  assert.equal(finDeAviso(aviso.replace("completed</status>", "running</status>")), null);
  assert.equal(finDeAviso("<task-notification><task-id>m1</task-id><event>línea</event></task-notification>"), null);
  assert.equal(finDeAviso("hola"), null);
  assert.equal(tareaDetenida("TaskStop", { task_id: "b7" }, { result: { task_id: "b7" } }), "b7");
  assert.equal(tareaDetenida("KillShell", { shell_id: "b8" }, {}), "b8");
  assert.equal(tareaDetenida("TaskStop", { task_id: "b7" }, { isError: true }), null);
  assert.equal(tareaDetenida("Bash", { task_id: "b7" }, {}), null);
});

const encolado = (id, estado, extra = {}) =>
  JSON.stringify({ type: "queue-operation", operation: "enqueue", content: `<task-notification>\n<task-id>${id}</task-id>\n<status>${estado}</status>\n</task-notification>`, ...extra });

test("la transcripción dice qué terminó aunque el turno esté detenido (DEF-239)", () => {
  const t = [
    encolado("b1", "completed"),
    encolado("b2", "running"),
    encolado("b3", "completed", { operation: "remove" }),
    JSON.stringify({ type: "user", message: { content: encolado("b4", "completed") } }),
    '{"type":"queue-operation","content":"<task-notification> cortada',
    encolado("b5", "failed"),
    encolado("b6", "completed"),
  ].join("\n");
  const r = finesEnTranscripcion(t);
  assert.deepEqual(r.ids, ["b1", "b5"], "ni lo que sigue, ni lo que sale de la cola, ni lo que solo lo cita");
  assert.equal(r.resto, encolado("b6", "completed"), "la línea sin terminar espera");
  assert.deepEqual(finesEnTranscripcion(r.resto + "\n").ids, ["b6"]);
});

test("conciliar con background_tasks: lo que no está terminó, lo nuevo entra, los subagentes no", () => {
  const mapa = new Map([
    ["b1", { id: "b1", clase: "comando", comando: "npm run dev", desde: 10 }],
    ["b2", { id: "b2", clase: "comando", comando: "npm test", desde: 20 }],
  ]);
  assert.equal(conciliar(mapa, undefined, 99), false, "sin lista no se toca nada");
  const cambio = conciliar(
    mapa,
    [
      { id: "b1", type: "shell", status: "running", description: "dev", command: "npm run dev" },
      { id: "a9", type: "subagent", status: "running", description: "Explore", agent_type: "Explore" },
      { id: "m3", type: "monitor", status: "running", description: "logs", server: "x", tool: "y" },
    ],
    500,
  );
  assert.equal(cambio, true);
  assert.deepEqual(listaDeTareas(mapa).map((t) => t.id), ["b1", "m3"]);
  assert.equal(mapa.get("m3").desde, 500, "la que no se conocía: desde que se vio");
  assert.equal(conciliar(mapa, [{ id: "b1", type: "shell", command: "npm run dev" }, { id: "m3", type: "monitor", description: "logs" }], 600), false);
  // Con otro id para el mismo comando: se reconoce y conserva su «desde».
  conciliar(mapa, [{ id: "shell-1", type: "shell", command: "npm run dev" }], 700);
  assert.deepEqual([...mapa.keys()], ["shell-1"]);
  assert.equal(mapa.get("shell-1").desde, 10);
});

/** El adaptador con un `$` falso (como `test-subagentes.mjs`). */
async function arrancar() {
  const { register } = await import(`../hooks/adaptador.js?v=${Math.random()}`);
  const hooks = {};
  register((nombre, a, b) => {
    hooks[nombre] = typeof a === "function" ? a : b;
    return { catch: () => {} };
  });
  const eventos = [];
  const env = { MYCELIUM_PANEL_URL: "http://x", MYCELIUM_PANEL_TOKEN: "t", MYCELIUM_PANEL_SESION: "s1", MYCELIUM_PANEL_VAULT: VAULT, MYCELIUM_PANEL_ATAJOS: "{}" };
  const $ = {
    env: { get: async (k) => env[k], set: async (k, v) => { if (v === undefined) delete env[k]; else env[k] = v; } },
    fs: { read: async () => { throw new Error("no"); }, exists: async () => false, stat: async () => ({ size: 0 }) },
    plugin: { root: "x", name: "mycelium-panel" },
    session: { version: async () => ({ version: "t" }), model: async () => "haiku", turns: async () => 0, usage: async () => ({}), info: async () => ({ transcriptPath: "C:\\p\\s1.jsonl" }) },
    agent: { list: async () => [] },
    tool: { list: async () => [] },
    command: { list: async () => [], run: async () => ({ exitCode: 0 }) },
    clock: {
      after: (ms, f) => {
        const t = setTimeout(f, Math.min(ms, 20));
        return { cancel: () => clearTimeout(t) };
      },
      sleep: () => new Promise((r) => setTimeout(r, 1)),
    },
    http: {
      fetch: async (url, o = {}) => {
        if (o.method === "POST") {
          if (url.endsWith("/canje")) return { ok: true, status: 200, text: JSON.stringify({ token: "a".repeat(64) }) };
          if (url.endsWith("/eventos")) eventos.push(...JSON.parse(o.body));
          return { ok: true, status: 204, text: "" };
        }
        await new Promise((r) => setTimeout(r, 3));
        return { ok: true, status: 200, text: "[]" };
      },
    },
  };
  await hooks["session.start"]($, { cwd: VAULT }, async () => ({}));
  const nada = async () => ({});
  const listas = () => eventos.filter((e) => e.tipo === "tareas_fondo").map((e) => e.tareas.map((t) => t.id));
  const esperarListas = async (n) => {
    for (let i = 0; i < 300 && listas().length < n; i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(listas().length >= n, "no llegó a tiempo");
  };
  return { hooks, $, eventos, nada, listas, esperarListas, cerrar: () => hooks["session.end"]?.($, { reason: "exit" }, nada) };
}

test("el adaptador manda la lista entera al lanzar, al avisar el fin y al conciliar en Stop", async (t) => {
  const a = await arrancar();
  t.after(() => a.cerrar());
  await a.hooks["turn.start"](a.$, { turnId: "t1", text: "levanta el servidor" }, a.nada);
  const lanzar = (id, comando) =>
    a.hooks["tool.call"](a.$, { tool: "Bash", tool_use_id: `u-${id}`, command: comando, run_in_background: true }, async () => ({ result: { backgroundTaskId: id }, text: "Command running in background" }));
  await lanzar("b1", "npm run dev");
  await lanzar("b2", "npm test");
  await a.esperarListas(2);
  assert.deepEqual(a.listas().at(-1), ["b1", "b2"]);
  const b1 = a.eventos.filter((e) => e.tipo === "tareas_fondo").at(-1).tareas[0];
  assert.equal(b1.clase, "comando");
  assert.equal(b1.comando, "npm run dev");
  assert.equal(typeof b1.desde, "number");

  // El aviso de fin de b2 llega como un prompt del motor: sale de la lista.
  await a.hooks["prompt.submit"](a.$, { text: "<task-notification>\n<task-id>b2</task-id>\n<status>completed</status>\n</task-notification>", isMeta: true }, async () => ({}));
  await a.esperarListas(3);
  assert.deepEqual(a.listas().at(-1), ["b1"]);

  // Al terminar el turno, el motor ya no la nombra: terminó.
  await a.hooks["classic.Stop"](a.$, { hook_event_name: "Stop", background_tasks: [] }, async () => ({}));
  await a.esperarListas(4);
  assert.deepEqual(a.listas().at(-1), []);
  // La misma conciliación otra vez no manda nada.
  await a.hooks["classic.Stop"](a.$, { hook_event_name: "Stop", background_tasks: [] }, async () => ({}));
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(a.listas().length, 4);
});
