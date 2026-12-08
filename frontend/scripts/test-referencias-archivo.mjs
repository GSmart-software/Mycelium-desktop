// Test headless de `lib/referenciasArchivo.ts` (`FUN-S-56`): al mover o renombrar
// una imagen, un PDF u otro archivo, cada referencia sigue llevando al mismo.
//
//   node --test scripts/test-referencias-archivo.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

async function fuente(ruta, mapa = {}) {
  const texto = await readFile(fileURLToPath(new URL(ruta, import.meta.url)), "utf8");
  let { outputText } = ts.transpileModule(texto, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  for (const [k, v] of Object.entries(mapa)) outputText = outputText.split(`"${k}"`).join(`"${v}"`);
  return `data:text/javascript,${encodeURIComponent(outputText)}`;
}
const IMAGENES = await fuente("../lib/imagenes.ts");
const { indexarArchivos, resolverEmbedImagen, resolverRutaImagen } = await import(IMAGENES);
const { repararReferencias, repararLienzo } = await import(
  await fuente("../lib/referenciasArchivo.ts", { "./imagenes": IMAGENES })
);

/** Mueve `de` a `a` en un vault con `otros` archivos y repara `texto`. */
function mover(texto, de, a, { carpeta = null, otros = [] } = {}) {
  const rutas = [de, ...otros];
  const t = { de, a, antes: indexarArchivos(rutas), despues: indexarArchivos([a, ...otros]) };
  return { ...repararReferencias(texto, carpeta, t), despues: t.despues };
}

test("por nombre, mover no toca nada; renombrar sí, y conserva el tamaño", () => {
  assert.equal(mover("![[foto.png|300]]", "foto.png", "Adjuntos/foto.png").cambios, 0);
  assert.equal(mover("![[foto.png|300]]", "foto.png", "portada.png").texto, "![[portada.png|300]]");
});

test("con carpeta, `![[Carpeta/foto.png]]` pasa a la ruta nueva", () => {
  const r = mover("a ![[Viejo/foto.png]] b", "Viejo/foto.png", "Nuevo/Sub/foto.png");
  assert.equal(r.texto, "a ![[Nuevo/Sub/foto.png]] b");
});

test("la barra escapada dentro de una tabla se conserva", () => {
  const barra = String.fromCharCode(92) + "|";
  const r = mover(`| ![[Viejo/foto.png${barra}80]] |`, "Viejo/foto.png", "Nuevo/foto.png");
  assert.equal(r.texto, `| ![[Nuevo/foto.png${barra}80]] |`);
});

test("`![](…)` relativa a la nota: sigue siendo relativa y lleva a la imagen", () => {
  const r = mover('![x](img/foto.png "t") y [ver](img/foto.png)', "Notas/img/foto.png", "Adjuntos/foto.png", { carpeta: "Notas" });
  assert.equal(r.texto, '![x](../Adjuntos/foto.png "t") y [ver](../Adjuntos/foto.png)');
  assert.equal(resolverRutaImagen("../Adjuntos/foto.png", "Notas", r.despues), "Adjuntos/foto.png");
});

test("`![](/…)` desde la raíz sigue desde la raíz", () => {
  assert.equal(mover("![](/img/a.png)", "img/a.png", "b/a.png", { carpeta: "N" }).texto, "![](/b/a.png)");
});

test("espacios, ángulos y paréntesis", () => {
  assert.equal(mover("![](V/mi%20foto.png)", "V/mi foto.png", "Mis cosas/mi foto.png").texto, "![](Mis%20cosas/mi%20foto.png)");
  assert.equal(mover("![](<V/mi foto.png>)", "V/mi foto.png", "Mis cosas/mi foto.png").texto, "![](<Mis cosas/mi foto.png>)");
  assert.equal(mover("![](V/a.png)", "V/a.png", "W (1)/a.png").texto, "![](<W (1)/a.png>)");
});

test("un PDF con ancla conserva la página", () => {
  assert.equal(mover("[p](doc/i.pdf#page=2)", "doc/i.pdf", "otros/i.pdf").texto, "[p](otros/i.pdf#page=2)");
  assert.equal(mover("[p](<doc/mi i.pdf#page=2>)", "doc/mi i.pdf", "o/mi i.pdf").texto, "[p](<o/mi i.pdf#page=2>)");
  assert.equal(mover("[[doc/i.pdf#page=2|ver]]", "doc/i.pdf", "otros/i.pdf").texto, "[[otros/i.pdf#page=2|ver]]");
});

test("no se toca: el código, la web, las notas y lo que ya estaba roto", () => {
  for (const t of [
    "`![[V/a.png]]`",
    "```\n![](V/a.png)\n```",
    "```\n![](V/a.png)",
    "![](https://x.com/V/a.png)",
    "[[Una nota]] y [n](Una%20nota.md)",
    "![[Nada/a.png]]",
  ]) {
    assert.deepEqual(mover(t, "V/a.png", "W/a.png").cambios, 0, t);
  }
  assert.equal(mover("`x` ![[V/a.png]] `y`", "V/a.png", "W/a.png").texto, "`x` ![[W/a.png]] `y`");
});

test("con nombres repetidos, cada referencia sigue llevando a la suya", () => {
  // `![[a.png]]` llevaba a la de la raíz; al hundirla, ganaría la otra.
  const r = mover("![[a.png]]", "a.png", "X/Y/Z/a.png", { otros: ["M/a.png"] });
  assert.equal(r.texto, "![[X/Y/Z/a.png]]");
  assert.equal(resolverEmbedImagen("X/Y/Z/a.png", r.despues), "X/Y/Z/a.png");
  // Y al revés: subirla le quitaría la referencia a la que no se movió.
  assert.equal(mover("![[a.png]]", "X/Y/a.png", "a.png", { otros: ["M/a.png"] }).texto, "![[M/a.png]]");
});

test("mover y volver deja el texto como estaba", () => {
  for (const t of ["![[V/a.png|40]]", "![x](V/a.png)", "![](/V/a.png)"]) {
    const ida = mover(t, "V/a.png", "W/S/a.png").texto;
    assert.notEqual(ida, t);
    assert.equal(mover(ida, "W/S/a.png", "V/a.png").texto, t);
  }
});

test("un `.canvas` cambia solo la tarjeta de ese archivo, sin tocar el formato", () => {
  const c = '{\n\t"nodes":[\n\t\t{"type":"file","file":"V/a \\"b\\".png"},\n\t\t{"file" : "V/c.png"}\n\t]\n}';
  const r = repararLienzo(c, "V/c.png", "W/c.png");
  assert.equal(r.cambios, 1);
  assert.equal(r.texto, c.replace("V/c.png", "W/c.png"));
  assert.equal(repararLienzo(c, 'V/a "b".png', "W/d.png").cambios, 1);
  assert.equal(repararLienzo(c, "V/z.png", "W/z.png").cambios, 0);
});
