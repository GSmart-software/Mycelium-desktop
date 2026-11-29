/**
 * Pruebas del modo `!` del mod del panel (`FUN-XL-06`, orden `bash`): qué
 * comando se acepta y cómo se leen la entrada y la salida que el motor anota
 * en la transcripción (formatos vistos con Claude Code 2.1.332):
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-bash.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { TOPE_COMANDO, bashInvalido, esTextoBash, leerBash, salidaBash, textoDeMensaje } from "../hooks/bash.js";

test("se aceptan comandos de una línea, con comillas, ; y no ASCII", () => {
  for (const c of ["git status", `echo "dos; tres" 'c'`, "ls | wc -l && echo ñandú"]) assert.equal(bashInvalido(c), null, c);
});

test("no se acepta lo que sería una tecla o una línea de más", () => {
  for (const c of ["", "  ", "ls\nrm x", "ls\r", "echo \u001b[2J", "a\tb", "a\u007f", "a\u009b", "a\u2028b", 3, undefined])
    assert.notEqual(bashInvalido(c), null, JSON.stringify(c));
  assert.match(bashInvalido("ls\nrm"), /una sola línea/);
  assert.notEqual(bashInvalido("x".repeat(TOPE_COMANDO + 1)), null);
});

test("la entrada y la salida del modo ! en la transcripción", () => {
  const entrada = { type: "user", role: "user", content: [{ type: "text", text: "<bash-input>echo hola</bash-input>" }] };
  assert.equal(textoDeMensaje(entrada), "<bash-input>echo hola</bash-input>");
  assert.deepEqual(leerBash(textoDeMensaje(entrada)), { entrada: "echo hola" });
  const salida = "<bash-stdout>hola</bash-stdout><bash-stderr>\nShell cwd was reset to C:\\x</bash-stderr>";
  assert.deepEqual(leerBash(salida), { salida: "hola", errores: "Shell cwd was reset to C:\\x" });
  assert.equal(salidaBash(leerBash(salida)), "hola\nShell cwd was reset to C:\\x");
  assert.equal(salidaBash(leerBash("<bash-stdout>git version 2.42\n</bash-stdout><bash-stderr></bash-stderr>")), "git version 2.42");
  assert.equal(leerBash("hola"), null);
  assert.equal(leerBash("<command-name>/context</command-name>"), null);
});

test("el turno que sigue a un ! no lleva globo del usuario", () => {
  assert.equal(esTextoBash("<bash-stdout>hola</bash-stdout>"), true);
  assert.equal(esTextoBash("  <bash-stderr>x</bash-stderr>"), true);
  assert.equal(esTextoBash("hola <bash-stdout>"), false);
  assert.equal(esTextoBash(null), false);
});
