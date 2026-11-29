/**
 * Pruebas de pulsar los botones de otros mods (`FUN-XL-06`, `mods.js`), con un
 * `$` falso (reloj e `invalidate`) y los árboles como los dibuja `progreso`:
 *   node --test frontend/src-tauri/recursos/mod-claude/prueba/test-mods-pulsar.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  crearMods,
  direccion,
  modsArmar,
  modsAtajos,
  modsBanda,
  modsPanel,
  modsPress,
  modsPuedePulsar,
  modsPulsar,
  modsPulsarCancelar,
  modsSuscribir,
} from "../hooks/mods.js";

/** Un `$` con un reloj manual y la cuenta de redibujos pedidos. */
function falso() {
  const relojes = [];
  const $ = {
    redibujos: 0,
    clock: { after: (ms, f) => relojes.push({ ms, f }) },
    ui: { invalidate: () => void $.redibujos++ },
    correrRelojes: () => relojes.splice(0).forEach((r) => r.f()),
  };
  return $;
}

function preparar(atajos = '{"app:diffFileListDown":"ctrl+down","app:diffFileListUp":"ctrl+up"}') {
  const eventos = [];
  const m = crearMods((e) => eventos.push(e));
  modsAtajos(m, atajos);
  return { m, eventos, $: falso() };
}

const boton = (key, mod, extra = {}) => ({ type: "Button", props: { key, label: key, ...extra }, press: { plugin: mod, handle: 7 } });
const filaProgreso = () => ({ type: "Box", children: [boton("progreso-abrir", "progreso"), { type: "Text", children: ["43%"] }] });

test("los atajos de Mycelium deciden la capacidad", () => {
  assert.equal(modsPuedePulsar(preparar().m), true);
  assert.equal(modsPuedePulsar(preparar("{}").m), false);
  assert.equal(modsPuedePulsar(preparar("roto").m), false);
  assert.equal(modsPuedePulsar(preparar('{"app:otra":"ctrl+k"}').m), false);
  assert.equal(modsPuedePulsar(preparar("").m), false);
});

test("la dirección de un botón: key, label o su único texto", () => {
  assert.equal(direccion({ props: { key: "k", label: "l" } }), "k");
  assert.equal(direccion({ props: { label: "l" } }), "l");
  assert.equal(direccion({ children: ["Sí"] }), "Sí");
  assert.equal(direccion({ children: ["a", "b"] }), undefined);
});

test("una pulsación entera en la franja: armar, listo, acuse y desarme", async () => {
  const { m, eventos, $ } = preparar();
  const e = { plugin: "progreso", surface: "terminal" };
  // Sin pulsación, el árbol sale intacto (el mismo objeto).
  const r = filaProgreso();
  assert.equal(modsArmar(m, "banda", e, r), r);

  assert.deepEqual(modsPulsar($, m, { id: "o1", mod: "progreso", sitio: "banda", boton: "progreso-abrir" }), { ok: true });
  assert.equal($.redibujos, 1);
  // Otra fila u otro sitio no se arman.
  assert.equal(modsArmar(m, "banda", { plugin: "otro" }, r), r);
  assert.equal(modsArmar(m, "panel", e, r), r);

  const armado = modsArmar(m, "banda", e, r);
  assert.notEqual(armado, r);
  assert.equal(armado.children[0].props.action, "app:diffFileListDown");
  assert.equal(r.children[0].props.action, undefined, "el original no se toca");
  assert.deepEqual(eventos.at(-1), { tipo: "mods_pulsar_listo", pulsar: "o1", accion: "app:diffFileListDown", acorde: "ctrl+down" });
  // Un segundo dibujo mientras tanto sigue armado, sin otro `listo`.
  modsArmar(m, "banda", e, filaProgreso());
  assert.equal(eventos.filter((x) => x.tipo === "mods_pulsar_listo").length, 1);

  // El motor levanta el `ui.press`: corre y es el acuse.
  let corrio = false;
  const res = await modsPress($, m, { plugin: "progreso", element: "progreso-abrir", surface: "terminal" }, async () => {
    corrio = true;
    return { element: "progreso-abrir" };
  });
  assert.equal(corrio, true);
  assert.deepEqual(res, { element: "progreso-abrir" });
  assert.deepEqual(eventos.at(-1), { tipo: "mods_pulsar_fin", pulsar: "o1", ok: true });
  assert.equal($.redibujos, 2, "desarma con otro dibujo");
  assert.equal(m.pulsar, null);
  // Desarmado: lo de `next` intacto, y el reloj de 3 s ya no hace nada.
  assert.equal(modsArmar(m, "banda", e, r), r);
  $.correrRelojes();
  assert.equal(eventos.filter((x) => x.tipo === "mods_pulsar_fin").length, 1);
});

