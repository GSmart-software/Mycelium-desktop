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
const { crearTraslado, porRevisar, repararArchivo, repararReferencias, rutasMovidas } = await import(
  await fuente("../lib/referenciasArchivo.ts", { "./imagenes": IMAGENES })
);

/** Mueve `de` a `a` en un vault con `otros` archivos y repara `texto`. */
function mover(texto, de, a, { carpeta = null, otros = [] } = {}) {
  const t = crearTraslado(new Map([[de, a]]), [de, ...otros], []);
  return { ...repararReferencias(texto, carpeta, carpeta, t), despues: t.wiki.despues };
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

/** Mueve `de` (archivo o carpeta) a `a` y repara el texto de `id`. */
function mudar(id, texto, de, a, { notas = [], otros = [] } = {}) {
  const todas = [...new Set([id, ...notas])];
  const movidos = rutasMovidas(de, a, [...todas, ...otros]);
  return repararArchivo(id, texto, crearTraslado(movidos, otros, todas));
}

test("un `.canvas` cambia solo la tarjeta de ese archivo, sin tocar el formato", () => {
  const c = '{\n\t"nodes":[\n\t\t{"type":"file","file":"V/a \\"b\\".png"},\n\t\t{"file" : "V/c.png"}\n\t]\n}';
  const r = mudar("x.canvas", c, "V/c.png", "W/c.png", { otros: ["V/c.png"] });
  assert.equal(r.cambios, 1);
  assert.equal(r.texto, c.replace("V/c.png", "W/c.png"));
  assert.equal(mudar("x.canvas", c, 'V/a "b".png', "W/d.png", { otros: ['V/a "b".png'] }).cambios, 1);
  assert.equal(mudar("x.canvas", c, "V/z.png", "W/z.png", { otros: ["V/z.png"] }).cambios, 0);
});

test("un lienzo sigue a las notas y a los archivos de una carpeta, y a lo que muestra su texto", () => {
  const c = JSON.stringify({ nodes: [{ file: "V/n.md" }, { file: "V/S/d.drawio" }, { file: "Vx/n.md" }, { type: "text", text: "a\n![[V/a.png]]" }] });
  const r = mudar("x.canvas", c, "V", "W/V", { notas: ["V/n.md", "V/S/d.drawio", "Vx/n.md"], otros: ["V/a.png"] });
  assert.deepEqual(JSON.parse(r.texto).nodes, [
    { file: "W/V/n.md" }, { file: "W/V/S/d.drawio" }, { file: "Vx/n.md" }, { type: "text", text: "a\n![[V/a.png]]" },
  ]);
  const s = mudar("x.canvas", c, "V", "Z", { notas: ["V/n.md"], otros: ["V/a.png"] });
  assert.equal(JSON.parse(s.texto).nodes[3].text, "a\n![[Z/a.png]]");
});

test("mover una nota: sus rutas relativas siguen llevando al mismo archivo", () => {
  const otros = ["A/img/f.png", "A/doc/i.pdf"];
  const t = "![](img/f.png) [p](doc/i.pdf#page=3) [d](./d.drawio) ![[f.png]] [w](https://x.com/i.pdf)";
  const r = mudar("A/n.md", t, "A/n.md", "B/C/n.md", { notas: ["A/d.drawio"], otros });
  assert.equal(r.texto, "![](../../A/img/f.png) [p](../../A/doc/i.pdf#page=3) [d](../../A/d.drawio) ![[f.png]] [w](https://x.com/i.pdf)");
  // Un nombre suelto que ya se encuentra por nombre no se toca.
  assert.equal(mudar("A/n.md", "![](f.png)", "A/n.md", "B/n.md", { otros: ["A/f.png"] }).cambios, 0);
});

test("mover una carpeta: lo que va junto no cambia; lo de afuera, en los dos sentidos, sí", () => {
  const otros = ["A/img/f.png", "Fuera/g.png"];
  const dentro = mudar("A/n.md", "![](img/f.png) ![](../Fuera/g.png)", "A", "B/A", { otros });
  assert.equal(dentro.texto, "![](img/f.png) ![](../../Fuera/g.png)");
  const fuera = mudar("z.md", "![](A/img/f.png) ![[A/img/f.png]] ![](Fuera/g.png)", "A", "B/Otra", { otros });
  assert.equal(fuera.texto, "![](B/Otra/img/f.png) ![[B/Otra/img/f.png]] ![](Fuera/g.png)");
  // `AB` no es parte de `A`.
  assert.deepEqual([...rutasMovidas("A", "B", ["A/x", "AB/x", "A"])], [["A/x", "B/x"], ["A", "B"]]);
});

test("renombrar un diagrama actualiza los enlaces con ruta", () => {
  assert.equal(mudar("n.md", "[d](D/v.drawio)", "D/v.drawio", "D/n u.drawio", { notas: ["D/v.drawio"] }).texto, "[d](D/n%20u.drawio)");
});

test("mover solo notas no obliga a leer el vault entero", () => {
  const notas = ["a.md", "b.md", "c.canvas", "d.drawio"];
  assert.deepEqual(porRevisar(new Map([["a.md", "X/a.md"]]), notas), ["a.md", "c.canvas"]);
  assert.deepEqual(porRevisar(new Map([["f.png", "X/f.png"]]), notas), ["a.md", "b.md", "c.canvas"]);
  assert.deepEqual(porRevisar(new Map([["d.drawio", "X/d.drawio"]]), notas), ["a.md", "b.md", "c.canvas"]);
});
