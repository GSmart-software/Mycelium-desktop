/**
 * El aviso del tablero al empezar una sesión del panel: el adaptador le dice a
 * Claude, por `classic.SessionStart`, que corre en el panel y que tiene
 * `mycelium_tablero`. Solo en el panel; una consola normal no lo recibe.
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-aviso-tablero.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const VAULT = "C:\\Vault";

/** El adaptador con un `$` falso; `panel` decide si tiene las variables del panel. */
async function arrancar({ panel }) {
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
        await new Promise((r) => setTimeout(r, 3));
        return { ok: true, status: 200, text: "[]" };
      },
    },
  };
  await hooks["session.start"]($, { cwd: VAULT }, async () => ({}));
  return { hooks, $, aviso: mod.AVISO_TABLERO, cerrar: () => hooks["session.end"]?.($, { reason: "exit" }, async () => ({})) };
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
    assert.deepEqual(r.additionalContext, [a.aviso]);
  }
  await a.cerrar();
});

test("una consola normal no recibe el aviso", async () => {
  const a = await arrancar({ panel: false });
  const r = await a.hooks["classic.SessionStart"](a.$, { source: "startup" }, async () => ({ additionalContext: ["otro hook"] }));
  assert.deepEqual(r.additionalContext, ["otro hook"]);
});
