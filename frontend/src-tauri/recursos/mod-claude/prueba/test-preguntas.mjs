/**
 * Las preguntas de Claude en el panel (`DEF-229`): una llamada a
 * AskUserQuestion llega al hook `classic.PermissionRequest`, el adaptador manda
 * `pregunta`, espera la orden `responder_pregunta` y contesta permitiendo con
 * `updatedInput.answers` (el motor lo acepta para AskUserQuestion y
 * ExitPlanMode). Sin canal, o si se contesta en la terminal, sigue el motor.
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-preguntas.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { preguntasDeEntrada, revisarRespuestas } from "../hooks/pasos.js";

const VAULT = "C:\\Vault";

const UNA = {
  questions: [
    {
      question: "¿Qué biblioteca usamos?",
      header: "Biblioteca",
      multiSelect: false,
      options: [
        { label: "date-fns", description: "Funciones sueltas." },
        { label: "Luxon", description: "Objetos inmutables.", preview: "DateTime.now()" },
      ],
    },
  ],
};

const DOS = {
  questions: [
    ...UNA.questions,
    {
      question: "¿Qué partes activamos?",
      header: "Partes",
      multiSelect: true,
      options: [{ label: "Panel" }, { label: "Menú" }, { label: "Atajo" }],
    },
  ],
};

// ── Lo puro ──────────────────────────────────────────────────────────────────

test("las preguntas en la forma del protocolo", () => {
  const p = preguntasDeEntrada(DOS);
  assert.equal(p.length, 2);
  assert.deepEqual(p[0], {
    pregunta: "¿Qué biblioteca usamos?",
    encabezado: "Biblioteca",
    opciones: [
      { etiqueta: "date-fns", descripcion: "Funciones sueltas." },
      { etiqueta: "Luxon", descripcion: "Objetos inmutables.", vista_previa: "DateTime.now()" },
    ],
    multiple: false,
  });
  assert.equal(p[1].multiple, true);
  assert.equal(preguntasDeEntrada({}), null);
  assert.equal(preguntasDeEntrada({ questions: [{ question: "¿x?", options: [] }] }), null, "sin opciones no se sabe mostrar");
  assert.equal(preguntasDeEntrada({ questions: [{ question: "¿Cuántas?", kind: "number", min: 1, max: 5, options: [] }] })[0].forma, "numero");
});

test("las respuestas: una por pregunta, las varias unidas por «, »", () => {
  const p = preguntasDeEntrada(DOS);
  assert.deepEqual(revisarRespuestas(p, { "¿Qué biblioteca usamos?": "Luxon", "¿Qué partes activamos?": ["Panel", "Atajo"] }).respuestas, {
    "¿Qué biblioteca usamos?": "Luxon",
    "¿Qué partes activamos?": "Panel, Atajo",
  });
  assert.match(revisarRespuestas(p, { "¿Qué biblioteca usamos?": "Luxon" }).error, /Partes/);
  assert.match(revisarRespuestas(p, { "¿Qué biblioteca usamos?": "  ", "¿Qué partes activamos?": "x" }).error, /Biblioteca/);
  assert.ok(revisarRespuestas(p, null).error);
});

// ── El hook, con un `$` falso ────────────────────────────────────────────────

async function arrancar({ caido = false } = {}) {
  const { register } = await import(`../hooks/adaptador.js?v=${Math.random()}`);
  const hooks = {};
  register((nombre, a, b) => {
    const f = typeof a === "function" ? a : b;
    hooks[nombre] = f;
    return {
      catch: (g) => {
        hooks[nombre] = async (...x) => {
          try {
            return await f(...x);
          } catch (e) {
            return g(e);
          }
        };
      },
    };
  });
  const eventos = [];
  const respuestas = [];
  let ordenes = [];
  const env = { MYCELIUM_PANEL_URL: "http://x", MYCELIUM_PANEL_TOKEN: "t", MYCELIUM_PANEL_SESION: "s1", MYCELIUM_PANEL_VAULT: VAULT, MYCELIUM_PANEL_ATAJOS: "{}" };
  const $ = {
    env: { get: async (k) => env[k], set: async (k, v) => { if (v === undefined) delete env[k]; else env[k] = v; } },
    fs: { read: async () => { throw new Error("no"); }, exists: async () => false, stat: async () => ({ size: 0 }) },
    plugin: { root: "x", name: "mycelium-panel" },
    session: { version: async () => ({ version: "t" }), model: async () => "haiku", turns: async () => 0, usage: async () => ({}), info: async () => ({}) },
    agent: { list: async () => [] },
    tool: { list: async () => [] },
    command: { list: async () => [] },
    clock: {
      after: (ms, f) => {
        const t = setTimeout(f, Math.min(ms, 5));
        return { cancel: () => clearTimeout(t) };
      },
      sleep: () => new Promise((r) => setTimeout(r, 1)),
    },
    http: {
      fetch: async (url, o = {}) => {
        if (o.method === "POST") {
          if (url.endsWith("/canje")) return { ok: true, status: 200, text: JSON.stringify({ token: "a".repeat(64) }) };
          if (url.endsWith("/eventos")) eventos.push(...JSON.parse(o.body));
          if (url.endsWith("/respuestas")) respuestas.push(...JSON.parse(o.body));
          return { ok: true, status: 204, text: "" };
        }
        if (caido) return { ok: false, status: 500, text: "" };
        await new Promise((r) => setTimeout(r, 3));
        const t = JSON.stringify(ordenes);
        ordenes = [];
        return { ok: true, status: 200, text: t };
      },
    },
  };
  await hooks["session.start"]($, { cwd: VAULT }, async () => ({}));
  const esperar = async (cond) => {
    for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(cond(), "no llegó a tiempo");
  };
  const preguntas = () => eventos.filter((e) => e.tipo === "pregunta");
  /** La llamada a AskUserQuestion: `tool.call` y, adentro, el pedido de permiso. */
  const preguntar = (tool_input, { agente, motor } = {}) => {
    const next = Object.assign(async () => ({ decision: { behavior: "ask" } }), { signal: { aborted: false } });
    let permiso;
    const llamada = hooks["tool.call"]($, { tool: "AskUserQuestion", tool_use_id: "tu1", ...(agente ? { agentId: agente } : {}), ...tool_input }, async () => {
      permiso = hooks["classic.PermissionRequest"]($, { tool_name: "AskUserQuestion", tool_input, cwd: VAULT, ...(agente ? { agent_id: agente } : {}) }, next);
      const d = motor ? await motor(permiso, next) : await permiso;
      return d?.decision?.updatedInput?.answers ? { result: { questions: tool_input.questions, answers: d.decision.updatedInput.answers }, text: "ok" } : { text: "ok", decision: d };
    });
    return { llamada, permiso: () => permiso, next };
  };
  const ordenar = (o) => ordenes.push({ id: `o${Math.random()}`, ...o });
  const cerrar = async () => hooks["session.end"]?.($, { reason: "exit" }, async () => ({}));
  return { hooks, $, eventos, respuestas, preguntas, preguntar, ordenar, esperar, cerrar };
}

