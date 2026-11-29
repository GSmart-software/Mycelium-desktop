// Test headless del tablero del panel de Claude (`FUN-XL-06`, spec § 5): la
// lógica pura de `lib/ia/sesion/tableroLogica.ts` —las reglas de fijar y
// desfijar del usuario y de la IA, `leer` con lo nuevo del usuario marcado,
// proponer, los pendientes y seguir una nota renombrada—. Se transpila en el
// momento, como los demás.
//
//   node --test scripts/test-tablero.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const aUrl = (codigo) => `data:text/javascript,${encodeURIComponent(codigo)}`;

async function fuente(ruta) {
  const texto = await readFile(fileURLToPath(new URL(ruta, import.meta.url)), "utf8");
  const { outputText } = ts.transpileModule(texto, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
  });
  return aUrl(outputText);
}

const L = await import(await fuente("../lib/ia/sesion/tableroLogica.ts"));

let n = 0;
const ctx = () => ({ ahora: 1_700_000_000_000 + n, id: () => `i${++n}` });
const existe = (ruta) => (ruta === "docs/borrada.md" ? "en_papelera" : ruta.startsWith("docs/") ? "ok" : "no_existe");
const vacio = () => L.tableroVacio("s1");
const ia = (t, accion, pend = []) => L.aplicarIa(t, pend, accion, ctx(), existe, "Procesar la bandeja");

const codigo = (f, esperado) =>
  assert.throws(f, (e) => {
    assert.ok(e instanceof L.ErrorTablero, `no es ErrorTablero: ${e}`);
    assert.equal(e.codigo, esperado, e.message);
    return true;
  });

test("la IA fija para mirar, con motivo, y solo lo que existe", () => {
  const r = ia(vacio(), { accion: "fijar", ruta: "docs/Aprendizajes.md", motivo: "se parece a DEF-189" });
  const f = r.tablero.fijados[0];
  assert.equal(f.tipo, "fijado_nota");
  assert.equal(f.autor, "ia");
  assert.equal(f.motivo, "se parece a DEF-189");
  assert.equal(f.visto, false);
  codigo(() => ia(vacio(), { accion: "fijar", ruta: "docs/x.md", motivo: "" }), "INVALIDO");
  codigo(() => ia(vacio(), { accion: "fijar", ruta: "otra/x.md", motivo: "m" }), "NO_ENCONTRADO");
  codigo(() => ia(vacio(), { accion: "fijar", ruta: "docs/borrada.md", motivo: "m" }), "NO_ENCONTRADO");
});

test("la IA no desfija lo del usuario (FIJADO_POR_USUARIO) y sí lo suyo", () => {
  let t = L.fijarNota(vacio(), "docs/Mia.md", "usuario", ctx()).tablero;
  codigo(() => ia(t, { accion: "desfijar", ruta: "docs/Mia.md" }), "FIJADO_POR_USUARIO");
  t = ia(t, { accion: "fijar", ruta: "docs/Suya.md", motivo: "mirar" }).tablero;
  const r = ia(t, { accion: "desfijar", ruta: "docs/Suya.md" });
  assert.equal(L.fijadoDe(r.tablero, "docs/Suya.md"), undefined);
  // Queda en el historial (descartado), no se borra.
  assert.equal(r.tablero.fijados.length, 2);
  codigo(() => ia(r.tablero, { accion: "desfijar", ruta: "docs/Nunca.md" }), "NO_ENCONTRADO");
});

test("el usuario desfija todo, también lo de la IA", () => {
  const t = ia(vacio(), { accion: "fijar", ruta: "docs/Suya.md", motivo: "mirar" }).tablero;
  const d = L.desfijarNota(t, "docs/Suya.md", "usuario", 1);
  assert.equal(L.fijadoDe(d, "docs/Suya.md"), undefined);
});

test("si la IA fijó algo y el usuario lo fija, pasa a ser del usuario", () => {
  const t = ia(vacio(), { accion: "fijar", ruta: "docs\\Suya.md", motivo: "mirar" }).tablero;
  const r = L.fijarNota(t, "docs/Suya.md", "usuario", ctx());
  assert.equal(r.efecto, "ahora_del_usuario");
  assert.equal(L.fijadoDe(r.tablero, "docs/Suya.md").autor, "usuario");
  // Y la IA ya no lo puede quitar; si lo vuelve a fijar, no cambia nada.
  codigo(() => ia(r.tablero, { accion: "desfijar", ruta: "docs/Suya.md" }), "FIJADO_POR_USUARIO");
  const otra = ia(r.tablero, { accion: "fijar", ruta: "docs/Suya.md", motivo: "otra vez" });
  assert.equal(otra.tablero, r.tablero);
});

