/**
 * Una recarga del mod en el mismo proceso (`DEF-233`): Claude Code vigila la
 * carpeta de un `--plugin-dir` y, si cambia, vuelve a cargar el módulo y a
 * correr `session.start`; las variables del módulo empiezan de cero y `$.state`
 * se conserva. El token de arranque ya se canjeó (y salió del entorno): la
 * copia recargada sigue con el de la sesión, guardado en `$.state`.
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-recarga.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const VAULT = "C:\\Vault";
const SESION = "s1";
const TOKEN_SESION = "b".repeat(64);
const nada = async () => ({});

/**
 * El proceso de Claude Code: el entorno y el `$.state` que sobreviven a una
 * recarga, y lo que el canal recibió (con qué token).
 */
function proceso({ sinEstado = false } = {}) {
  const env = { MYCELIUM_PANEL_URL: "http://x", MYCELIUM_PANEL_TOKEN: "a".repeat(64), MYCELIUM_PANEL_SESION: SESION, MYCELIUM_PANEL_VAULT: VAULT, MYCELIUM_PANEL_ATAJOS: "{}" };
  const estado = new Map();
  const pedidos = [];
  let canjes = 0;
  const $ = {
    env: { get: async (k) => env[k], set: async (k, v) => { if (v === undefined) delete env[k]; else env[k] = v; } },
    state: sinEstado
      ? undefined
      : {
          get: async (ref) => ({ value: estado.get(`${ref.plugin}.${ref.key}`), version: 0 }),
          set: async (ref, valor) => {
            assert.equal(ref.plugin, "mycelium-panel", "solo escribe lo suyo");
            estado.set(`${ref.plugin}.${ref.key}`, JSON.parse(JSON.stringify(valor)));
            return { isSet: true, version: 1 };
          },
        },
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
        const token = (o.headers?.Authorization ?? "").replace("Bearer ", "");
        if (url.endsWith("/canje")) {
          // Como Mycelium: el de arranque vale una sola vez.
          if (o.method !== "POST" || token !== "a".repeat(64) || canjes++ > 0) return { ok: false, status: 401, text: "" };
          return { ok: true, status: 200, text: JSON.stringify({ token: TOKEN_SESION }) };
        }
        if (token !== TOKEN_SESION) return { ok: false, status: 401, text: "" };
        if (o.method === "POST") {
          if (url.endsWith("/eventos")) pedidos.push(...JSON.parse(o.body).map((e) => ({ ...e, token })));
          return { ok: true, status: 204, text: "" };
        }
        await new Promise((r) => setTimeout(r, 3));
        return { ok: true, status: 200, text: "[]" };
      },
    },
  };
  return { $, env, estado, pedidos, canjes: () => canjes };
}

/** Carga una copia nueva del módulo (como la recarga del motor) y corre su `session.start`. */
async function cargar($) {
  const { register } = await import(`../hooks/adaptador.js?v=${Math.random()}`);
  const hooks = {};
  register((nombre, a, b) => {
    hooks[nombre] = typeof a === "function" ? a : b;
    return { catch: () => {} };
  });
  await hooks["session.start"]($, { cwd: VAULT }, nada);
  return hooks;
}

const esperar = async (cond) => {
  for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(cond(), "no llegó a tiempo");
};

test("la copia recargada sigue con el token de la sesión, sin otro canje", async () => {
  const p = proceso();
  const primera = await cargar(p.$);
  await esperar(() => p.pedidos.some((e) => e.tipo === "hola"));
  assert.equal(p.env.MYCELIUM_PANEL_TOKEN, undefined, "el de arranque salió del entorno");
  assert.equal(p.canjes(), 1);
  assert.deepEqual(p.estado.get("mycelium-panel.canal"), { url: "http://x", sesion: SESION, token: TOKEN_SESION });

  // Claude Code recarga el mod: módulo nuevo, mismo proceso.
  const segunda = await cargar(p.$);
  await esperar(() => p.pedidos.filter((e) => e.tipo === "hola").length === 2);
  assert.equal(p.canjes(), 1, "no hubo otro canje");
  assert.ok(p.pedidos.every((e) => e.token === TOKEN_SESION));
  // Y sigue mandando lo que pasa.
  await segunda["turn.start"](p.$, { turnId: "t1", text: "hola" }, nada);
  await esperar(() => p.pedidos.some((e) => e.tipo === "turno_inicio"));

  // Al terminar la sesión, el canal guardado se olvida.
  await segunda["session.end"](p.$, { reason: "exit" }, nada);
  assert.equal(p.estado.get("mycelium-panel.canal"), null);
  await primera["session.end"]?.(p.$, { reason: "exit" }, nada);
});

test("sin canal guardado, o el de otra sesión u otro Mycelium, la copia recargada no hace nada", async () => {
  for (const guardado of [undefined, null, { url: "http://x", sesion: "otra", token: TOKEN_SESION }, { url: "http://otro", sesion: SESION, token: TOKEN_SESION }, { url: "http://x", sesion: SESION, token: "no-hex" }]) {
    const p = proceso();
    delete p.env.MYCELIUM_PANEL_TOKEN; // ya se canjeó
    if (guardado !== undefined) p.estado.set("mycelium-panel.canal", guardado);
    const h = await cargar(p.$);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(p.pedidos.length, 0, JSON.stringify(guardado));
    assert.equal(p.canjes(), 0);
    await h["session.end"]?.(p.$, { reason: "exit" }, nada);
  }
});

test("sin $.state, la primera copia funciona igual (y una recarga queda sin canal)", async () => {
  const p = proceso({ sinEstado: true });
  const h = await cargar(p.$);
  await esperar(() => p.pedidos.some((e) => e.tipo === "hola"));
  const recargada = await cargar(p.$);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(p.pedidos.filter((e) => e.tipo === "hola").length, 1);
  await recargada["session.end"]?.(p.$, { reason: "exit" }, nada);
  await h["session.end"]?.(p.$, { reason: "exit" }, nada);
});

test("una consola cualquiera (sin las variables del panel) no guarda ni lee nada", async () => {
  const p = proceso();
  for (const k of Object.keys(p.env)) delete p.env[k];
  p.estado.set("mycelium-panel.canal", { url: "http://x", sesion: SESION, token: TOKEN_SESION });
  const h = await cargar(p.$);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(p.pedidos.length, 0);
  await h["session.end"]?.(p.$, { reason: "exit" }, nada);
});