test("pregunta simple: el evento, la orden y la respuesta con answers", async () => {
  const a = await arrancar();
  const { llamada } = a.preguntar(UNA);
  await a.esperar(() => a.preguntas().length === 1);
  const ev = a.preguntas()[0];
  assert.equal(ev.paso, "tu1");
  assert.equal(ev.pregunta, "preg-tu1");
  assert.equal(ev.preguntas[0].opciones[1].vista_previa, "DateTime.now()");
  assert.ok(!a.eventos.some((e) => e.tipo === "espera_terminal"), "ya no manda a la terminal");

  // Una respuesta incompleta se rechaza y la pregunta sigue en pie.
  a.ordenar({ orden: "responder_pregunta", pregunta: ev.pregunta, respuestas: {} });
  await a.esperar(() => a.respuestas.length === 1);
  assert.equal(a.respuestas[0].ok, false);

  a.ordenar({ orden: "responder_pregunta", pregunta: ev.pregunta, respuestas: { "¿Qué biblioteca usamos?": "Luxon" } });
  const r = await llamada;
  assert.deepEqual(r.result.answers, { "¿Qué biblioteca usamos?": "Luxon" });
  await a.esperar(() => a.eventos.some((e) => e.tipo === "pregunta_resuelta"));
  const resuelta = a.eventos.find((e) => e.tipo === "pregunta_resuelta");
  assert.equal(resuelta.por, "usuario");
  assert.deepEqual(resuelta.respuestas, { "¿Qué biblioteca usamos?": "Luxon" });
  await a.cerrar();
});

test("varias preguntas, una múltiple y una con «Otro» (texto libre)", async () => {
  const a = await arrancar();
  const { llamada } = a.preguntar(DOS);
  await a.esperar(() => a.preguntas().length === 1);
  a.ordenar({
    orden: "responder_pregunta",
    pregunta: a.preguntas()[0].pregunta,
    respuestas: { "¿Qué biblioteca usamos?": "Temporal, cuando esté estable", "¿Qué partes activamos?": ["Panel", "Menú"] },
  });
  const r = await llamada;
  assert.deepEqual(r.result.answers, { "¿Qué biblioteca usamos?": "Temporal, cuando esté estable", "¿Qué partes activamos?": "Panel, Menú" });
  await a.cerrar();
});

test("contestada en la terminal cruda: la tarjeta se cierra sola con lo que se eligió", async () => {
  const a = await arrancar();
  const { llamada } = a.preguntar(UNA, {
    // El motor contesta por el diálogo de la terminal: el hook se corta y el turno sigue.
    motor: async (permiso, next) => {
      await a.esperar(() => a.preguntas().length === 1);
      next.signal.aborted = true;
      await permiso;
      return { decision: { behavior: "allow", updatedInput: { ...UNA, answers: { "¿Qué biblioteca usamos?": "date-fns" } } } };
    },
  });
  await llamada;
  await a.esperar(() => a.eventos.some((e) => e.tipo === "pregunta_resuelta"));
  const resuelta = a.eventos.find((e) => e.tipo === "pregunta_resuelta");
  assert.equal(resuelta.por, "terminal");
  await a.cerrar();
});

