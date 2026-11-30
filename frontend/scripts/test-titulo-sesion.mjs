// El título de una sesión del panel de Claude al rehacer su vista desde el
// registro (`DEF-225`): al volver de la ventana propia, la vista se rehace con
// `reducirTodos(vistaVacia, registro)`, y el registro no trae el renombre (vive
// solo en el índice) ni el título de una anterior. El índice manda.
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

/** Lo que hace `recuperar` (desprender.ts) + `completarDesdeIndice` (acciones.ts). */
function rehacer(registro, tituloIndice) {
  let v = R.reducirTodos(vistaVacia("s1", T0), registro);
  const falta = T.tituloQueFalta(v.titulo, tituloIndice);
  if (falta) v = R.reducirTodos(v, [{ tipo: "titulo", sesion: "s1", ts: v.actualizada, titulo: falta }]);
  return v;
}

test("reproducción: el registro sin evento de título rehace la vista como «Nueva sesión»", () => {
  const v = R.reducirTodos(vistaVacia("s1", T0), [hola, msj("hola", T0 + 1)]);
  assert.equal(v.titulo, "Nueva sesión");
});

test("al volver, la vista toma el título del índice (una anterior o renombrada)", () => {
  const v = rehacer([hola, msj("hola", T0 + 1)], "Procesar la bandeja");
  assert.equal(v.titulo, "Procesar la bandeja");
  // La conversación queda igual.
  assert.equal(v.elementos.length, R.reducirTodos(vistaVacia("s1", T0), [hola, msj("hola", T0 + 1)]).elementos.length);
});

test("renombrar en la desprendida y volver: el renombre del índice le gana al título del registro", () => {
  const registro = [hola, { tipo: "titulo", sesion: "s1", ts: T0 + 1, titulo: "Título automático" }, msj("x", T0 + 2)];
  assert.equal(rehacer(registro, "Mi nombre").titulo, "Mi nombre");
});

test("sin título en el índice, queda el del registro; y nada que aplicar si coinciden", () => {
  const registro = [hola, { tipo: "titulo", sesion: "s1", ts: T0 + 1, titulo: "Automático" }];
  assert.equal(rehacer(registro, undefined).titulo, "Automático");
  assert.equal(T.tituloQueFalta("Automático", "Automático"), null);
  assert.equal(T.tituloQueFalta("Automático", "Nueva sesión"), null);
  assert.equal(T.tituloQueFalta("Automático", "   "), null);
});

test("lo que se muestra: la vista, salvo que tenga el de por defecto", () => {
  assert.equal(T.tituloElegido("Vista", "Índice"), "Vista");
  assert.equal(T.tituloElegido("Nueva sesión", "Índice"), "Índice");
  assert.equal(T.tituloElegido(undefined, "Índice"), "Índice");
  assert.equal(T.tituloElegido(undefined, undefined), "Nueva sesión");
  assert.equal(T.tituloElegido("Nueva sesión", ""), "Nueva sesión");
});
