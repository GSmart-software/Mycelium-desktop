/**
 * Pruebas de las diferencias del mod del panel (`FUN-XL-06`):
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-diferencias.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { aplicarEdicion, diferenciaDeTextos, dividirLineas } from "../hooks/diferencias.js";
import { clasePaso, crearRelativizador, planDeTodoWrite, resumenResultado } from "../hooks/pasos.js";

test("sin cambios no hay diferencia", () => {
  assert.equal(diferenciaDeTextos("a.md", "x\ny\n", "x\r\ny\r\n"), null);
});

test("un reemplazo en medio, con contexto y números de línea", () => {
  const viejo = ["1", "2", "3", "4", "5", "6", "7", "8", "9"].join("\n");
  const nuevo = viejo.replace("5", "cinco");
  const d = diferenciaDeTextos("a.md", viejo, nuevo);
  assert.equal(d.agregadas, 1);
  assert.equal(d.quitadas, 1);
  assert.deepEqual(
    d.lineas.map((l) => `${l.tipo}${l.numero} ${l.texto}`),
    [" 2 2", " 3 3", " 4 4", "-5 5", "+5 cinco", " 6 6", " 7 7", " 8 8"],
  );
});

test("un archivo nuevo: todo agregado", () => {
  const d = diferenciaDeTextos("n.md", null, "hola\nmundo\n");
  assert.equal(d.agregadas, 2);
  assert.equal(d.quitadas, 0);
  assert.deepEqual(d.lineas.map((l) => l.numero), [1, 2]);
});

test("agregar al final cuenta bien y el BOM no cuenta", () => {
  const d = diferenciaDeTextos("a.md", "\uFEFFa\nb\n", "a\nb\nc\n");
  assert.equal(d.agregadas, 1);
  assert.equal(d.quitadas, 0);
  assert.equal(d.lineas.at(-1).texto, "c");
  assert.equal(d.lineas.at(-1).numero, 3);
});

test("los totales son exactos aunque se recorten las líneas", () => {
  const viejo = Array.from({ length: 1000 }, (_, i) => `v${i}`).join("\n");
  const nuevo = Array.from({ length: 1000 }, (_, i) => `n${i}`).join("\n");
  const d = diferenciaDeTextos("g.md", viejo, nuevo);
  assert.equal(d.agregadas, 1000);
  assert.equal(d.quitadas, 1000);
  assert.ok(d.lineas.length <= 400);
});

test("aplicarEdicion: Edit, replace_all, CRLF y old_string que no está", () => {
  assert.equal(aplicarEdicion("a b a", [{ old_string: "a", new_string: "x" }]), "x b a");
  assert.equal(aplicarEdicion("a b a", [{ old_string: "a", new_string: "x", replace_all: true }]), "x b x");
  assert.equal(aplicarEdicion("uno\r\ndos\r\n", [{ old_string: "uno\ndos", new_string: "1\n2" }]), "1\n2\n");
  assert.equal(aplicarEdicion("abc", [{ old_string: "zz", new_string: "y" }]), null);
  assert.equal(aplicarEdicion(null, [{ old_string: "a", new_string: "b" }]), null);
  assert.equal(aplicarEdicion("$1", [{ old_string: "$1", new_string: "$&$&" }]), "$&$&");
});

test("dividirLineas", () => {
  assert.deepEqual(dividirLineas(""), []);
  assert.deepEqual(dividirLineas("a\r\nb"), ["a", "b"]);
});

test("rutas relativas al vault, con / y sin importar mayúsculas", () => {
  const rel = crearRelativizador("C:\\Vault\\Notas\\");
  assert.equal(rel("C:\\Vault\\Notas\\docs\\a.md"), "docs/a.md");
  assert.equal(rel("c:/vault/notas/b.md"), "b.md");
  assert.equal(rel("C:\\Otro\\c.md"), "C:\\Otro\\c.md");
  assert.equal(rel("C:\\Vault\\NotasX\\c.md"), "C:\\Vault\\NotasX\\c.md");
});

test("clases y resúmenes", () => {
  assert.equal(clasePaso("Glob"), "buscar");
  assert.equal(clasePaso("mcp__mycelium__mycelium_buscar"), "mcp");
  assert.equal(clasePaso("Inventada"), "otro");
  assert.equal(resumenResultado("Bash", { result: { interrupted: false }, text: "ok" }), "salió con 0");
  assert.equal(resumenResultado("Bash", { isError: true, result: {}, text: "Error: Exit code 2\nfalló" }), "salió con 2");
  assert.equal(resumenResultado("Read", { result: { file: { numLines: 1 } } }), "1 línea");
  assert.equal(resumenResultado("Grep", { result: { numMatches: 12 } }), "12 coincidencias");
  assert.equal(resumenResultado("Edit", { isError: true, text: "<tool_use_error>File does not exist.</tool_use_error>" }), "File does not exist.");
});

test("el plan de TodoWrite", () => {
  assert.deepEqual(planDeTodoWrite([
    { content: "a", status: "completed", activeForm: "A" },
    { content: "b", status: "in_progress", activeForm: "B" },
    { content: "c", status: "pending" },
  ]), [
    { texto: "a", estado: "hecho", forma_activa: "A" },
    { texto: "b", estado: "en_curso", forma_activa: "B" },
    { texto: "c", estado: "pendiente" },
  ]);
});

test("nombres legibles de los modelos", async () => {
  const { nombreModelo } = await import("../hooks/pasos.js");
  assert.equal(nombreModelo("claude-sonnet-5-5"), "Sonnet 5.5");
  assert.equal(nombreModelo("claude-haiku-5-5"), "Haiku 5.5");
  assert.equal(nombreModelo("claude-opus-5"), "Opus 5");
  assert.equal(nombreModelo("claude-opus-4-8[1m]"), "Opus 4.8 (1M)");
  assert.equal(nombreModelo("sonnet"), "Sonnet");
  assert.equal(nombreModelo("otro-modelo"), "otro-modelo");
});
