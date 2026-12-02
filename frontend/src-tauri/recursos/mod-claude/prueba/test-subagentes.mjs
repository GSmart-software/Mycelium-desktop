/**
 * Los subagentes en el adaptador (`DEF-228`): un subagente que terminó y Claude
 * retoma con `SendMessage` sigue con el mismo `agentId` (la herramienta
 * contesta «Resuming agent …» y su transcripción `agent-<id>.jsonl` sigue en el
 * mismo archivo). Cuando vuelve a trabajar se anuncia otra vez (`agente_inicio`)
 * y su segundo fin cuenta su tramo; uno que sigue vivo no se anuncia dos veces.
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-subagentes.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const VAULT = "C:\\Vault";

/** El adaptador con un `$` falso (lo mínimo de `test-nombre.mjs`, más `$.agent`). */
async function arrancar() {
  const { register } = await import(`../hooks/adaptador.js?v=${Math.random()}`);
  const hooks = {};
  register((nombre, a, b) => {
    hooks[nombre] = typeof a === "function" ? a : b;
    return { catch: () => {} };
  });
  const eventos = [];
  /** El estado del agente que dice `$.agent.list()` (`DEF-231`); sin él, no lo dice. */
  const motor = { estado: undefined };
  const env = { MYCELIUM_PANEL_URL: "http://x", MYCELIUM_PANEL_TOKEN: "t", MYCELIUM_PANEL_SESION: "s1", MYCELIUM_PANEL_VAULT: VAULT, MYCELIUM_PANEL_ATAJOS: "{}" };
  const $ = {
    env: { get: async (k) => env[k], set: async (k, v) => { if (v === undefined) delete env[k]; else env[k] = v; } },
    fs: { read: async () => { throw new Error("no"); }, exists: async () => false, stat: async () => ({ size: 0 }) },
    plugin: { root: "x", name: "mycelium-panel" },
    session: { version: async () => ({ version: "t" }), model: async () => "haiku", turns: async () => 0, usage: async () => ({}), info: async () => ({ transcriptPath: "C:\\p\\s1.jsonl" }) },
    agent: { list: async () => [{ id: "a1", type: "general-purpose", description: "Arreglar DEF", startTime: Date.now(), ...(motor.estado ? { status: motor.estado } : {}) }] },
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
  const esperar = async (cond) => {
    for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(cond(), "no llegó a tiempo");
  };
  const nada = async () => ({});
  return {
    hooks,
    $,
    motor,
    eventos,
    esperar,
    turnoAgente: (texto) => hooks["turn.start"]($, { turnId: "ta", agentId: "a1", text: texto }, nada),
    finAgente: () => hooks["turn.complete"]($, { turnId: "ta", agentId: "a1", reason: "answer" }, nada),
    deAgente: (tipo) => eventos.filter((e) => e.tipo === tipo && e.agente === "a1"),
    cerrar: () => hooks["session.end"]?.($, { reason: "exit" }, nada),
  };
}

test("un subagente retomado se vuelve a anunciar y su segundo fin cuenta su tramo", async (t) => {
  const a = await arrancar();
  t.after(() => a.cerrar());
  await a.hooks["turn.start"](a.$, { turnId: "t1", text: "lanza uno" }, async () => ({}));
  await a.turnoAgente("Arregla el DEF");
  // Vivo: otro turno o un paso suyo no lo anuncian de nuevo.
  await a.turnoAgente("Arregla el DEF");
  await a.esperar(() => a.deAgente("agente_inicio").length > 0);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(a.deAgente("agente_inicio").length, 1);
  await a.finAgente();
  // Un turn.complete repetido no da otro fin.
  await a.finAgente();
  await a.esperar(() => a.deAgente("agente_fin").length > 0);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(a.deAgente("agente_fin").length, 1);

  // Claude le manda un SendMessage: el agente vuelve con el mismo id.
  await new Promise((r) => setTimeout(r, 30));
  await a.hooks["turn.start"](a.$, { turnId: "t2", text: "sigue" }, async () => ({}));
  await a.turnoAgente("The coordinator sent a message while you were working:\nSigue con esto");
  await a.esperar(() => a.deAgente("agente_inicio").length === 2);
  const [primero, segundo] = a.deAgente("agente_inicio");
  assert.equal(segundo.tipo_agente, primero.tipo_agente);
  assert.equal(segundo.tarea, "Arreglar DEF");
  assert.equal(segundo.padre_paso, undefined, "no tiene una llamada a Agent nueva");
  assert.match(segundo.encargo, /Sigue con esto/);
  assert.equal(segundo.transcripcion, primero.transcripcion);
  await a.finAgente();
  await a.esperar(() => a.deAgente("agente_fin").length === 2);
  const [f1, f2] = a.deAgente("agente_fin");
  assert.ok(f2.duracion_ms < f1.duracion_ms + 30, "el segundo cuenta desde que volvió, no desde el encargo");
});

test("un subagente que espera algo suyo en segundo plano no termina hasta que termina de verdad (DEF-231)", async (t) => {
  const a = await arrancar();
  t.after(() => a.cerrar());
  const nada = async () => ({});
  await a.hooks["turn.start"](a.$, { turnId: "t1", text: "lanza uno" }, nada);
  await a.turnoAgente("Corre los tests");
  await a.esperar(() => a.deAgente("agente_inicio").length > 0);
  // El agente lanza un comando en segundo plano y termina su turno.
  await a.hooks["tool.call"](a.$, { tool: "Bash", tool_use_id: "u1", agentId: "a1", command: "npm test", run_in_background: true }, async () => ({ result: { backgroundTaskId: "b1" } }));
  await a.finAgente();
  await a.esperar(() => a.deAgente("agente_espera").length === 1);
  assert.equal(a.deAgente("agente_fin").length, 0, "espera: no terminó");
  const lista = a.eventos.filter((e) => e.tipo === "tareas_fondo").at(-1);
  assert.deepEqual(lista.tareas.map((x) => [x.id, x.agente]), [["b1", "a1"]]);
  // Un Stop de la sesión con la tarea en vuelo no lo da por terminado.
  await a.hooks["classic.Stop"](a.$, { background_tasks: [{ id: "b1", type: "shell", command: "npm test" }] }, nada);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(a.deAgente("agente_fin").length, 0);
  // La tarea termina y lo despierta: retoma (sin otro anuncio) y después termina de verdad.
  await a.turnoAgente("<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>");
  await a.esperar(() => a.eventos.filter((e) => e.tipo === "tareas_fondo").at(-1).tareas.length === 0);
  assert.equal(a.deAgente("agente_inicio").length, 1, "nunca terminó: no se vuelve a anunciar");
  await a.finAgente();
  await a.esperar(() => a.deAgente("agente_fin").length === 1);
  assert.equal(a.deAgente("agente_fin")[0].ok, true);
});

test("un subagente que el motor dice «waiting» espera; si no retoma, termina cuando ya no espera (DEF-231)", async (t) => {
  const a = await arrancar();
  t.after(() => a.cerrar());
  const nada = async () => ({});
  await a.hooks["turn.start"](a.$, { turnId: "t1", text: "lanza uno" }, nada);
  await a.turnoAgente("Vigila el build");
  await a.esperar(() => a.deAgente("agente_inicio").length > 0);
  a.motor.estado = "waiting";
  await a.finAgente();
  await a.esperar(() => a.deAgente("agente_espera").length === 1);
  // Mientras siga «waiting», un Stop no lo termina.
  await a.hooks["classic.Stop"](a.$, { background_tasks: [] }, nada);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(a.deAgente("agente_fin").length, 0);
  // Ya no espera ni retomó: en el próximo Stop, termina.
  a.motor.estado = "completed";
  await a.hooks["classic.Stop"](a.$, { background_tasks: [] }, nada);
  await a.esperar(() => a.deAgente("agente_fin").length === 1);
});