test("sin pulsación armada, ui.press pasa intacto", async () => {
  const { m, $ } = preparar();
  const e = { plugin: "progreso", element: "x", surface: "terminal" };
  assert.equal(await modsPress($, m, e, async (x) => x), e);
});

test("una a la vez, y los errores de la orden", () => {
  const { m, $ } = preparar();
  assert.equal(modsPulsar($, m, { id: "a", mod: "progreso", sitio: "nada", boton: "b" }).ok, false);
  assert.equal(modsPulsar($, m, { id: "a", mod: "mycelium-panel", sitio: "banda", boton: "b" }).ok, false);
  assert.deepEqual(modsPulsar($, m, { id: "a", mod: "progreso", sitio: "banda", boton: "b" }), { ok: true });
  assert.deepEqual(modsPulsar($, m, { id: "b", mod: "progreso", sitio: "banda", boton: "b" }), { ok: false, error: "ocupado" });
  const sin = preparar("{}");
  assert.deepEqual(modsPulsar(sin.$, sin.m, { id: "a", mod: "progreso", sitio: "banda", boton: "b" }), { ok: false, error: "sin_atajo" });
});

test("plazo: no_esta si nunca se dibujó, sin_acuse si se armó y el atajo no llegó", () => {
  let { m, eventos, $ } = preparar();
  modsPulsar($, m, { id: "o1", mod: "progreso", sitio: "banda", boton: "no-existe" });
  modsArmar(m, "banda", { plugin: "progreso" }, filaProgreso());
  $.correrRelojes();
  assert.deepEqual(eventos.at(-1), { tipo: "mods_pulsar_fin", pulsar: "o1", ok: false, error: "no_esta" });

  ({ m, eventos, $ } = preparar());
  modsPulsar($, m, { id: "o2", mod: "progreso", sitio: "banda", boton: "progreso-abrir" });
  modsArmar(m, "banda", { plugin: "progreso" }, filaProgreso());
  $.correrRelojes();
  assert.deepEqual(eventos.at(-1), { tipo: "mods_pulsar_fin", pulsar: "o2", ok: false, error: "sin_acuse" });
  assert.equal(m.pulsar, null);
});

test("Mycelium cancela cuando no puede escribir el atajo", () => {
  const { m, eventos, $ } = preparar();
  modsPulsar($, m, { id: "o1", mod: "progreso", sitio: "banda", boton: "progreso-abrir" });
  assert.deepEqual(modsPulsarCancelar($, m, { pulsar: "otra", error: "sin_atajo" }), { ok: true });
  assert.notEqual(m.pulsar, null, "una cancelación de otra pulsación no la toca");
  modsPulsarCancelar($, m, { pulsar: "o1", error: "sin_atajo" });
  assert.deepEqual(eventos.at(-1), { tipo: "mods_pulsar_fin", pulsar: "o1", ok: false, error: "sin_atajo" });
});

test("desvío: el atajo cae en otro botón armado antes", async () => {
  const { m, eventos, $ } = preparar();
  modsPulsar($, m, { id: "o1", mod: "progreso", sitio: "banda", boton: "progreso-abrir" });
  modsArmar(m, "banda", { plugin: "progreso" }, filaProgreso());
  let corrio = false;
  const r = await modsPress($, m, { plugin: "otro", element: "z", surface: "terminal" }, async () => {
    corrio = true;
  });
  assert.equal(corrio, false);
  assert.deepEqual(r, { element: "z" });
  assert.deepEqual(eventos.at(-1), { tipo: "mods_pulsar_desvio", pulsar: "o1", mod: "otro", elemento: "z" });
  assert.notEqual(m.pulsar, null, "la pulsación sigue en pie");
});

