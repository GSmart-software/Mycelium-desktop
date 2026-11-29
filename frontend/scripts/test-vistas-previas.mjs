// Test headless (sin navegador ni Tauri) de `lib/ia/sesion/vistasPrevias.ts`:
// qué imágenes y PDF del vault dan vista previa en la conversación con Claude
// (`FUN-XL-06`). Se transpilan el módulo y `lib/imagenes.ts` (su única
// dependencia) y se importan vía data: URL, como `scripts/test-imagenes.mjs`.
//
//   node --test scripts/test-vistas-previas.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

async function transpilar(rel) {
  const ruta = fileURLToPath(new URL(rel, import.meta.url));
  return ts.transpileModule(await readFile(ruta, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
}
const urlImagenes = `data:text/javascript,${encodeURIComponent(await transpilar("../lib/imagenes.ts"))}`;
const fuente = (await transpilar("../lib/ia/sesion/vistasPrevias.ts")).replace('"@/lib/imagenes"', JSON.stringify(urlImagenes));
const {
  tipoDePrevia,
  indexarPrevias,
  rutaRelativaAlVault,
  mencionesEnTexto,
  resolverMencion,
  previasDeTexto,
  previasDePaso,
  paginasDePdf,
} = await import(`data:text/javascript,${encodeURIComponent(fuente)}`);

const VAULT = "C:\\Trabajo\\Vault";
const indice = indexarPrevias([
  "logo.png",
  "Adjuntos/grafico.png",
  "Adjuntos/informe.pdf",
  "Proyectos/Adjuntos/grafico.png",
  "Viajes/mapa con espacios.jpg",
  "iconos/flecha.svg",
  "fotos/animada.GIF",
  "notas/texto.txt",
  "Nota.md",
]);

test("tipos por extensión", () => {
  for (const r of ["a.png", "a.JPG", "a.jpeg", "a.gif", "a.webp", "a.svg", "a.bmp", "a.avif"]) assert.equal(tipoDePrevia(r), "imagen", r);
  assert.equal(tipoDePrevia("x/informe.PDF"), "pdf");
  for (const r of ["a.md", "a.txt", "a.excalidraw", "a", ".png", "a.png.bak"]) assert.equal(tipoDePrevia(r), null, r);
});

test("el índice solo guarda lo que tiene vista previa", () => {
  assert.equal(indice.porRuta.has("notas/texto.txt"), false);
  assert.equal(indice.porRuta.has("nota.md"), false);
  assert.equal(indice.porRuta.get("fotos/animada.gif"), "fotos/animada.GIF");
});

test("rutas absolutas: dentro del vault sí, fuera no", () => {
  assert.equal(rutaRelativaAlVault("C:\\Trabajo\\Vault\\Adjuntos\\grafico.png", VAULT), "Adjuntos/grafico.png");
  assert.equal(rutaRelativaAlVault("c:/trabajo/vault/Adjuntos/grafico.png", VAULT), "Adjuntos/grafico.png");
  assert.equal(rutaRelativaAlVault("/c/Trabajo/Vault/logo.png", VAULT), "logo.png");
  assert.equal(rutaRelativaAlVault("file:///C:/Trabajo/Vault/logo.png", VAULT), "logo.png");
  assert.equal(rutaRelativaAlVault("C:\\Trabajo\\Otro\\logo.png", VAULT), null);
  assert.equal(rutaRelativaAlVault("C:\\Trabajo\\VaultHermano\\logo.png", VAULT), null);
  assert.equal(rutaRelativaAlVault("C:\\Trabajo\\Vault\\..\\Otro\\logo.png", VAULT), null);
  assert.equal(rutaRelativaAlVault("C:\\Users\\x\\secreto.png", VAULT), null);
  assert.equal(rutaRelativaAlVault("https://ejemplo.com/a.png", VAULT), null);
});

test("rutas relativas: no suben por encima del vault", () => {
  assert.equal(rutaRelativaAlVault("./Adjuntos/grafico.png", VAULT), "Adjuntos/grafico.png");
  assert.equal(rutaRelativaAlVault("Adjuntos\\sub\\..\\grafico.png", VAULT), "Adjuntos/grafico.png");
  assert.equal(rutaRelativaAlVault("../fuera.png", VAULT), null);
  assert.equal(rutaRelativaAlVault("Adjuntos/../../fuera.png", VAULT), null);
});

test("menciones en texto: wiki, markdown, código y sueltas", () => {
  const texto = [
    "Generé ![[grafico.png]] y el [[informe.pdf|informe]].",
    "Mira ![el mapa](<Viajes/mapa con espacios.jpg>) y [el logo](logo.png \"título\").",
    "También `iconos/flecha.svg` y Adjuntos/grafico.png, sin olvidar (fotos/animada.GIF).",
    "Una nota [[Nota]] y un texto notas/texto.txt no cuentan.",
  ].join("\n");
  assert.deepEqual(mencionesEnTexto(texto), [
    { forma: "wiki", ref: "grafico.png" },
    { forma: "wiki", ref: "informe.pdf" },
    { forma: "md", ref: "Viajes/mapa con espacios.jpg" },
    { forma: "md", ref: "logo.png" },
    { forma: "ruta", ref: "iconos/flecha.svg" },
    { forma: "ruta", ref: "Adjuntos/grafico.png" },
    { forma: "ruta", ref: "fotos/animada.GIF" },
  ]);
});

test("una mención dentro de un enlace no se cuenta otra vez como ruta suelta", () => {
  assert.deepEqual(mencionesEnTexto("[ver](Adjuntos/grafico.png)").map((m) => m.forma), ["md"]);
  assert.deepEqual(mencionesEnTexto("Listo: logo.png. Y logo.png otra vez."), [{ forma: "ruta", ref: "logo.png" }]);
});

test("resolver: por nombre con pista, por ruta, y lo que no existe", () => {
  assert.equal(resolverMencion({ forma: "wiki", ref: "grafico.png" }, VAULT, indice), "Adjuntos/grafico.png");
  assert.equal(resolverMencion({ forma: "wiki", ref: "Proyectos/Adjuntos/grafico.png" }, VAULT, indice), "Proyectos/Adjuntos/grafico.png");
  assert.equal(resolverMencion({ forma: "wiki", ref: "Otra/grafico.png" }, VAULT, indice), null);
  assert.equal(resolverMencion({ forma: "md", ref: "Viajes/mapa%20con%20espacios.jpg" }, VAULT, indice), "Viajes/mapa con espacios.jpg");
  assert.equal(resolverMencion({ forma: "md", ref: "/Adjuntos/informe.pdf" }, VAULT, indice), "Adjuntos/informe.pdf");
  assert.equal(resolverMencion({ forma: "ruta", ref: "no-existe.png" }, VAULT, indice), null);
  assert.equal(resolverMencion({ forma: "md", ref: "https://x.com/logo.png" }, VAULT, indice), null);
  assert.equal(resolverMencion({ forma: "ruta", ref: "C:\\Trabajo\\Vault\\Adjuntos\\informe.pdf" }, VAULT, indice), "Adjuntos/informe.pdf");
  // Absoluta fuera del vault con el mismo nombre que uno de adentro: no se toma el de adentro.
  assert.equal(resolverMencion({ forma: "ruta", ref: "C:\\Otro\\logo.png" }, VAULT, indice), null);
  assert.equal(resolverMencion({ forma: "ruta", ref: "../logo.png" }, VAULT, indice), null);
});

test("previas de un texto: resueltas y sin repetir", () => {
  const t = "Mira ![[grafico.png]] y Adjuntos/grafico.png, y C:\\Trabajo\\Vault\\Adjuntos\\informe.pdf, y falta.png";
  assert.deepEqual(previasDeTexto(t, VAULT, indice), [
    { ruta: "Adjuntos/grafico.png", tipo: "imagen" },
    { ruta: "Adjuntos/informe.pdf", tipo: "pdf" },
  ]);
});

test("previas de un paso: leer, editar y escribir su objeto", () => {
  const p = (clase, objeto, extra = {}) => ({ clase, objeto, estado: "ok", ...extra });
  assert.deepEqual(previasDePaso(p("escribir", "Adjuntos/grafico.png"), VAULT, indice), [{ ruta: "Adjuntos/grafico.png", tipo: "imagen" }]);
  assert.deepEqual(previasDePaso(p("leer", "C:\\Trabajo\\Vault\\Adjuntos\\informe.pdf"), VAULT, indice), [{ ruta: "Adjuntos/informe.pdf", tipo: "pdf" }]);
  assert.deepEqual(previasDePaso(p("editar", "logo.png"), VAULT, indice), [{ ruta: "logo.png", tipo: "imagen" }]);
  // Un nombre suelto es una ruta desde la raíz, no una búsqueda por nombre.
  assert.deepEqual(previasDePaso(p("leer", "grafico.png"), VAULT, indice), []);
  assert.deepEqual(previasDePaso(p("leer", "Nota.md"), VAULT, indice), []);
  assert.deepEqual(previasDePaso(p("leer", "C:\\Users\\x\\foto.png"), VAULT, indice), []);
  assert.deepEqual(previasDePaso(p("escribir", "Adjuntos/grafico.png", { estado: "error" }), VAULT, indice), []);
  assert.deepEqual(previasDePaso(p("escribir", "Adjuntos/grafico.png", { estado: "en_curso" }), VAULT, indice), []);
  assert.deepEqual(previasDePaso(p("buscar", "*.png"), VAULT, indice), []);
});

test("previas de un paso: un comando, solo rutas con carpeta", () => {
  const bash = {
    clase: "ejecutar",
    estado: "ok",
    objeto: "python plot.py --out Adjuntos/grafico.png",
    salida: "Guardado en C:\\Trabajo\\Vault\\Adjuntos\\informe.pdf\nlogo.png\nflecha.svg",
  };
  assert.deepEqual(previasDePaso(bash, VAULT, indice), [
    { ruta: "Adjuntos/grafico.png", tipo: "imagen" },
    { ruta: "Adjuntos/informe.pdf", tipo: "pdf" },
  ]);
});

test("páginas de un PDF", () => {
  assert.equal(paginasDePdf("1 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >> endobj"), 2);
  assert.equal(paginasDePdf("<< /Count 12 /Type /Pages >> << /Type/Pages /Count 3 >>"), 12);
  assert.equal(paginasDePdf("<< /Type /Page >> << /Type /Page /Parent 1 0 R >>"), 2);
  assert.equal(paginasDePdf("%PDF-1.7 stream comprimido"), null);
});

test("un texto largo o raro no traba la búsqueda de menciones", () => {
  for (const raro of ["[".repeat(100_000), "![".repeat(50_000), "[a](".repeat(25_000), "[a](<".repeat(20_000), "[a](x \"".repeat(15_000), `${"x".repeat(100_000)} logo.png`]) {
    const t0 = performance.now();
    mencionesEnTexto(raro);
    const ms = performance.now() - t0;
    assert.ok(ms < 50, `${ms.toFixed(1)} ms con ${raro.slice(0, 4)}…`);
  }
  // Lo que está más allá del tope no se mira; lo de antes, sí.
  const largo = `![](logo.png) ${"relleno ".repeat(5000)} ![](Adjuntos/grafico.png)`;
  assert.deepEqual(mencionesEnTexto(largo).map((m) => m.ref), ["logo.png"]);
});

test("contar las páginas de un PDF grande o raro tarda poco", () => {
  const MiB = 1024 * 1024;
  const raros = [
    "/Type /Pages ".repeat(Math.ceil((4 * MiB) / 13)),
    "/Count 1 ".repeat(Math.ceil((4 * MiB) / 9)),
    "<<".repeat(2 * MiB),
    `/Type /Pages${"a".repeat(4 * MiB)}`,
    `<< /Type /Pages /Count 7 >>${"x /Type /Page ".repeat(Math.ceil((4 * MiB) / 14))}`,
  ];
  for (const crudo of raros) {
    const t0 = performance.now();
    paginasDePdf(crudo);
    const ms = performance.now() - t0;
    assert.ok(ms < 400, `${ms.toFixed(0)} ms con ${crudo.slice(0, 14)}…`);
  }
  // El contenido de verdad sigue contándose bien, también entre diccionarios anidados.
  assert.equal(paginasDePdf(raros[4]), 7);
  assert.equal(paginasDePdf("<< /Type /Pages /Kids [<< /Type /Page >>] /Count 4 >>"), 4);
  assert.equal(paginasDePdf("<< /Type /Pages >> << /Count 9 >>"), null);
});
