// Test headless (sin navegador ni Tauri) de la búsqueda por nombre de los
// archivos que Mycelium no indexa (`FUN-S-47`): una imagen, un PDF, código.
//
// Esos archivos no están en `notas_fts` (no son notas), así que el panel de
// búsqueda los filtra en memoria sobre `vaultStore.otros` con
// `buscarArchivosPorNombre` (`lib/db/fts.ts`). Lo que se prueba es que la regla
// sea la MISMA que la del nombre de una nota: por palabras (cortadas en todo lo
// que no sea letra o número, como el tokenizador `unicode61`), sin tildes ni
// mayúsculas, con prefijo en la última palabra de cada término salvo con
// «Búsqueda exacta», todas las palabras a la vez (AND), y nada con «solo el
// contenido» ni con filtros `clave:valor` o etiquetas.
//
// Que lo ignorado por el `.mycignore` no aparezca lo garantiza la lista de
// entrada —el recorrido de Rust ya lo excluye, y lo prueba
// `archivos::tests::listar_otros_respeta_el_mycignore`—; acá se comprueba que la
// búsqueda no tiene otra fuente: solo devuelve lo que está en esa lista.
//
//   node --test scripts/test-buscar-archivos.mjs
//   node scripts/test-buscar-archivos.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

// `lib/db/fts.ts` no tiene imports en runtime: se transpila y se importa vía
// data: URL, como en `scripts/test-search.mjs`.
const fuente = await readFile(fileURLToPath(new URL("../lib/db/fts.ts", import.meta.url)), "utf8");
const { outputText } = ts.transpileModule(fuente, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { buscarArchivosPorNombre } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

/** ¿Este nombre suelto coincide? Con la misma función que usa el panel. */
const coincideNombreArchivo = (nombre, q, exacto = false, campo = "ambos") =>
  buscarArchivosPorNombre([{ nombre }], q, exacto, campo).total === 1;

const DEL_USUARIO = "transporte_militar_v3_sana_2x_piso1_luz.png";

/** Un `OtroArchivo` como lo arma `otrosDesdeMeta`. */
function otro(ruta) {
  const corte = ruta.lastIndexOf("/");
  const nombre = ruta.slice(corte + 1);
  const punto = nombre.lastIndexOf(".");
  return {
    ruta,
    nombre,
    extension: punto > 0 ? nombre.slice(punto + 1).toLowerCase() : "",
    carpetaId: corte === -1 ? null : ruta.slice(0, corte),
  };
}

const OTROS = [
  otro(`Assets/Sprites/${DEL_USUARIO}`),
  otro("Assets/Sprites/transporte_militar_v2.png"),
  otro("Documentos/Presentación Anual.pdf"),
  otro("Documentos/presupuesto-2026.xlsx"),
  otro("Código/main.rs"),
  otro("PIÑA colada.JPG"),
  otro("LEEME"),
];

const nombres = (q, exacto = false, campo = "ambos", tope = 50) =>
  buscarArchivosPorNombre(OTROS, q, exacto, campo, tope).archivos.map((a) => a.nombre);

test("el caso del usuario: el nombre entero lo encuentra", () => {
  assert.deepEqual(nombres(DEL_USUARIO), [DEL_USUARIO]);
  assert.deepEqual(nombres(DEL_USUARIO, true), [DEL_USUARIO]);
});

test("el caso del usuario: por partes, en cualquier orden", () => {
  assert.deepEqual(nombres("militar piso1"), [DEL_USUARIO]);
  assert.deepEqual(nombres("piso1 militar"), [DEL_USUARIO]);
  assert.deepEqual(nombres("luz.png"), [DEL_USUARIO]);
  assert.deepEqual(nombres("sana_2x"), [DEL_USUARIO]);
  // `_`, `-`, `.` y espacios cortan palabras: «v3» es una palabra.
  assert.deepEqual(nombres("v3"), [DEL_USUARIO]);
});

test("prefijo: la última palabra de cada término alcanza con su comienzo", () => {
  assert.deepEqual(nombres("transp"), ["transporte_militar_v2.png", DEL_USUARIO]);
  assert.deepEqual(nombres("milit pis"), [DEL_USUARIO]);
  assert.deepEqual(nombres("presu"), ["presupuesto-2026.xlsx"]);
  // Dentro de un término, solo la ÚLTIMA palabra es prefijo (la frase de FTS5):
  // «mil_v3» no es «militar v3».
  assert.deepEqual(nombres("mil_v3"), []);
  // Y es comienzo de palabra, no «contiene»: «ilitar» no es una palabra.
  assert.deepEqual(nombres("ilitar"), []);
});

test("búsqueda exacta: palabra completa", () => {
  assert.deepEqual(nombres("transp", true), []);
  assert.deepEqual(nombres("transporte", true), ["transporte_militar_v2.png", DEL_USUARIO]);
  assert.deepEqual(nombres("luz png", true), [DEL_USUARIO]);
  assert.deepEqual(nombres("pn", true), []);
});

test("sin tildes ni mayúsculas, en el nombre y en la consulta", () => {
  assert.deepEqual(nombres("presentacion"), ["Presentación Anual.pdf"]);
  assert.deepEqual(nombres("PRESENTACIÓN anual"), ["Presentación Anual.pdf"]);
  assert.deepEqual(nombres("codigo"), [], "la carpeta no es parte del nombre");
  assert.deepEqual(nombres("pina jpg"), ["PIÑA colada.JPG"]);
  assert.deepEqual(nombres("MAIN.RS"), ["main.rs"]);
  assert.deepEqual(nombres("leeme"), ["LEEME"]);
});

test("AND implícito: tienen que estar todas las palabras", () => {
  assert.deepEqual(nombres("militar pdf"), []);
  assert.deepEqual(nombres("transporte v2"), ["transporte_militar_v2.png"]);
});

test("frase entre comillas: las palabras seguidas", () => {
  assert.deepEqual(nombres('"presentacion anual"'), ["Presentación Anual.pdf"]);
  assert.deepEqual(nombres('"anual presentacion"'), []);
  assert.deepEqual(nombres('"piso1 luz"'), [DEL_USUARIO]);
});

test("con «solo el contenido» no aparecen: su contenido no se busca", () => {
  assert.deepEqual(nombres("militar", false, "contenido"), []);
  assert.deepEqual(nombres("militar", false, "nombre"), ["transporte_militar_v2.png", DEL_USUARIO]);
  assert.equal(coincideNombreArchivo(DEL_USUARIO, "militar", false, "contenido"), false);
});

test("un filtro clave:valor o una etiqueta excluye a los archivos", () => {
  assert.deepEqual(nombres("militar estado:activo"), []);
  assert.deepEqual(nombres("estado:activo"), []);
  assert.deepEqual(nombres("militar tag:sprites"), []);
  assert.deepEqual(nombres("militar #sprites"), []);
  // Lo que parece una ruta o una URL no es un filtro (`FILTRO_RE`).
  assert.equal(coincideNombreArchivo("main.rs", "main.rs"), true);
});

test("consulta sin letras ni números: nada", () => {
  assert.deepEqual(nombres(""), []);
  assert.deepEqual(nombres("   "), []);
  assert.deepEqual(nombres("_-."), []);
  assert.deepEqual(nombres('"'), []);
});

test("orden: primero los que empiezan con lo buscado, el más corto antes", () => {
  const lista = [otro("x/zz militar.png"), otro("militar_largo_nombre.png"), otro("militar.png")];
  assert.deepEqual(
    buscarArchivosPorNombre(lista, "militar").archivos.map((a) => a.nombre),
    ["militar.png", "militar_largo_nombre.png", "zz militar.png"],
  );
});

test("tope: devuelve los primeros y cuántos coincidieron en total", () => {
  const muchos = Array.from({ length: 120 }, (_, i) => otro(`img/captura-${String(i).padStart(3, "0")}.png`));
  const r = buscarArchivosPorNombre(muchos, "png", false, "ambos", 50);
  assert.equal(r.archivos.length, 50);
  assert.equal(r.total, 120);
  assert.equal(r.archivos[0].nombre, "captura-000.png");
});

test("solo devuelve lo que está en la lista: lo ignorado por el .mycignore no aparece", () => {
  // `privado/clave.png` está en el disco pero el `.mycignore` lo oculta, así
  // que el recorrido no lo pone en `vaultStore.otros` y la búsqueda no lo ve.
  const visibles = [otro("publico/clave-publica.png")];
  assert.deepEqual(
    buscarArchivosPorNombre(visibles, "clave").archivos.map((a) => a.ruta),
    ["publico/clave-publica.png"],
  );
  // Y conserva el objeto: carpeta y extensión salen tal cual para el panel.
  const [a] = buscarArchivosPorNombre(OTROS, "luz").archivos;
  assert.equal(a.carpetaId, "Assets/Sprites");
  assert.equal(a.extension, "png");
});
