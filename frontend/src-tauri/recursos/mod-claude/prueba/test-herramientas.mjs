// La tabla de herramientas (`hooks/herramientas.js`), la que comparten el mod y
// Rust: que lo que sigue a `export default` sea JSON estricto (Rust lo lee con
// `serde`) y que cada caso de `casos-herramientas.json` dé la clase y el objeto
// esperados. Los mismos casos los corre `proyectos.rs`.
//
//   node --test prueba/
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import TABLA from "../hooks/herramientas.js";
import { clasePaso, crearRelativizador, objetoPaso, salidaRecortada, TOPE_SALIDA } from "../hooks/pasos.js";

const leer = (ruta) => readFileSync(new URL(ruta, import.meta.url), "utf8");

test("lo que sigue a `export default` es JSON estricto, igual al módulo", () => {
  const texto = leer("../hooks/herramientas.js");
  const json = texto.slice(texto.lastIndexOf("export default") + "export default".length).trim().replace(/;$/, "");
  assert.deepEqual(JSON.parse(json), TABLA);
});

test("cada herramienta tiene una clase del protocolo y sus claves de objeto", () => {
  const clases = new Set(["leer", "buscar", "editar", "escribir", "ejecutar", "web", "plan", "agente", "mcp", "otro"]);
  for (const [nombre, h] of Object.entries(TABLA.herramientas)) {
    assert.ok(clases.has(h.clase), nombre);
    if (h.objeto !== undefined) assert.ok(Array.isArray(h.objeto) && h.objeto.length > 0, nombre);
  }
  assert.equal(TOPE_SALIDA, 8 * 1024);
});

test("los casos compartidos con Rust: misma clase y mismo objeto", () => {
  const { vault, casos } = JSON.parse(leer("./casos-herramientas.json"));
  const relativa = crearRelativizador(vault);
  for (const c of casos) {
    assert.equal(clasePaso(c.herramienta), c.clase, c.herramienta);
    assert.equal(objetoPaso(c.herramienta, c.entrada, relativa) ?? null, c.objeto, c.herramienta);
  }
});

test("la salida se recorta en el tope, con cuántos caracteres faltan", () => {
  const largo = "x".repeat(TOPE_SALIDA + 5);
  assert.equal(salidaRecortada({ text: largo }), `${"x".repeat(TOPE_SALIDA)}\n… [5 caracteres más]`);
  assert.equal(salidaRecortada({ text: "corto" }), "corto");
});