test("la pregunta de un subagente lleva su agente", async () => {
  const a = await arrancar();
  const { llamada } = a.preguntar(UNA, { agente: "ag1" });
  await a.esperar(() => a.preguntas().length === 1);
  assert.equal(a.preguntas()[0].agente, "ag1");
  a.ordenar({ orden: "responder_pregunta", pregunta: a.preguntas()[0].pregunta, respuestas: { "¿Qué biblioteca usamos?": "Luxon" } });
  await llamada;
  await a.cerrar();
});

test("interrumpir el turno cierra la pregunta sin inventar una respuesta", async () => {
  const a = await arrancar();
  const { llamada } = a.preguntar(UNA);
  await a.esperar(() => a.preguntas().length === 1);
  a.ordenar({ orden: "interrumpir" });
  const r = await llamada;
  assert.equal(r.decision.decision.behavior, "deny");
  await a.esperar(() => a.eventos.some((e) => e.tipo === "pregunta_resuelta"));
  assert.equal(a.eventos.find((e) => e.tipo === "pregunta_resuelta").por, "usuario");
  await a.cerrar();
});

test("una entrada que no se sabe mostrar va a la terminal, como antes", async () => {
  const a = await arrancar();
  let paso = false;
  const r = await a.hooks["classic.PermissionRequest"](
    {},
    { tool_name: "AskUserQuestion", tool_input: { questions: [] }, cwd: VAULT },
    Object.assign(async () => {
      paso = true;
      return { decision: { behavior: "ask" } };
    }, { signal: { aborted: false } }),
  );
  assert.ok(paso, "siguió el motor");
  assert.equal(r.decision.behavior, "ask");
  assert.equal(a.preguntas().length, 0);
  await a.cerrar();
});

test("si la pregunta no llega al hook del permiso, se avisa con la pregunta y la versión (DEF-238)", async () => {
  const a = await arrancar();
  let soltar;
  const llamada = a.hooks["tool.call"](a.$, { tool: "AskUserQuestion", tool_use_id: "tu1", ...UNA }, () => new Promise((r) => (soltar = r)));
  const avisos = () => a.eventos.filter((e) => e.tipo === "espera_terminal");
  await a.esperar(() => avisos().length === 1);
  const [ev] = avisos();
  assert.equal(ev.paso, "tu1");
  assert.equal(ev.version_servicio, "t");
  assert.equal(ev.preguntas[0].pregunta, UNA.questions[0].question);
  assert.equal(a.preguntas().length, 0);
  soltar({ text: "ok" });
  await llamada;
  await a.cerrar();
});

// ── Aprobar un plan (ExitPlanMode) ───────────────────────────────────────────

const pedirPlan = (a, tool_input) => {
  const next = Object.assign(async () => ({ decision: { behavior: "ask" } }), { signal: { aborted: false } });
  return a.hooks["classic.PermissionRequest"](a.$, { tool_name: "ExitPlanMode", tool_input, cwd: VAULT }, next);
};

test("un plan aprobado: la tarjeta con el plan y el permiso con la entrada tal cual", async () => {
  const a = await arrancar();
  const p = pedirPlan(a, { plan: "## Plan\n\n1. Hacer X" });
  await a.esperar(() => a.preguntas().length === 1);
  const ev = a.preguntas()[0];
  assert.equal(ev.clase, "plan");
  assert.equal(ev.plan, "## Plan\n\n1. Hacer X");
  assert.deepEqual(ev.preguntas, []);
  a.ordenar({ orden: "responder_pregunta", pregunta: ev.pregunta, plan: "aprobar" });
  const r = await p;
  assert.equal(r.decision.behavior, "allow");
  assert.deepEqual(r.decision.updatedInput, { plan: "## Plan\n\n1. Hacer X" });
  await a.esperar(() => a.eventos.some((e) => e.tipo === "pregunta_resuelta"));
  assert.equal(a.eventos.find((e) => e.tipo === "pregunta_resuelta").plan, "aprobar");
  await a.cerrar();
});

test("seguir planificando: se niega con lo que dijo la persona", async () => {
  const a = await arrancar();
  const p = pedirPlan(a, { plan: "x" });
  await a.esperar(() => a.preguntas().length === 1);
  a.ordenar({ orden: "responder_pregunta", pregunta: a.preguntas()[0].pregunta, respuestas: { x: "y" } });
  await a.esperar(() => a.respuestas.length === 1);
  assert.equal(a.respuestas[0].ok, false, "un plan no se responde con respuestas");
  a.ordenar({ orden: "responder_pregunta", pregunta: a.preguntas()[0].pregunta, plan: "seguir", motivo: "Falta el paso de pruebas" });
  const r = await p;
  assert.equal(r.decision.behavior, "deny");
  assert.match(r.decision.message, /seguir planificando: Falta el paso de pruebas/);
  await a.cerrar();
});
