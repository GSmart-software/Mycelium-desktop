// Test headless de los colores por grupo del grafo (`DEF-217`):
// `components/graph/colores.ts` (coloreado, diferencia entre coloreados y el
// debounce del campo de la consulta). El módulo es puro; se transpila en el
// momento y se importa vía data: URL, como `test-nombres-grafo.mjs`.
//
// Lo que NO se prueba acá: el repintado de los discos en la capa (lienzo). Eso
// lo confirma el usuario en la app.
//
//   node --test scripts/test-colores-grafo.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const fuente = await readFile(
  fileURLToPath(new URL("../components/graph/colores.ts", import.meta.url)),
  "utf8",
);
const M = await import(
  `data:text/javascript,${encodeURIComponent(
    ts.transpileModule(fuente, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
    }).outputText,
  )}`
);

const nodos = [
  { id: "a", titulo: "Proyecto Alfa", tags: ["trabajo"] },
  { id: "b", titulo: "Diario 2026", tags: ["Personal"] },
  { id: "c", titulo: "Receta", tags: [] },
  { id: "d", titulo: "Proyecto Beta" },
];
const rutas = { a: "proyectos/alfa", b: "diario", c: "", d: "proyectos" };
const rutaDe = (id) => rutas[id] ?? "";
const g = (id, type, value, color, enabled) => ({ id, type, value, color, enabled });

test("sin grupos activos (vacíos o apagados) no hay coloreado", () => {
  assert.equal(M.colorearNodos(nodos, [], rutaDe), undefined);
  assert.equal(M.colorearNodos(nodos, [g("1", "name", "  ", "#f00")], rutaDe), undefined);
  assert.equal(M.colorearNodos(nodos, [g("1", "name", "proy", "#f00", false)], rutaDe), undefined);
});

test("nombre, etiqueta y ruta, y gana el primer grupo que coincide", () => {
  const m = M.colorearNodos(
    nodos,
    [
      g("1", "tag", "personal", "#111"),
      g("2", "path", "Proyectos / Alfa", "#222"),
      g("3", "name", " PROYECTO ", "#333"),
    ],
    rutaDe,
  );
  assert.deepEqual([...m].sort(), [["a", "#222"], ["b", "#111"], ["d", "#333"]]);
});

test("la ruta se pide una sola vez por nodo y solo si hay un grupo de ruta", () => {
  const pedidas = [];
  const espia = (id) => (pedidas.push(id), rutaDe(id));
  M.colorearNodos(nodos, [g("1", "name", "x", "#1")], espia);
  assert.equal(pedidas.length, 0);
  M.colorearNodos(nodos, [g("1", "path", "zzz", "#1"), g("2", "path", "yyy", "#2")], espia);
  assert.deepEqual(pedidas, ["a", "b", "c", "d"]);
});

test("cambiosDeColor: solo los nodos cuyo color cambió", () => {
  const antes = new Map([["a", "#1"], ["b", "#2"], ["c", "#3"]]);
  const ahora = new Map([["a", "#1"], ["b", "#9"], ["d", "#4"]]);
  assert.deepEqual(M.cambiosDeColor(antes, ahora).sort(), ["b", "c", "d"]);
  assert.deepEqual(M.cambiosDeColor(antes, antes), []);
  assert.deepEqual(M.cambiosDeColor(undefined, undefined), []);
  assert.deepEqual(M.cambiosDeColor(undefined, ahora).sort(), ["a", "b", "d"]);
  assert.deepEqual(M.cambiosDeColor(antes, undefined).sort(), ["a", "b", "c"]);
});

test("mismosColores: igual contenido aunque sean mapas distintos", () => {
  assert.ok(M.mismosColores(new Map([["a", "#1"]]), new Map([["a", "#1"]])));
  assert.ok(M.mismosColores(undefined, new Map()));
  assert.ok(!M.mismosColores(new Map([["a", "#1"]]), new Map([["a", "#2"]])));
  assert.ok(!M.mismosColores(new Map([["a", "#1"]]), new Map([["b", "#1"]])));
});

test("escribir letra a letra: el resultado intermedio repetido no cambia nada", () => {
  // «proy» y «proye» colorean los mismos nodos: el segundo no debe repintar.
  const m1 = M.colorearNodos(nodos, [g("1", "name", "proy", "#f00")], rutaDe);
  const m2 = M.colorearNodos(nodos, [g("1", "name", "proye", "#f00")], rutaDe);
  assert.ok(M.mismosColores(m1, m2));
  const m3 = M.colorearNodos(nodos, [g("1", "name", "proyecto a", "#f00")], rutaDe);
  assert.deepEqual(M.cambiosDeColor(m2, m3), ["d"]);
});

/** Reloj falso: `avanzar(ms)` dispara lo que venza. */
function relojFalso() {
  let ahora = 0;
  let sig = 1;
  const tareas = new Map();
  return {
    poner: (cb, ms) => {
      const id = sig++;
      tareas.set(id, { cb, en: ahora + ms });
      return id;
    },
    quitar: (id) => tareas.delete(id),
    avanzar(ms) {
      ahora += ms;
      for (const [id, t] of [...tareas]) {
        if (t.en <= ahora) {
          tareas.delete(id);
          t.cb();
        }
      }
    },
    vivas: () => tareas.size,
  };
}

test("el diferido aplica una vez, con el último valor, tras la última tecla", () => {
  const r = relojFalso();
  const aplicados = [];
  const d = M.crearDiferido((v) => aplicados.push(v), M.ESPERA_CONSULTA_MS, r);
  for (const v of ["p", "pr", "pro", "proy"]) {
    d.programar(v);
    r.avanzar(100); // teclas cada 100 ms: nunca vence
  }
  assert.deepEqual(aplicados, []);
  assert.ok(d.pendiente());
  r.avanzar(M.ESPERA_CONSULTA_MS);
  assert.deepEqual(aplicados, ["proy"]);
  assert.ok(!d.pendiente());
  assert.equal(r.vivas(), 0);
});

test("Enter o salir del campo (ya) aplican de inmediato y no dos veces", () => {
  const r = relojFalso();
  const aplicados = [];
  const d = M.crearDiferido((v) => aplicados.push(v), 280, r);
  d.programar("tra");
  d.ya();
  assert.deepEqual(aplicados, ["tra"]);
  r.avanzar(1000);
  assert.deepEqual(aplicados, ["tra"]);
  d.ya(); // nada pendiente: no hace nada
  assert.deepEqual(aplicados, ["tra"]);
});

test("cancelar descarta lo pendiente", () => {
  const r = relojFalso();
  const aplicados = [];
  const d = M.crearDiferido((v) => aplicados.push(v), 280, r);
  d.programar("x");
  d.cancelar();
  r.avanzar(1000);
  assert.deepEqual(aplicados, []);
  assert.equal(r.vivas(), 0);
});

test("la espera está entre 250 y 300 ms", () => {
  assert.ok(M.ESPERA_CONSULTA_MS >= 250 && M.ESPERA_CONSULTA_MS <= 300);
});

test("normPath iguala el separador visual de folderPath", () => {
  assert.equal(M.normPath(" Proyectos / Sub / "), "proyectos/sub");
});
