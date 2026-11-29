// En «Actividad de la IA», la nota o el archivo de cada entrada se abre con un
// clic (`DEF-219`). Este test cubre la lógica pura de `lib/actividadEnlaces.ts`:
// qué archivo nombra una entrada, dónde está hoy (siguiendo los renombres y
// movimientos que el registro anotó después, y sus Deshacer), si sigue en el
// vault y qué tramo del efecto es su nombre.
//
//   node --test scripts/test-actividad-enlaces.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const texto = await readFile(fileURLToPath(new URL("../lib/actividadEnlaces.ts", import.meta.url)), "utf8");
const { outputText } = ts.transpileModule(texto, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const L = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

let n = 0;
const entrada = (datos) => ({ v: 1, id: `e${++n}`, momento: new Date(2026, 10, 29, 10, n).toISOString(), resultado: "hecho", efecto: "", ...datos });

test("archivoDeEntrada: el objetivo nota, el Deshacer de un borrar, y nada para lo demás", () => {
  assert.equal(L.archivoDeEntrada({ objetivo: { tipo: "nota", ruta: "Ideas/Plan.md" } }), "Ideas/Plan.md");
  assert.equal(L.archivoDeEntrada({ objetivo: { tipo: "nota", ruta: "archivo:docs/a.pdf" } }), "archivo:docs/a.pdf");
  assert.equal(
    L.archivoDeEntrada({ objetivo: { tipo: "papelera" }, deshacer: { tipo: "archivo_restaurar", clase: "nota", ruta: "Viejo.md", notas: ["Viejo.md"] } }),
    "Viejo.md",
  );
  // Borrar una carpeta no nombra un archivo.
  assert.equal(
    L.archivoDeEntrada({ objetivo: { tipo: "papelera" }, deshacer: { tipo: "archivo_restaurar", clase: "carpeta", ruta: "Viejos", notas: [] } }),
    null,
  );
  assert.equal(L.archivoDeEntrada({ objetivo: { tipo: "carpeta", ruta: "Ideas" } }), null);
  assert.equal(L.archivoDeEntrada({ objetivo: { tipo: "grafo" } }), null);
  assert.equal(L.archivoDeEntrada({ objetivo: { tipo: "calendario" } }), null);
  assert.equal(L.archivoDeEntrada({ objetivo: { tipo: "bandeja_personal" } }), null);
  assert.equal(L.archivoDeEntrada({}), null);
});

test("rutaVigente: sin cambios después, la misma ruta", () => {
  const abrir = entrada({ op: "abrir", objetivo: { tipo: "nota", ruta: "A.md" } });
  assert.equal(L.rutaVigente("A.md", [abrir], abrir.id), "A.md");
  // Una entrada que no está en el registro: la ruta tal cual.
  assert.equal(L.rutaVigente("A.md", [abrir], "otra"), "A.md");
});

test("rutaVigente: sigue un renombre y un mover posteriores, en orden", () => {
  const abrir = entrada({ op: "abrir", objetivo: { tipo: "nota", ruta: "A.md" } });
  const ren = entrada({
    op: "renombrar",
    objetivo: { tipo: "nota", ruta: "B.md" },
    deshacer: { tipo: "archivo_renombrar", clase: "nota", ruta: "B.md", rutaAntes: "A.md", nombre: "A" },
  });
  const mov = entrada({
    op: "mover",
    objetivo: { tipo: "nota", ruta: "X/B.md" },
    deshacer: { tipo: "archivo_mover", clase: "nota", ruta: "X/B.md", rutaAntes: "B.md", carpeta: null },
  });
  const todas = [abrir, ren, mov];
  assert.equal(L.rutaVigente("A.md", todas, abrir.id), "X/B.md");
  assert.equal(L.rutaVigente("B.md", todas, ren.id), "X/B.md");
  assert.equal(L.rutaVigente("X/B.md", todas, mov.id), "X/B.md");
  // Lo anterior a la entrada no cuenta.
  assert.equal(L.rutaVigente("X/B.md", todas, mov.id), "X/B.md");
});

test("rutaVigente: renombrar la carpeta que la contiene", () => {
  const abrir = entrada({ op: "abrir", objetivo: { tipo: "nota", ruta: "Ideas/Plan.md" } });
  const ren = entrada({
    op: "renombrar",
    objetivo: { tipo: "carpeta", ruta: "Proyectos" },
    deshacer: { tipo: "archivo_renombrar", clase: "carpeta", ruta: "Proyectos", rutaAntes: "Ideas", nombre: "Ideas" },
  });
  assert.equal(L.rutaVigente("Ideas/Plan.md", [abrir, ren], abrir.id), "Proyectos/Plan.md");
  // Una carpeta de nombre parecido no la arrastra.
  assert.equal(L.rutaVigente("Ideas2/Plan.md", [abrir, ren], abrir.id), "Ideas2/Plan.md");
  // Un archivo del visor también se mueve con su carpeta.
  assert.equal(L.rutaVigente("archivo:Ideas/a.pdf", [abrir, ren], abrir.id), "archivo:Proyectos/a.pdf");
});

test("rutaVigente: el Deshacer de un renombre la devuelve; un renombre que falló no cuenta", () => {
  const abrir = entrada({ op: "abrir", objetivo: { tipo: "nota", ruta: "A.md" } });
  const ren = entrada({
    op: "renombrar",
    objetivo: { tipo: "nota", ruta: "B.md" },
    deshacer: { tipo: "archivo_renombrar", clase: "nota", ruta: "B.md", rutaAntes: "A.md", nombre: "A" },
  });
  const desh = entrada({ op: "deshacer", ref: ren.id, efecto: "Volvió a llamarse «A»." });
  assert.equal(L.rutaVigente("A.md", [abrir, ren], abrir.id), "B.md");
  assert.equal(L.rutaVigente("A.md", [abrir, ren, desh], abrir.id), "A.md");
  assert.equal(L.rutaVigente("B.md", [abrir, ren, desh], ren.id), "A.md");

  const fallido = entrada({
    op: "renombrar",
    resultado: "fallo",
    deshacer: { tipo: "archivo_renombrar", clase: "nota", ruta: "C.md", rutaAntes: "A.md", nombre: "A" },
  });
  assert.equal(L.rutaVigente("A.md", [abrir, fallido], abrir.id), "A.md");
});

test("rutaVigente: la reparación de un renombre hecho por fuera también la sigue", () => {
  const abrir = entrada({ op: "abrir", objetivo: { tipo: "nota", ruta: "A.md" } });
  const rep = entrada({
    op: "reparar_renombre",
    objetivo: { tipo: "nota", ruta: "Z.md" },
    deshacer: { tipo: "archivo_reparar_renombre", ruta: "Z.md", rutaAntes: "A.md", notas: [] },
  });
  assert.equal(L.rutaVigente("A.md", [abrir, rep], abrir.id), "Z.md");
});

test("existe: notas por id, archivos del visor por ruta", () => {
  const notas = new Set(["A.md", "Lienzo.canvas"]);
  const otros = new Set(["docs/a.pdf"]);
  assert.equal(L.existe("A.md", notas, otros), true);
  assert.equal(L.existe("Lienzo.canvas", notas, otros), true);
  assert.equal(L.existe("B.md", notas, otros), false);
  assert.equal(L.existe("archivo:docs/a.pdf", notas, otros), true);
  assert.equal(L.existe("archivo:docs/b.pdf", notas, otros), false);
  // Una nota con el nombre de un archivo no lo hace existir.
  assert.equal(L.existe("docs/a.pdf", notas, otros), false);
});

test("partirEfecto: enlaza el primer «…» que nombra el archivo", () => {
  assert.deepEqual(L.partirEfecto("Abrió «Plan» en el panel 1, con el foco.", "Ideas/Plan.md"), {
    antes: "Abrió «",
    nombre: "Plan",
    despues: "» en el panel 1, con el foco.",
  });
  // Renombrar: la ruta conocida es la nueva, así que el nombre viejo no coincide.
  const ren = L.partirEfecto("Renombré «Viejo» a «Nuevo» (Nuevo.md). No había enlaces.", "Nuevo.md");
  assert.equal(ren.nombre, "Nuevo");
  assert.equal(ren.antes, "Renombré «Viejo» a «");
  // Borrar: el nombre, no el id del final.
  const borrar = L.partirEfecto("Mandé «Nota» a la papelera de Mycelium; se restaura con mycelium_papelera (accion «restaurar», id «X/Nota.md»).", "X/Nota.md");
  assert.equal(borrar.nombre, "Nota");
  assert.ok(borrar.despues.endsWith("«X/Nota.md»)."));
  // Un archivo del visor se nombra con su extensión.
  assert.equal(L.partirEfecto("Abrió «a.pdf» en el panel 2.", "archivo:docs/a.pdf").nombre, "a.pdf");
  // Nada lo nombra.
  assert.equal(L.partirEfecto("Hecho.", "A.md"), null);
  assert.equal(L.partirEfecto("Abrió «Otra» en el panel 1.", "A.md"), null);
});

test("textoDeEnlace: el título de una nota, el nombre entero de un archivo", () => {
  assert.equal(L.textoDeEnlace("Ideas/Plan.md"), "Plan");
  assert.equal(L.textoDeEnlace("Lienzo.canvas"), "Lienzo");
  assert.equal(L.textoDeEnlace("archivo:docs/a.pdf"), "a.pdf");
  assert.equal(L.textoDeEnlace("Sin extension"), "Sin extension");
  assert.deepEqual(L.nombresDe("Ideas/Plan.md"), ["Plan", "Plan.md", "Ideas/Plan.md"]);
});
