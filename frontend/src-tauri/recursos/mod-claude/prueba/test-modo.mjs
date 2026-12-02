/**
 * Pruebas del modo de permisos desde la pestaña (`FUN-S-52`, `hooks/modo.js`):
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-modo.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { errorDeRecorrido, modoInvalido, nombreModo, recorrerModos } from "../hooks/modo.js";

/**
 * El ciclo de Shift+Tab de Claude Code 2.1.334: normal → aceptar ediciones →
 * plan → (omitir permisos) → (auto) → normal.
 */
function ciclo({ auto = false, omitir = false } = {}) {
  return (modo) => {
    switch (modo) {
      case "default":
        return "acceptEdits";
      case "acceptEdits":
        return "plan";
      case "plan":
        return omitir ? "bypassPermissions" : auto ? "auto" : "default";
      case "bypassPermissions":
        return auto ? "auto" : "default";
      default:
        return "default";
    }
  };
}

/** Una terminal falsa: cada pulsación pasa al siguiente y la cuenta. */
function terminal(inicial, siguiente) {
  const t = { modo: inicial, pulsaciones: [] };
  t.pulsar = async (actual) => {
    assert.equal(actual, t.modo, "el adaptador sabe en qué modo está");
    t.modo = siguiente(t.modo);
    t.pulsaciones.push(t.modo);
    return t.modo;
  };
  return t;
}

test("la orden: de normal a plan son dos pulsaciones, y se para ahí", async () => {
  const t = terminal("default", ciclo());
  const r = await recorrerModos({ objetivo: "plan", inicial: t.modo, pulsar: t.pulsar });
  assert.deepEqual(r, { ok: true, modo: "plan", pulsaciones: 2 });
  assert.deepEqual(t.pulsaciones, ["acceptEdits", "plan"]);
});

test("el modo de ahora no pulsa nada", async () => {
  const t = terminal("acceptEdits", ciclo());
  const r = await recorrerModos({ objetivo: "acceptEdits", inicial: t.modo, pulsar: t.pulsar });
  assert.equal(r.ok, true);
  assert.equal(t.pulsaciones.length, 0);
});

test("de plan a normal da la vuelta (y a auto, si la cuenta lo tiene)", async () => {
  let t = terminal("plan", ciclo());
  assert.equal((await recorrerModos({ objetivo: "default", inicial: t.modo, pulsar: t.pulsar })).pulsaciones, 1);
  t = terminal("default", ciclo({ auto: true }));
  const r = await recorrerModos({ objetivo: "auto", inicial: t.modo, pulsar: t.pulsar });
  assert.deepEqual(r, { ok: true, modo: "auto", pulsaciones: 3 });
  // Pasa por omitir permisos si la sesión lo tiene: es un modo de paso, como en la terminal.
  t = terminal("default", ciclo({ auto: true, omitir: true }));
  assert.equal((await recorrerModos({ objetivo: "auto", inicial: t.modo, pulsar: t.pulsar })).pulsaciones, 4);
});

test("auto sin auto en la cuenta: da la vuelta entera, queda donde estaba y lo dice", async () => {
  const t = terminal("acceptEdits", ciclo());
  const r = await recorrerModos({ objetivo: "auto", inicial: t.modo, pulsar: t.pulsar });
  assert.equal(r.ok, false);
  assert.equal(r.motivo, "no_disponible");
  assert.equal(t.modo, "acceptEdits", "vuelve al de partida");
  assert.match(errorDeRecorrido(r, "auto"), /Auto no está disponible/);
});

test("si la terminal no cambia (un diálogo), se para en la primera pulsación", async () => {
  let n = 0;
  const r = await recorrerModos({ objetivo: "plan", inicial: "default", pulsar: async () => (n++, null) });
  assert.equal(n, 1);
  assert.equal(r.motivo, "sin_cambio");
  assert.match(errorDeRecorrido(r, "plan"), /diálogo abierto/);
});

test("nunca pulsa más que el tope", async () => {
  let n = 0;
  const modos = ["acceptEdits", "plan", "x", "y", "z", "w", "v"];
  const r = await recorrerModos({ objetivo: "auto", inicial: "default", pulsar: async () => modos[n++] });
  assert.equal(n, 5);
  assert.equal(r.motivo, "tope");
});

test("sin modo informado no se pulsa", async () => {
  const r = await recorrerModos({ objetivo: "plan", inicial: undefined, pulsar: async () => assert.fail("no debía pulsar") });
  assert.equal(r.motivo, "sin_modo");
});

test("lo que se puede pedir: omitir permisos no, con el motivo", () => {
  for (const m of ["default", "acceptEdits", "plan", "auto"]) assert.equal(modoInvalido(m), null, m);
  assert.match(modoInvalido("bypassPermissions"), /dangerously-skip-permissions/);
  assert.match(modoInvalido("dontAsk"), /desconocido/);
  assert.equal(modoInvalido(""), "Falta el modo.");
  assert.equal(nombreModo("acceptEdits"), "Aceptar ediciones");
});
