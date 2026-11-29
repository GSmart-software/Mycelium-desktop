// Test headless de la atenuación de las aristas del grafo al alejar (`DEF-220`):
// `components/graph/atenuacion.ts` (zoom y densidad → opacidad y grosor). El
// módulo es puro; se transpila en el momento y se importa vía data: URL, como
// `test-nombres-grafo.mjs`.
//
// Lo que NO se prueba acá: cómo se ve en el lienzo. Eso lo confirma el usuario
// en la app.
//
//   node --test scripts/test-atenuacion-grafo.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const fuente = await readFile(
  fileURLToPath(new URL("../components/graph/atenuacion.ts", import.meta.url)),
  "utf8",
);
const M = await import(
  `data:text/javascript,${encodeURIComponent(
    ts.transpileModule(fuente, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
    }).outputText,
  )}`
);

const DENSO = 5000;
const RALO = 50;

test("de cerca no cambia nada, sea cual sea la densidad", () => {
  for (const z of [M.ZOOM_CERCA, 1, 2, 4]) {
    assert.equal(M.factorAristas(z, DENSO), 1);
    assert.equal(M.factorAristas(z, RALO), 1);
  }
});

test("al alejar baja de forma monótona y sin saltos", () => {
  let previo = 1;
  for (let z = 1; z >= 0.05; z *= 0.97) {
    const f = M.factorAristas(z, DENSO);
    assert.ok(f <= previo + 1e-12, `no monótono en ${z}`);
    assert.ok(previo - f < 0.06, `salto en ${z}: ${previo} → ${f}`);
    previo = f;
  }
});

test("muy lejos y denso llega al piso, nunca por debajo (no desaparecen)", () => {
  assert.ok(Math.abs(M.factorAristas(M.ZOOM_LEJOS, DENSO) - M.PISO_OPACIDAD) < 1e-9);
  assert.ok(Math.abs(M.factorAristas(0.05, DENSO) - M.PISO_OPACIDAD) < 1e-9);
  assert.ok(M.PISO_OPACIDAD >= 0.2);
});

test("un grafo ralo se atenúa menos que uno denso al mismo zoom", () => {
  const ralo = M.factorAristas(0.2, RALO);
  const denso = M.factorAristas(0.2, DENSO);
  assert.ok(ralo > denso);
  // Ralo y lejos: la mitad de la atenuación.
  assert.ok(Math.abs(M.factorAristas(0.05, RALO) - (1 - 0.5 * (1 - M.PISO_OPACIDAD))) < 1e-9);
});

test("la densidad entre los umbrales interpola", () => {
  const z = 0.1;
  const a = M.factorAristas(z, M.DENSIDAD_BAJA);
  const b = M.factorAristas(z, (M.DENSIDAD_BAJA + M.DENSIDAD_ALTA) / 2);
  const c = M.factorAristas(z, M.DENSIDAD_ALTA);
  assert.ok(a > b && b > c);
});

test("apagado, o con datos raros, es 1 o un valor válido", () => {
  assert.equal(M.factorAristas(0.1, DENSO, false), 1);
  assert.equal(M.factorAristas(0, DENSO), 1);
  assert.equal(M.factorAristas(Number.NaN, DENSO), 1);
  const f = M.factorAristas(0.1, Number.POSITIVE_INFINITY);
  assert.ok(f >= M.PISO_OPACIDAD && f <= 1);
});

test("grosor: el de siempre con factor 1 y el mínimo en el piso", () => {
  assert.equal(M.grosorAristas(1), M.GROSOR_CERCA_PX);
  assert.ok(Math.abs(M.grosorAristas(M.PISO_OPACIDAD) - M.GROSOR_LEJOS_PX) < 1e-9);
  assert.ok(M.GROSOR_LEJOS_PX >= 0.5);
});

test("densidad: aristas por megapíxel CSS", () => {
  assert.equal(M.densidadAristas(1440, 1600, 900), 1000);
  assert.equal(M.densidadAristas(10, 0, 900), 0);
});

test("el mini-grafo de una nota (pocas aristas en un panel chico) no queda invisible", () => {
  // Panel de 320 × 300 con 40 aristas, alejado del todo.
  const d = M.densidadAristas(40, 320, 300);
  const f = M.factorAristas(0.05, d);
  assert.ok(f >= M.PISO_OPACIDAD);
  // Con zoom 1 (el inicial del mini-grafo), como siempre.
  assert.equal(M.factorAristas(1, d), 1);
});
