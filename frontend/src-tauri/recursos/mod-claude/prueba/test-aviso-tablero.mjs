/**
 * El aviso del tablero al empezar una sesión del panel: el adaptador le dice a
 * Claude, por `classic.SessionStart`, que corre en el panel y que tiene
 * `mycelium_tablero`. Solo en el panel; una consola normal no lo recibe. Al
 * compactar o retomar (`FUN-M-63`) va además el tablero entero en texto, que
 * Rust da por `GET /tablero`; al empezar, no.
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-aviso-tablero.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const VAULT = "C:\\Vault";

/**
 * El adaptador con un `$` falso; `panel` decide si tiene las variables del panel.
 * `tablero` es lo que contesta `GET /tablero` (`null`: no hay; `"falla"`: error de red).
 */
async function arrancar({ panel, tablero = null }) {
  const pedidosTablero = [];
  const mod = await import(`../hooks/adaptador.js?v=${Math.random()}`);
  const hooks = {};
  mod.register((nombre, a, b) => {
    hooks[nombre] = typeof a === "function" ? a : b;
    return { catch: () => {} };
  });
  const env = panel
    ? { MYCELIUM_PANEL_URL: "http://x", MYCELIUM_PANEL_TOKEN: "t", MYCELIUM_PANEL_SESION: "s1", MYCELIUM_PANEL_VAULT: VAULT, MYCELIUM_PANEL_ATAJOS: "{}" }
    : {};
  const $ = {
    env: { get: async (k) => env[k], set: async (k, v) => { if (v === undefined) delete env[k]; else env[k] = v; } },
    fs: { read: async () => { throw new Error("no"); }, exists: async () => false, stat: async () => ({ size: 0 }) },
    plugin: { root: "x", name: "mycelium-panel" },
    session: { version: async () => ({ version: "t" }), model: async () => "haiku", turns: async () => 0, usage: async () => ({}), info: async () => ({}) },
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
          return { ok: true, status: 204, text: "" };
        }
        if (url.endsWith("/tablero")) {
          pedidosTablero.push({ url, ...o });
          if (tablero === "falla") throw new Error("sin red");
          return { ok: true, status: 200, text: JSON.stringify({ texto: tablero }) };
        }
        await new Promise((r) => setTimeout(r, 3));
        return { ok: true, status: 200, text: "[]" };
      },
    },
  };
  await hooks["session.start"]($, { cwd: VAULT }, async () => ({}));
  return { hooks, $, aviso: mod.AVISO_TABLERO, pedidosTablero, cerrar: () => hooks["session.end"]?.($, { reason: "exit" }, async () => ({})) };
}

test("una sesión del panel recibe el aviso del tablero, sumado a lo que ya traía", async () => {
  const a = await arrancar({ panel: true });
  const r = await a.hooks["classic.SessionStart"](a.$, { source: "startup" }, async () => ({ additionalContext: ["otro hook"] }));
  assert.deepEqual(r.additionalContext, ["otro hook", a.aviso]);
  assert.match(a.aviso, /mycelium_tablero/);
  assert.match(a.aviso, /panel de Claude de Mycelium/);
  await a.cerrar();
});

test("también al retomar o compactar (el aviso no depende del origen)", async () => {
  const a = await arrancar({ panel: true });
  for (const source of ["resume", "compact"]) {
    const r = await a.hooks["classic.SessionStart"](a.$, { source }, async () => ({}));
    assert.deepEqual(r.additionalContext, [a.aviso], "sin tablero guardado, solo el aviso");
  }
  await a.cerrar();
});

test("el aviso nombra «En curso» y «Para comprobar»", async () => {
  const a = await arrancar({ panel: true });
  assert.match(a.aviso, /en_curso/);
  assert.match(a.aviso, /cuando cambia el rumbo/);
  assert.match(a.aviso, /comprobar/);
  await a.cerrar();
});

test("al compactar o retomar va además el tablero entero, pedido a Mycelium", async () => {
  const texto = "El tablero de esta sesión…\n\n## En curso\nArreglando X; falta Y";
  const a = await arrancar({ panel: true, tablero: texto });
  for (const source of ["compact", "resume"]) {
    const r = await a.hooks["classic.SessionStart"](a.$, { source }, async () => ({ additionalContext: ["otro hook"] }));
    assert.deepEqual(r.additionalContext, ["otro hook", a.aviso, texto]);
  }
  assert.equal(a.pedidosTablero.length, 2);
  assert.equal(a.pedidosTablero[0].method, "GET");
  assert.match(a.pedidosTablero[0].headers.Authorization, /^Bearer [0-9a-f]{64}$/);
  assert.ok(a.pedidosTablero[0].timeoutMs > 0, "con tope de espera");
  await a.cerrar();
});

test("al empezar (o con clear o fork) no se pide el tablero", async () => {
  const a = await arrancar({ panel: true, tablero: "algo" });
  for (const source of ["startup", "clear", "fork", undefined]) {
    const r = await a.hooks["classic.SessionStart"](a.$, { source }, async () => ({}));
    assert.deepEqual(r.additionalContext, [a.aviso]);
  }
  assert.equal(a.pedidosTablero.length, 0);
  await a.cerrar();
});

test("si no se puede pedir el tablero, va solo el aviso", async () => {
  const a = await arrancar({ panel: true, tablero: "falla" });
  const r = await a.hooks["classic.SessionStart"](a.$, { source: "compact" }, async () => ({}));
  assert.deepEqual(r.additionalContext, [a.aviso]);
  await a.cerrar();
});

test("una consola normal no recibe el aviso", async () => {
  const a = await arrancar({ panel: false, tablero: "algo" });
  const r = await a.hooks["classic.SessionStart"](a.$, { source: "startup" }, async () => ({ additionalContext: ["otro hook"] }));
  assert.deepEqual(r.additionalContext, ["otro hook"]);
  const c = await a.hooks["classic.SessionStart"](a.$, { source: "compact" }, async () => ({}));
  assert.deepEqual(c.additionalContext ?? [], []);
  assert.equal(a.pedidosTablero.length, 0);
});