test("un handle viejo: fallo, y no sale a la terminal", async () => {
  const { m, eventos, $ } = preparar();
  modsPulsar($, m, { id: "o1", mod: "progreso", sitio: "banda", boton: "progreso-abrir" });
  modsArmar(m, "banda", { plugin: "progreso" }, filaProgreso());
  const r = await modsPress($, m, { plugin: "progreso", element: "progreso-abrir", surface: "terminal" }, async () => {
    throw new Error("no handler is held under handle 7");
  });
  assert.deepEqual(r, { element: "progreso-abrir" });
  assert.equal(eventos.at(-1).error, "fallo: no handler is held under handle 7");
});

test("la acción propia del botón se respeta; una ocupada por otro botón se evita", () => {
  // El botón ya trae app:diffFileListUp: se usa esa.
  let { m, eventos, $ } = preparar();
  modsPulsar($, m, { id: "o1", mod: "progreso", sitio: "banda", boton: "b" });
  let a = modsArmar(m, "banda", { plugin: "progreso" }, boton("b", "progreso", { action: "app:diffFileListUp" }));
  assert.equal(a.props.action, "app:diffFileListUp");
  assert.equal(eventos.at(-1).accion, "app:diffFileListUp");

  // Una acción propia que no se puede prestar se pisa mientras dura.
  ({ m, eventos, $ } = preparar());
  modsPulsar($, m, { id: "o1", mod: "progreso", sitio: "banda", boton: "b" });
  a = modsArmar(m, "banda", { plugin: "progreso" }, boton("b", "progreso", { action: "app:cycleDiffBase" }));
  assert.equal(a.props.action, "app:diffFileListDown");

  // Otro mod ya usa app:diffFileListDown en la franja: se presta la otra.
  ({ m, eventos, $ } = preparar());
  modsBanda($, m, { props: { rows: [{ plugin: "otro", tree: boton("x", "otro", { action: "app:diffFileListDown" }) }] } });
  modsPulsar($, m, { id: "o1", mod: "progreso", sitio: "banda", boton: "progreso-abrir" });
  a = modsArmar(m, "banda", { plugin: "progreso" }, filaProgreso());
  assert.equal(a.children[0].props.action, "app:diffFileListUp");
});

test("en un panel: solo el que está a la vista", () => {
  const { m, eventos, $ } = preparar();
  const arbol = { type: "Box", children: [boton("progreso-t-cerrar", "progreso")] };
  modsPanel($, m, { requestId: "progreso", plugin: "progreso", props: {} }, arbol);
  assert.deepEqual(modsPulsar($, m, { id: "x", mod: "progreso", sitio: "panel", panel: "otro", boton: "progreso-t-cerrar" }), {
    ok: false,
    error: "no_a_la_vista",
  });
  modsPulsar($, m, { id: "o1", mod: "progreso", sitio: "panel", panel: "progreso", boton: "progreso-t-cerrar" });
  const a = modsArmar(m, "panel", { requestId: "progreso", plugin: "progreso" }, arbol);
  assert.equal(a.children[0].props.action, "app:diffFileListDown");
  assert.equal(eventos.at(-1).tipo, "mods_pulsar_listo");
});

test("el atajo prestado no viaja en ui_mod", () => {
  const { m, eventos, $ } = preparar();
  modsSuscribir($, m, true);
  modsPulsar($, m, { id: "o1", mod: "progreso", sitio: "banda", boton: "progreso-abrir" });
  const armado = modsArmar(m, "banda", { plugin: "progreso" }, filaProgreso());
  // La franja asentada trae la fila ya armada.
  modsBanda($, m, { props: { rows: [{ plugin: "progreso", tree: armado }] } });
  $.correrRelojes();
  const ui = eventos.find((e) => e.tipo === "ui_mod");
  assert.ok(ui, "salió la franja");
  assert.equal(JSON.stringify(ui).includes("app:diffFileList"), false);
  assert.equal(JSON.stringify(ui).includes("handle"), false);
});
