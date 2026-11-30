/**
 * Pruebas de cómo el mod del panel reconoce un comando escrito en el compositor
 * (`FUN-XL-06`):
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-comandos.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { comandoEscrito, esAvisoDeTarea, salidaComando } from "../hooks/pasos.js";

test("un comando solo, con argumentos, con espacios alrededor", () => {
  assert.deepEqual(comandoEscrito("/context"), { nombre: "context" });
  assert.deepEqual(comandoEscrito("  /progreso tablero  "), { nombre: "progreso", argumentos: "tablero" });
  assert.deepEqual(comandoEscrito("/vault-recordar una cosa\ny otra"), { nombre: "vault-recordar", argumentos: "una cosa\ny otra" });
  assert.deepEqual(comandoEscrito("/mycelium:vault-buscar algo"), { nombre: "mycelium:vault-buscar", argumentos: "algo" });
});

test("una ruta o un texto común no es un comando", () => {
  assert.equal(comandoEscrito("/tmp/x.md qué es"), null);
  assert.equal(comandoEscrito("hola /context"), null);
  assert.equal(comandoEscrito("/"), null);
  assert.equal(comandoEscrito("/ algo"), null);
  assert.equal(comandoEscrito(""), null);
  assert.equal(comandoEscrito(undefined), null);
});

test("la salida de un comando: sin colores, sin espacios al final, recortada", () => {
  assert.equal(salidaComando("\x1b[1mhola\x1b[0m\n\n"), "hola");
  assert.equal(salidaComando("   "), undefined);
  assert.equal(salidaComando(undefined), undefined);
  const largo = salidaComando("x".repeat(9000));
  assert.match(largo, /caracteres más\]$/);
});

test("el aviso del motor de que terminó algo en segundo plano no es un mensaje de la persona (DEF-223)", () => {
  assert.equal(esAvisoDeTarea("<task-notification>\n<task-id>a1</task-id>\n</task-notification>"), true);
  assert.equal(esAvisoDeTarea("\n  <task-notification><status>completed</status></task-notification>"), true);
  assert.equal(esAvisoDeTarea("Mira el <task-notification> de antes"), false);
  assert.equal(esAvisoDeTarea("/context"), false);
  assert.equal(esAvisoDeTarea(undefined), false);
});
