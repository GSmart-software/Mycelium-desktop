/**
 * Pruebas del canje del token de arranque (`FUN-XL-06`, `POST /canje`): el mod
 * cambia el token de `MYCELIUM_PANEL_TOKEN` por el de la sesión, una sola vez,
 * contra el servidor falso de verdad (`servidor-falso.mjs`):
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-canje.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { canjearToken } from "../hooks/canal.js";

/** Un `$` con lo que usa `canjearToken`: `$.http.fetch` sobre `fetch`. */
const $ = {
  http: {
    fetch: async (url, init) => {
      const r = await fetch(url, init);
      return { status: r.status, ok: r.ok, text: await r.text() };
    },
  },
};

/** Levanta el servidor falso con un token de arranque conocido. */
async function servidor(arranque) {
  const ruta = fileURLToPath(new URL("./servidor-falso.mjs", import.meta.url));
  const hijo = spawn(process.execPath, [ruta, "--token", arranque, "--silencio"], { stdio: ["pipe", "pipe", "inherit"] });
  const url = await new Promise((resolve, reject) => {
    let salida = "";
    hijo.stdout.on("data", (d) => {
      salida += d;
      const m = /MYCELIUM_PANEL_URL=(\S+)/.exec(salida);
      if (m) resolve(m[1]);
    });
    hijo.on("exit", () => reject(new Error("el servidor falso terminó")));
  });
  return { url, cerrar: () => hijo.kill() };
}

test("el token de arranque se canjea una sola vez, y solo el de la sesión abre las demás rutas", async () => {
  const arranque = "a".repeat(64);
  const s = await servidor(arranque);
  try {
    // Antes del canje, el de arranque no sirve para las órdenes.
    const antes = await $.http.fetch(`${s.url}/ordenes?espera=0`, { method: "GET", headers: { Authorization: `Bearer ${arranque}` } });
    assert.equal(antes.status, 401);
    const token = await canjearToken($, `${s.url}/`, arranque);
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.notEqual(token, arranque);
    // Un segundo canje (otro proceso con el de arranque): nada.
    assert.equal(await canjearToken($, s.url, arranque), null);
    // Con el de la sesión, sí; con el de arranque, no.
    const con = await $.http.fetch(`${s.url}/ordenes?espera=0`, { method: "GET", headers: { Authorization: `Bearer ${token}` } });
    assert.equal(con.status, 200);
    const sin = await $.http.fetch(`${s.url}/ordenes?espera=0`, { method: "GET", headers: { Authorization: `Bearer ${arranque}` } });
    assert.equal(sin.status, 401);
    // El de la sesión no se canjea.
    assert.equal(await canjearToken($, s.url, token), null);
  } finally {
    s.cerrar();
  }
});

test("sin servidor, o con una respuesta rara, no hay token", async () => {
  assert.equal(await canjearToken($, "http://127.0.0.1:1", "a".repeat(64)), null);
  const raro = { http: { fetch: async () => ({ status: 200, ok: true, text: '{"token":"no-hex"}' }) } };
  assert.equal(await canjearToken(raro, "http://x", "a"), null);
  const roto = { http: { fetch: async () => ({ status: 200, ok: true, text: "no es json" }) } };
  assert.equal(await canjearToken(roto, "http://x", "a"), null);
});
