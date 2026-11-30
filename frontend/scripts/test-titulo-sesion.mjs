// El nombre de una sesión del panel de Claude al rehacer su vista desde el
// registro (`DEF-225`, `DEF-226`): al volver de la ventana propia o al reabrir,
// la vista se rehace con `reducirTodos(vistaVacia, registro)`. Desde `DEF-226`
// el nombre es el de la sesión de Claude Code: Rust lo agrega al final del
// registro (`claude_registro`) y un renombre llega a todas las ventanas como
// `EVENTO_TAURI_TITULO`. La política misma (qué nombre vale) la prueba
// `cargo test --lib panel_claude`.
//
//   node --test scripts/test-titulo-sesion.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const aUrl = (codigo) => `data:text/javascript,${encodeURIComponent(codigo)}`;

async function fuente(ruta, mapa = {}) {
  const texto = await readFile(fileURLToPath(new URL(ruta, import.meta.url)), "utf8");
  let { outputText } = ts.transpileModule(texto, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  for (const [especificador, url] of Object.entries(mapa)) {
    outputText = outputText.split(`"${especificador}"`).join(`"${url}"`);
  }
  return aUrl(outputText);
}

const formatoUrl = await fuente("../lib/ia/sesion/formato.ts");
const modeloUrl = await fuente("../lib/ia/sesion/modelo.ts");
const { vistaVacia } = await import(modeloUrl);
const R = await import(await fuente("../lib/ia/sesion/reductor.ts", { "./modelo": modeloUrl, "./formato": formatoUrl }));
const T = await import(await fuente("../lib/claude/titulo.ts"));

const T0 = Date.UTC(2026, 10, 29, 12, 0, 0);
const hola = { tipo: "hola", sesion: "s1", ts: T0, protocolo: "1.0.0", servicio: "claude-code", version_adaptador: "1.0.0", capacidades: ["conversacion"] };
const msj = (texto, ts) => ({ tipo: "mensaje_usuario", sesion: "s1", ts, turno: `t${ts}`, texto });
const titulo = (t, ts) => ({ tipo: "titulo", sesion: "s1", ts, titulo: t });
const rehacer = (registro) => R.reducirTodos(vistaVacia("s1", T0), registro);

test("reproducción (DEF-225): un registro sin título rehace la vista como «Nueva sesión»", () => {
  assert.equal(rehacer([hola, msj("hola", T0 + 1)]).titulo, "Nueva sesión");
});

test("el nombre que Rust agrega al final del registro le gana a uno viejo del registro", () => {
  // Un registro con el título provisional del primer mensaje y, al final, el
  // de la sesión de Claude Code (renombrada en la otra ventana o con /rename).
  const registro = [hola, titulo("Título automático", T0 + 1), msj("x", T0 + 2), titulo("Mi nombre", T0 + 2)];
  const v = rehacer(registro);
  assert.equal(v.titulo, "Mi nombre");
  // El nombre no agrega nada a la conversación ni la mueve en el tiempo.
  assert.equal(v.elementos.length, rehacer([hola, msj("x", T0 + 2)]).elementos.length);
  assert.equal(v.actualizada, T0 + 2);
});

test("un renombre que llega por EVENTO_TAURI_TITULO cambia la vista sin moverla", () => {
  const v = rehacer([hola, msj("x", T0 + 2)]);
  // Lo que hace el oyente de `panelClaudeStore`: con el `ts` de la vista.
  const despues = R.reducirTodos(v, [titulo("Renombrada", v.actualizada)]);
  assert.equal(despues.titulo, "Renombrada");
  assert.equal(despues.actualizada, v.actualizada);
});

test("lo que se muestra: la vista; sin vista (o sin nombre todavía), la lista", () => {
  assert.equal(T.tituloElegido("Vista", "Lista"), "Vista");
  assert.equal(T.tituloElegido("Nueva sesión", "Lista"), "Lista");
  assert.equal(T.tituloElegido(undefined, "Lista"), "Lista");
  assert.equal(T.tituloElegido(undefined, undefined), "Nueva sesión");
  assert.equal(T.tituloElegido("Nueva sesión", ""), "Nueva sesión");
  assert.equal("tituloQueFalta" in T, false, "ya no hay un nombre del índice que completar");
});