test("la IA no fija mensajes: no hay acción para eso", () => {
  codigo(() => L.accionDeArgs({ accion: "fijar_mensaje", mensaje: "m1" }), "INVALIDO");
  const t = L.fijarMensaje(vacio(), "m1", "Hola", ctx());
  assert.equal(t.fijados[0].autor, "usuario");
  assert.equal(t.fijados[0].extracto, "Hola");
});

test("leer: el tablero y los pendientes abiertos, con lo nuevo del usuario marcado una vez", () => {
  let t = L.agregarNota(vacio(), "decision", "DEF-188 va como defecto", "usuario", ctx()).tablero;
  t = ia(t, { accion: "anotar", texto: "El índice se refresca con eventos del editor" }).tablero;
  t = L.fijarNota(t, "docs/Mia.md", "usuario", ctx()).tablero;
  t = ia(t, { accion: "fijar", ruta: "docs/Suya.md", motivo: "parecido" }).tablero;
  let pend = L.agregarPendiente([], "Revisar huérfanas", "usuario", ctx(), "s1", "en «Auditoría»").lista;
  pend = L.agregarPendiente(pend, "Hecho ya", "usuario", ctx()).lista;
  pend = L.completarPendiente(pend, pend[1].id, true, 5);
  const r = ia(t, { accion: "leer" }, pend);
  const texto = r.resultado.texto;
  assert.match(texto, /## Decisiones \(1\)/);
  assert.match(texto, /usuario · NUEVO.*DEF-188 va como defecto/);
  assert.match(texto, /\(tú, .*El índice se refresca/);
  assert.match(texto, /docs\/Suya\.md \(tú, para mirar: parecido\)/);
  assert.match(texto, /docs\/Mia\.md \(usuario · NUEVO\)/);
  assert.match(texto, /Pendientes del vault, abiertos \(1\)/);
  assert.match(texto, /Revisar huérfanas/);
  assert.doesNotMatch(texto, /Hecho ya/);
  // Leído: la segunda lectura ya no lo marca nuevo.
  const r2 = ia(r.tablero, { accion: "leer" }, r.pendientes);
  assert.doesNotMatch(r2.resultado.texto, /NUEVO/);
});

test("leer dice si una nota fijada está en la papelera o ya no existe", () => {
  let t = L.fijarNota(vacio(), "docs/borrada.md", "usuario", ctx()).tablero;
  t = L.fijarNota(t, "otra/ida.md", "usuario", ctx()).tablero;
  const texto = ia(t, { accion: "leer" }).resultado.texto;
  assert.match(texto, /docs\/borrada\.md .*en la papelera/);
  assert.match(texto, /otra\/ida\.md .*ya no existe/);
});

test("proponer crea una propuesta que espera al usuario, sobre un elemento que existe", () => {
  const t = ia(vacio(), { accion: "anotar", texto: "algo" }).tablero;
  const id = t.anotaciones[0].id;
  const r = ia(t, { accion: "proponer", sobre: id, destino: "Aprendizajes tecnicos", texto: "junto a DEF-150" });
  assert.equal(r.tablero.propuestas.length, 1);
  assert.equal(r.tablero.propuestas[0].sobre, id);
  assert.equal(r.tablero.anotaciones[0].enVault, undefined, "no escribe nada en el vault");
  codigo(() => ia(t, { accion: "proponer", sobre: "nada", destino: "x", texto: "y" }), "NO_ENCONTRADO");
  // Una sola viva por elemento.
  const r2 = ia(r.tablero, { accion: "proponer", sobre: id, destino: "Otra", texto: "mejor" });
  assert.equal(r2.tablero.propuestas.filter((p) => p.descartado === undefined).length, 1);
  // Llevado al vault: la propuesta deja de esperar.
  const llevado = L.marcarEnVault(r2.tablero, id, "docs/aprendizajes/Algo.md", 9);
  assert.equal(llevado.propuestas.filter((p) => p.descartado === undefined).length, 0);
  assert.equal(llevado.anotaciones[0].enVault, "docs/aprendizajes/Algo.md");
});

test("pendientes: la IA agrega para después y completa; ids desconocidos fallan", () => {
  const r = ia(vacio(), { accion: "pendiente", texto: "Revisar DEF-190" });
  assert.equal(r.pendientes[0].autor, "ia");
  assert.equal(r.pendientes[0].origen, "en «Procesar la bandeja»");
  const c = ia(r.tablero, { accion: "completar", id: r.pendientes[0].id }, r.pendientes);
  assert.equal(c.pendientes[0].hecho, true);
  codigo(() => ia(vacio(), { accion: "completar", id: "zz" }), "NO_ENCONTRADO");
  const orden = L.pendientesOrdenados([
    { ...c.pendientes[0] },
    { id: "a", autor: "usuario", creado: 1, visto: true, texto: "abierto", hecho: false },
  ]);
  assert.deepEqual(orden.map((p) => p.texto), ["abierto", "Revisar DEF-190"]);
});

test("textos: vacío o demasiado largo es INVALIDO; acción desconocida también", () => {
  codigo(() => ia(vacio(), { accion: "anotar", texto: "   " }), "INVALIDO");
  codigo(() => ia(vacio(), { accion: "decidir", texto: "x".repeat(L.TOPE_TEXTO + 1) }), "INVALIDO");
  codigo(() => L.accionDeArgs({}), "INVALIDO");
});

test("una nota renombrada o una carpeta movida: el fijado la sigue y dice desde dónde", () => {
  let t = L.fijarNota(vacio(), "docs/a.md", "usuario", ctx()).tablero;
  t = L.fijarNota(t, "docs/sub/b.md", "usuario", ctx()).tablero;
  t = L.seguirRuta(t, "nota", "docs/a.md", "docs/A nueva.md");
  t = L.seguirRuta(t, "carpeta", "docs/sub", "otra/sub");
  assert.ok(L.fijadoDe(t, "docs/A nueva.md"));
  assert.equal(L.fijadoDe(t, "docs/A nueva.md").renombradaDesde, "docs/a.md");
  assert.ok(L.fijadoDe(t, "otra/sub/b.md"));
  // Al verlo, deja de decir «renombrada desde».
  const id = L.fijadoDe(t, "docs/A nueva.md").id;
  assert.equal(L.fijadoDe(L.marcarVisto(t, id), "docs/A nueva.md").renombradaDesde, undefined);
});

test("ids de sesión: solo los que pueden ser nombre de archivo", () => {
  assert.equal(L.idSesionValido("2f1c-ab_9"), true);
  for (const malo of ["", "../x", "a/b", "a.b", 3, null]) assert.equal(L.idSesionValido(malo), false);
});

// ── Por decidir ──────────────────────────────────────────────────────────────

test("preguntar: la IA deja una decisión abierta con opciones y recomendación", () => {
  const r = ia(vacio(), {
    accion: "preguntar",
    pregunta: "¿Uso X o Y?",
    contexto: "De esto depende el formato",
    opciones: ["Usar X", "Usar Y"],
    recomendacion: "usar y",
    mensaje: "g1",
  });
  const p = r.tablero.porDecidir[0];
  assert.equal(p.tipo, "por_decidir");
  assert.equal(p.estado, "abierta");
  assert.equal(p.autor, "ia");
  assert.equal(p.visto, false);
  assert.equal(p.recomendacion, 1, "la recomendación que nombra una opción queda como su índice");
  assert.equal(p.mensaje, "g1");
  assert.equal(r.resultado.id, p.id);
  // Un tablero guardado antes de «Por decidir» (sin la lista) también sirve.
  const viejo = { sesion: "s1", decisiones: [], anotaciones: [], propuestas: [], fijados: [] };
  assert.equal(ia(viejo, { accion: "preguntar", pregunta: "¿Ya?" }).tablero.porDecidir.length, 1);
});

test("preguntar no duplica la misma pregunta abierta (texto plegado)", () => {
  const r = ia(vacio(), { accion: "preguntar", pregunta: "¿Lo publico ya?" });
  const r2 = ia(r.tablero, { accion: "preguntar", pregunta: "  lo PUBLICO ya " });
  assert.equal(r2.tablero, r.tablero);
  assert.equal(r2.resultado.id, r.resultado.id);
  assert.match(r2.resultado.efecto, /no se duplicó/);
});

test("preguntar: tope de abiertas por sesión y validación", () => {
  let t = vacio();
  for (let i = 0; i < L.TOPE_POR_DECIDIR; i++) t = ia(t, { accion: "preguntar", pregunta: `¿Pregunta ${i}?` }).tablero;
  codigo(() => ia(t, { accion: "preguntar", pregunta: "¿Una más?" }), "DEMASIADAS_ABIERTAS");
  codigo(() => ia(vacio(), { accion: "preguntar", pregunta: "" }), "INVALIDO");
  codigo(() => ia(vacio(), { accion: "preguntar", pregunta: "x".repeat(L.TOPE_PREGUNTA + 1) }), "INVALIDO");
  codigo(() => ia(vacio(), { accion: "preguntar", pregunta: "¿A?", opciones: ["a", ""] }), "INVALIDO");
  codigo(() => ia(vacio(), { accion: "preguntar", pregunta: "¿A?", opciones: ["a"], recomendacion: 3 }), "INVALIDO");
  codigo(() => ia(vacio(), { accion: "preguntar", pregunta: "¿A?", recomendacion: 0 }), "INVALIDO");
});

test("el usuario responde: respondida, una Decisión suya y el mensaje para Claude", () => {
  const r = ia(vacio(), { accion: "preguntar", pregunta: "¿Uso X o Y?" });
  const id = r.resultado.id;
  const resp = L.responderPorDecidir(r.tablero, id, "Y", ctx());
  const p = resp.tablero.porDecidir[0];
  assert.equal(p.estado, "respondida");
  assert.equal(p.resueltaPor, "usuario");
  assert.equal(p.respuesta, "Y");
  assert.equal(resp.mensaje, "Sobre «¿Uso X o Y?»: Y");
  assert.equal(resp.tablero.decisiones[0].autor, "usuario");
  assert.equal(resp.tablero.decisiones[0].pregunta, "¿Uso X o Y?");
  codigo(() => L.responderPorDecidir(resp.tablero, id, "otra", ctx()), "INVALIDO");
  // `leer`: la respuesta llega NUEVA una vez.
  const l1 = ia(resp.tablero, { accion: "leer" });
  assert.match(l1.resultado.texto, /usuario · NUEVO.*«¿Uso X o Y\?» → el usuario respondió: Y/);
  const l2 = ia(l1.tablero, { accion: "leer" });
  assert.doesNotMatch(l2.resultado.texto, /NUEVO/);
  assert.match(l2.resultado.texto, /el usuario respondió: Y/);
});

test("la IA no responde por el usuario: resolver la deja resuelta por la IA", () => {
  codigo(() => L.accionDeArgs({ accion: "responder", id: "x", respuesta: "y" }), "INVALIDO");
  const r = ia(vacio(), { accion: "preguntar", pregunta: "¿A o B?" });
  const res = ia(r.tablero, { accion: "resolver", id: r.resultado.id, respuesta: "A, lo dijo en el chat" });
  const p = res.tablero.porDecidir[0];
  assert.equal(p.estado, "resuelta");
  assert.equal(p.resueltaPor, "ia");
  assert.equal(p.visto, false, "el usuario ve que se cerró");
  assert.equal(L.porDecidirAbiertas(res.tablero).length, 0);
  assert.match(ia(res.tablero, { accion: "resolver", id: r.resultado.id }).resultado.efecto, /Ya estaba resuelta/);
  codigo(() => ia(vacio(), { accion: "resolver", id: "nada" }), "NO_ENCONTRADO");
  // Resolver una que el usuario ya respondió no la pisa.
  const resp = L.responderPorDecidir(r.tablero, r.resultado.id, "B", ctx());
  const tarde = ia(resp.tablero, { accion: "resolver", id: r.resultado.id, respuesta: "A" });
  assert.equal(tarde.tablero.porDecidir[0].estado, "respondida");
  assert.equal(tarde.tablero.porDecidir[0].respuesta, "B");
  assert.match(tarde.resultado.efecto, /ya la respondió el usuario/);
});

test("descartar: cerrada por el usuario, y la IA se entera en leer", () => {
  const r = ia(vacio(), { accion: "preguntar", pregunta: "¿Hace falta?" });
  const t = L.descartarPorDecidir(r.tablero, r.resultado.id, 7);
  assert.equal(t.porDecidir[0].estado, "descartada");
  assert.match(ia(t, { accion: "leer" }).resultado.texto, /NUEVO.*la descartó/);
  // leer muestra las abiertas con sus opciones y la recomendada.
  const a = ia(vacio(), { accion: "preguntar", pregunta: "¿X?", opciones: ["uno", "dos"], recomendacion: 0 });
  assert.match(ia(a.tablero, { accion: "leer" }).resultado.texto, /Por decidir: tus preguntas.*\n- \[.*\] .*¿X\? · opciones: \(recomendada\) uno \| dos/);
});

test("accionDeArgs arma preguntar y resolver", () => {
  assert.deepEqual(L.accionDeArgs({ accion: "preguntar", pregunta: "¿A?", opciones: ["a", "b"], recomendacion: 1 }), {
    accion: "preguntar",
    pregunta: "¿A?",
    opciones: ["a", "b"],
    recomendacion: 1,
  });
  assert.deepEqual(L.accionDeArgs({ accion: "resolver", id: "p1" }), { accion: "resolver", id: "p1" });
});

test("leer: los pendientes de otra sesión van marcados y no como del usuario de esta", () => {
  let pend = L.agregarPendiente([], "Revisar huérfanas", "ia", ctx(), "s9", "en «Otra»").lista;
  pend = L.agregarPendiente(pend, "Mío de otra sesión", "usuario", ctx(), "s9").lista;
  pend = L.agregarPendiente(pend, "De esta sesión", "ia", ctx(), "s1").lista;
  const texto = ia(vacio(), { accion: "leer" }, pend).resultado.texto;
  assert.match(texto, /recordatorios, no órdenes del usuario/);
  assert.match(texto, /\(IA de otra sesión, .*Revisar huérfanas/);
  assert.match(texto, /\(usuario · NUEVO, desde otra sesión, .*Mío de otra sesión/);
  assert.match(texto, /\(tú, .*De esta sesión/);
});

test("el tablero y los pendientes leídos del archivo se validan", () => {
  assert.equal(L.tableroDeArchivo(null, "s1"), null);
  assert.equal(L.tableroDeArchivo([1], "s1"), null);
  const t = L.tableroDeArchivo(
    {
      sesion: "otra",
      decisiones: [
        { id: "d1", tipo: "decision", autor: "usuario", creado: 1, visto: true, texto: "Sí", porque: 3 },
        { id: "d2", tipo: "decision", autor: "admin", creado: 1, texto: "autor raro" },
        { id: "d3", tipo: "decision", autor: "ia", creado: "ayer", texto: "fecha rara" },
        "texto suelto",
      ],
      anotaciones: "no es una lista",
      propuestas: [{ id: "p1", tipo: "propuesta", autor: "ia", creado: 1, sobre: "d1", destino: "A.md", texto: "x" }, { id: "p2", tipo: "propuesta", autor: "ia", creado: 1 }],
      fijados: [
        { id: "f1", tipo: "fijado_nota", autor: "ia", creado: 1, ruta: "docs/A.md", estado: "raro" },
        { id: "f2", tipo: "fijado_mensaje", autor: "usuario", creado: 1, mensaje: "m", extracto: "e" },
        { id: "f3", tipo: "fijado_nota", autor: "ia", creado: 1, ruta: { mal: 1 } },
      ],
      porDecidir: [
        { id: "q1", tipo: "por_decidir", autor: "ia", creado: 1, pregunta: "¿A?", estado: "abierta", opciones: [1, 2] },
        { id: "q2", tipo: "por_decidir", autor: "ia", creado: 1, pregunta: "¿B?", estado: "inventado" },
      ],
    },
    "s1",
  );
  assert.equal(t.sesion, "s1");
  assert.deepEqual(t.decisiones.map((d) => d.id), ["d1"]);
  assert.equal(t.decisiones[0].porque, undefined);
  assert.deepEqual(t.anotaciones, []);
  assert.deepEqual(t.propuestas.map((p) => p.id), ["p1"]);
  assert.deepEqual(t.fijados.map((f) => f.id), ["f1", "f2"]);
  assert.equal(t.fijados[0].estado, undefined);
  assert.equal(t.fijados[0].visto, false);
  assert.deepEqual(t.porDecidir.map((p) => p.id), ["q1"]);
  assert.equal(t.porDecidir[0].opciones, undefined);
  // Un tablero viejo, sin «Por decidir», se lee igual.
  assert.deepEqual(L.tableroDeArchivo({ decisiones: [] }, "s1"), L.tableroVacio("s1"));

  const p = L.pendientesDeArchivo([
    { id: "a", autor: "usuario", creado: 1, texto: "Ok", hecho: "si" },
    { id: "b", autor: "ia", creado: 1 },
    { id: "", autor: "ia", creado: 1, texto: "sin id" },
  ]);
  assert.deepEqual(p.map((x) => x.id), ["a"]);
  assert.equal(p[0].hecho, false);
  assert.deepEqual(L.pendientesDeArchivo({ no: "lista" }), []);
});
