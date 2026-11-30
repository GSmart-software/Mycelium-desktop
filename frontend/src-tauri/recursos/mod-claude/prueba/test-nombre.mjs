/**
 * El nombre de la sesión en el adaptador (`DEF-226`): el nombre es el de la
 * sesión de Claude Code y lo decide Rust; el adaptador solo da pistas
 * (`titulo`) y renombra con `/rename` (orden `renombrar`).
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-nombre.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const VAULT = "C:\\Vault";

/** El adaptador con un `$` falso; `run` es el `$.command.run`. */
async function arrancar({ retomada = false, run = async () => ({ exitCode: 0 }) } = {}) {
  const { register } = await import(`../hooks/adaptador.js?v=${Math.random()}`);
  const hooks = {};
  register((nombre, a, b) => {
    hooks[nombre] = typeof a === "function" ? a : b;
    return { catch: () => {} };
  });
  const eventos = [];
  const respuestas = [];
  const corridos = [];
  let ordenes = [];
  const env = { MYCELIUM_PANEL_URL: "http://x", MYCELIUM_PANEL_TOKEN: "t", MYCELIUM_PANEL_SESION: "s1", MYCELIUM_PANEL_VAULT: VAULT, MYCELIUM_PANEL_ATAJOS: "{}" };
  if (retomada) env.MYCELIUM_PANEL_RETOMADA = "1";
  const $ = {
    env: { get: async (k) => env[k], set: async (k, v) => { if (v === undefined) delete env[k]; else env[k] = v; } },
    fs: { read: async () => { throw new Error("no"); }, exists: async () => false, stat: async () => ({ size: 0 }) },
    plugin: { root: "x", name: "mycelium-panel" },
    session: { version: async () => ({ version: "t" }), model: async () => "haiku", turns: async () => 0, usage: async () => ({}), info: async () => ({}) },
    tool: { list: async () => [] },
    command: {
      list: async () => [],
      run: async (c) => {
        corridos.push(c);
        return run(c);
      },
    },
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
          if (url.endsWith("/respuestas")) respuestas.push(...JSON.parse(o.body));
          return { ok: true, status: 204, text: "" };
        }
        await new Promise((r) => setTimeout(r, 3));
        const t = JSON.stringify(ordenes);
        ordenes = [];
        return { ok: true, status: 200, text: t };
      },
    },
  };
  await hooks["session.start"]($, { cwd: VAULT }, async () => ({}));
  const esperar = async (cond) => {
    for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
    assert.ok(cond(), "no llegó a tiempo");
  };
  return {
    hooks,
    $,
    eventos,
    respuestas,
    corridos,
    esperar,
    ordenar: (o) => ordenes.push(o),
    titulos: () => eventos.filter((e) => e.tipo === "titulo").map((e) => e.titulo),
    cerrar: () => hooks["session.end"]?.($, { reason: "exit" }, async () => ({})),
  };
}

const primerMensaje = async (a, texto) => {
  await a.hooks["prompt.submit"](a.$, { text: texto }, async () => ({}));
  await a.hooks["turn.start"](a.$, { turnId: "t1", text: texto }, async () => ({}));
};

test("sesión nueva: el primer mensaje da una pista de nombre", async () => {
  const a = await arrancar();
  await primerMensaje(a, "Revisa la bandeja");
  await a.esperar(() => a.eventos.some((e) => e.tipo === "mensaje_usuario"));
  await a.cerrar();
  assert.deepEqual(a.titulos(), ["Revisa la bandeja"]);
});

test("retomada: el primer mensaje no propone otro nombre (no pisa el renombre)", async () => {
  const a = await arrancar({ retomada: true });
  await primerMensaje(a, "sigue");
  await a.esperar(() => a.eventos.some((e) => e.tipo === "mensaje_usuario"));
  await a.cerrar();
  assert.deepEqual(a.titulos(), []);
});

test("orden renombrar: corre /rename con el nombre y avisa a Rust", async () => {
  const a = await arrancar();
  a.ordenar({ orden: "renombrar", id: "r1", titulo: "  Mi nombre " });
  await a.esperar(() => a.respuestas.some((r) => r.orden_id === "r1"));
  await a.cerrar();
  assert.deepEqual(a.corridos, [{ command: "rename", args: "Mi nombre" }]);
  assert.equal(a.respuestas.find((r) => r.orden_id === "r1").ok, true);
  assert.deepEqual(a.titulos(), [""], "una pista vacía: el nombre lo lee Rust de la transcripción");
  assert.equal(a.eventos.some((e) => e.tipo === "comando_inicio"), false, "no se ve como comando");
});

test("orden renombrar que falla o no responde: error visible, sin pista", async () => {
  const a = await arrancar({ run: async () => { throw new Error("ocupado"); } });
  a.ordenar({ orden: "renombrar", id: "r1", titulo: "X" });
  await a.esperar(() => a.respuestas.some((r) => r.orden_id === "r1"));
  assert.equal(a.respuestas.find((r) => r.orden_id === "r1").ok, false);
  assert.match(a.eventos.find((e) => e.tipo === "error").mensaje, /ocupado/);
  await a.cerrar();
  assert.deepEqual(a.titulos(), []);

  const b = await arrancar({ run: () => new Promise(() => {}) });
  b.ordenar({ orden: "renombrar", id: "r2", titulo: "X" });
  await b.esperar(() => b.respuestas.some((r) => r.orden_id === "r2"));
  assert.match(b.respuestas.find((r) => r.orden_id === "r2").error, /no respondió/);
  await b.cerrar();
});

test("un /rename escrito en la terminal también avisa", async () => {
  const a = await arrancar();
  await a.hooks["command.run"](a.$, { command: "rename", args: "Otro" }, async () => ({}));
  await a.hooks["command.run"](a.$, { command: "context" }, async () => ({}));
  await a.esperar(() => a.titulos().length > 0);
  await a.cerrar();
  assert.deepEqual(a.titulos(), [""]);
});
