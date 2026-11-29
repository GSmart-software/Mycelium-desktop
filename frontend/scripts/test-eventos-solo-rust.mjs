// Los eventos que una ventana recibe los emite Rust, nunca otra webview.
//
// La app usa los eventos de Tauri como mensajes de Rust a una ventana: los
// pedidos del MCP de control (`mcp-pedido`), los archivos abiertos desde el
// sistema (`open-files`), la captura rápida (`captura-anotar`), el watcher
// (`vault-cambios`), la consola (`terminal-*`), el panel de Claude
// (`panel-claude-*`)… Los oyentes los atienden sin preguntar quién los mandó.
// Eso solo es seguro si ninguna webview puede emitirlos, y `core:default`
// incluye `core:event:default`, que da `plugin:event|emit` y `emit_to` a todas
// las ventanas. Por eso las capabilities listan los permisos de `core` uno por
// uno, con escuchar pero sin emitir, y el frontend no emite nada.
//
//   node --test scripts/test-eventos-solo-rust.mjs
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const FRONTEND = join(dirname(fileURLToPath(import.meta.url)), "..");
const CAPABILITIES = join(FRONTEND, "src-tauri", "capabilities");
const leer = async (ruta) => (await readFile(ruta, "utf8")).replace(/\r\n/g, "\n");

/** Permisos que dejan a una webview emitir eventos. */
const EMITEN = new Set(["core:default", "core:event:default", "core:event:allow-emit", "core:event:allow-emit-to"]);

test("ninguna capability deja a una webview emitir eventos", async () => {
  const archivos = (await readdir(CAPABILITIES)).filter((f) => f.endsWith(".json"));
  assert.ok(archivos.length > 0, "no hay capabilities");
  for (const archivo of archivos) {
    const cap = JSON.parse(await leer(join(CAPABILITIES, archivo)));
    const permisos = (cap.permissions ?? []).map((p) => (typeof p === "string" ? p : p.identifier));
    const prohibidos = permisos.filter((p) => EMITEN.has(p));
    assert.deepEqual(prohibidos, [], `${archivo} da permiso de emitir eventos: ${prohibidos.join(", ")}`);
    // Sin escuchar no llegaría nada de Rust: la ventana quedaría sorda.
    assert.ok(permisos.includes("core:event:allow-listen"), `${archivo} no puede escuchar eventos`);
  }
});

/** Los .ts/.tsx de la app (sin dependencias, compilados ni estos scripts). */
async function fuentes(dir, lista = []) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (["node_modules", ".next", "out", "scripts", "src-tauri", "public"].includes(e.name)) continue;
    const ruta = join(dir, e.name);
    if (e.isDirectory()) await fuentes(ruta, lista);
    else if (/\.tsx?$/.test(e.name)) lista.push(ruta);
  }
  return lista;
}

test("el frontend no emite eventos de Tauri", async () => {
  const lista = await fuentes(FRONTEND);
  assert.ok(lista.length > 50, "no se encontraron las fuentes del frontend");
  for (const ruta of lista) {
    const texto = await leer(ruta);
    // `emit(`, `emitTo(`, `.emit(`, `.emitTo(`; no `emitir(` ni comentarios con `emit_to`.
    const codigo = texto.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(codigo, /\bemit(To)?\s*[(<]/, `${relative(FRONTEND, ruta)} emite un evento de Tauri`);
  }
});

test("el oyente del MCP de control exige el canal abierto y se quita al cerrarlo", async () => {
  const fuente = await leer(join(FRONTEND, "lib", "mcpControl.ts"));
  const contestar = fuente.slice(fuente.indexOf("async function contestar("));
  assert.match(contestar.slice(0, 200), /if \(!controlVigente\(\)\) return;/, "contestar no comprueba controlVigente al empezar");
  const vigente = fuente.slice(fuente.indexOf("function controlVigente("), fuente.indexOf("async function contestar("));
  assert.match(vigente, /canalAbierto/, "controlVigente no mira el canal");
  assert.match(vigente, /config\.controlIa/, "controlVigente no mira la decisión de esta máquina (DEF-169)");
  const cerrar = fuente.slice(fuente.indexOf("async function cerrarCanal("));
  const cuerpo = cerrar.slice(0, cerrar.indexOf("\n}\n"));
  assert.ok(
    cuerpo.indexOf("soltarEscucha()") >= 0 && cuerpo.indexOf("soltarEscucha()") < cuerpo.indexOf("mcp_control_apagar"),
    "cerrarCanal tiene que quitar el oyente antes de apagar el canal en Rust",
  );
});
