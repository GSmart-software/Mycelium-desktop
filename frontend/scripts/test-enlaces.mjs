// Test headless (sin navegador ni Tauri) del núcleo de auditoría y re-enlazado
// (`FUN-M-17` / `FUN-L-17`). `lib/enlaces.ts` es puro —sin imports—, así que se
// transpila en el momento y se importa vía data: URL, igual que
// `scripts/test-frontmatter.mjs`, `test-esporas.mjs` y `test-bases.mjs`.
//
//   node --test scripts/test-enlaces.mjs
//   node scripts/test-enlaces.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const rutaTs = fileURLToPath(new URL("../lib/enlaces.ts", import.meta.url));
const { outputText } = ts.transpileModule(await readFile(rutaTs, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
});
const {
  aplicarFormas,
  candidatasDe,
  compilarFormas,
  conDescartes,
  conFormas,
  diagnosticar,
  escribirLexico,
  leerLexico,
  cambiarDestinos,
  reescribirEnlacesMovidos,
  zonasProtegidas,
} = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

// ── Utilidades ────────────────────────────────────────────────────────────────

const LEXICO = {
  version: 1,
  destinos: {
    "HU/HU-009 Gestion de usuarios.md": {
      titulo: "HU-009 Gestion de usuarios",
      formas: ["HU-009", "HU009"],
    },
    "Guias/Guia de despliegue.md": {
      titulo: "Guia de despliegue",
      formas: ["Guia de despliegue"],
    },
  },
  descartadas: [{ forma: "Estado", motivo: "palabra común" }],
};

const aplicar = (texto, lexico = LEXICO) => aplicarFormas(texto, compilarFormas(lexico)).texto;

const NOTAS = [
  { id: "HU/HU-009 Gestion de usuarios.md", titulo: "HU-009 Gestion de usuarios" },
  { id: "Guias/Guia de despliegue.md", titulo: "Guia de despliegue" },
  { id: "Indice.md", titulo: "Indice" },
];

// ── Reescritura: los tres casos de la spec ────────────────────────────────────

/** Cambiar un destino por otro, sin distinguir mayúsculas: el caso simple de `cambiarDestinos`. */
const reescribirEnlaces = (texto, viejo, nuevo) =>
  viejo === nuevo
    ? { texto, cambios: 0 }
    : cambiarDestinos(texto, (d) => (d.toLowerCase() === viejo.toLowerCase() ? nuevo : null));

test("`HU-009` entre backticks pierde los backticks", () => {
  assert.equal(aplicar("Ver `HU-009` para el login."), "Ver [[HU-009]] para el login.");
});

test("HU-009 suelto en la prosa", () => {
  assert.equal(aplicar("Depende de HU-009 y poco más."), "Depende de [[HU-009]] y poco más.");
});

test("un enlace Markdown a una nota se convierte entero", () => {
  assert.equal(
    aplicar("Ver [HU-009](HU/HU-009 Gestion de usuarios.md) acá."),
    "Ver [[HU-009]] acá.",
  );
});

test("se convierten TODAS las apariciones, no solo la primera", () => {
  assert.equal(
    aplicar("HU-009 y otra vez HU-009 y `HU-009`."),
    "[[HU-009]] y otra vez [[HU-009]] y [[HU-009]].",
  );
});

test("sin distinguir mayúsculas, pero preservando el texto original", () => {
  assert.equal(aplicar("ver hu-009 acá"), "ver [[hu-009]] acá");
  assert.equal(aplicar("ver Hu-009 acá"), "ver [[Hu-009]] acá");
});

// ── Límites de palabra ────────────────────────────────────────────────────────

test("HU-0091 NO se toca: el límite de palabra lo protege", () => {
  assert.equal(aplicar("El caso HU-0091 es otro."), "El caso HU-0091 es otro.");
});

test("HU-009-B tampoco: el guion continúa la palabra", () => {
  assert.equal(aplicar("Ver HU-009-B."), "Ver HU-009-B.");
});

test("pegado a puntuación sí se convierte", () => {
  assert.equal(aplicar("Ver HU-009, y ya."), "Ver [[HU-009]], y ya.");
  assert.equal(aplicar("(HU-009)"), "([[HU-009]])");
});

// ── Zonas prohibidas ──────────────────────────────────────────────────────────

test("el frontmatter no se toca", () => {
  const texto = "---\ntitulo: HU-009\n---\n\nVer HU-009.";
  assert.equal(aplicar(texto), "---\ntitulo: HU-009\n---\n\nVer [[HU-009]].");
});

test("un bloque de código cercado no se toca", () => {
  const texto = "Antes HU-009.\n\n```js\nconst x = 'HU-009';\n```\n\nDespués HU-009.";
  const salida = aplicar(texto);
  assert.equal(salida.includes("const x = 'HU-009';"), true, "el código queda intacto");
  assert.equal(salida.split("[[HU-009]]").length - 1, 2, "solo las dos de fuera");
});

test("una valla con tildes largas y con ~~~ también protege", () => {
  assert.equal(aplicar("~~~\nHU-009\n~~~"), "~~~\nHU-009\n~~~");
  assert.equal(aplicar("````\nHU-009\n````"), "````\nHU-009\n````");
});

test("una valla sin cerrar protege hasta el final", () => {
  assert.equal(aplicar("```\nHU-009 y más"), "```\nHU-009 y más");
});

test("dentro de una URL no es una referencia", () => {
  assert.equal(
    aplicar("Ver https://ej.com/HU-009/x y también HU-009."),
    "Ver https://ej.com/HU-009/x y también [[HU-009]].",
  );
});

test("un enlace a algo que no es nota queda intacto", () => {
  assert.equal(aplicar("[HU-009](diagrama.png)"), "[HU-009](diagrama.png)");
  assert.equal(aplicar("[HU-009](https://ej.com)"), "[HU-009](https://ej.com)");
});

test("el alt de una imagen no se enlaza", () => {
  assert.equal(aplicar("![HU-009](foto.png)"), "![HU-009](foto.png)");
});

// ── Idempotencia y forma más larga ────────────────────────────────────────────

test("volver a aplicar no cambia nada", () => {
  const una = aplicar("Ver `HU-009` y HU-009.");
  assert.equal(aplicar(una), una);
});

test("un embed existente tampoco se toca", () => {
  assert.equal(aplicar("![[HU-009]]"), "![[HU-009]]");
});

test("gana la forma más larga", () => {
  const lexico = {
    version: 1,
    destinos: {
      "a.md": { titulo: "A", formas: ["HU"] },
      "b.md": { titulo: "B", formas: ["HU-009"] },
    },
    descartadas: [],
  };
  assert.equal(aplicar("Ver HU-009.", lexico), "Ver [[HU-009]].");
});

test("una forma de varias palabras funciona", () => {
  assert.equal(
    aplicar("El despliegue se describe en Guia de despliegue."),
    "El despliegue se describe en [[Guia de despliegue]].",
  );
});

// ── La regla de seguridad: solo se toca lo que está en el léxico ──────────────

test("una forma que NO está en el léxico no se toca, ni entre backticks", () => {
  assert.equal(
    aplicar("El identificador `XY-123` es código, y RF-012 tampoco está."),
    "El identificador `XY-123` es código, y RF-012 tampoco está.",
  );
});

// ── Finales de línea ──────────────────────────────────────────────────────────

test("un archivo con CRLF conserva sus finales de línea", () => {
  const salida = aplicar("Ver HU-009.\r\nY otra línea.\r\n");
  assert.equal(salida, "Ver [[HU-009]].\r\nY otra línea.\r\n");
});

test("el frontmatter con CRLF también se detecta", () => {
  const texto = "---\r\ntitulo: HU-009\r\n---\r\n\r\nVer HU-009.";
  assert.equal(aplicar(texto).includes("titulo: HU-009"), true);
});

// ── El informe de reemplazos ──────────────────────────────────────────────────

test("cada reemplazo dice qué había antes y a dónde apunta", () => {
  const r = aplicarFormas("Ver `HU-009`.", compilarFormas(LEXICO));
  assert.equal(r.reemplazos.length, 1);
  assert.deepEqual(r.reemplazos[0], {
    antes: "`HU-009`",
    despues: "[[HU-009]]",
    forma: "HU-009",
    destino: "HU/HU-009 Gestion de usuarios.md",
  });
});

// ── Zonas protegidas, directamente ────────────────────────────────────────────

test("zonasProtegidas cubre frontmatter, código, wikilink y URL", () => {
  const texto = "---\na: 1\n---\ntexto [[x]] https://e.com\n```\ncode\n```\n";
  const zonas = zonasProtegidas(texto);
  assert.equal(zonas.length >= 4, true);
});

// ── Auditoría: NO modifica, y descubre ────────────────────────────────────────

const DOCS = [
  {
    id: "Indice.md",
    titulo: "Indice",
    texto: [
      "# Indice",
      "",
      "Ver `HU-009` para el login, y otra vez `HU-009`.",
      "El despliegue está en Guia de despliegue.",
      "También [HU-009](HU/HU-009 Gestion de usuarios.md).",
      "",
      "```js",
      "const RF_012 = 1;",
      "```",
      "",
      "Y un `RF-012` suelto.",
    ].join("\n"),
  },
  {
    id: "Notas.md",
    titulo: "Notas",
    texto: "Depende de HU-009 y de `RF-012`. Estado: abierto.",
  },
];

test("auditar NO modifica ni un byte de ningún documento", () => {
  const copia = DOCS.map((d) => ({ ...d }));
  const antes = JSON.stringify(copia);
  candidatasDe(copia, NOTAS, { version: 1, destinos: {}, descartadas: [] });
  assert.equal(
    JSON.stringify(copia),
    antes,
    "es la garantía que sostiene toda la separación auditoría/enlazado",
  );
});

test("descubre las formas y cuenta apariciones y documentos", () => {
  const c = candidatasDe(DOCS, NOTAS, { version: 1, destinos: {}, descartadas: [] });
  const hu = c.find((x) => x.forma.toLowerCase() === "hu-009");
  assert.equal(hu.apariciones, 4, "3 en Indice (2 backticks + 1 enlace) y 1 en Notas");
  assert.equal(hu.documentos, 2);
  assert.equal(hu.destino, "HU/HU-009 Gestion de usuarios.md");
});

test("el destino se deduce de un título que EMPIEZA por la forma", () => {
  const c = candidatasDe(
    [{ id: "x.md", titulo: "X", texto: "Ver `HU-009`." }],
    NOTAS,
    { version: 1, destinos: {}, descartadas: [] },
  );
  assert.equal(c[0].destino, "HU/HU-009 Gestion de usuarios.md");
});

test("una forma sin destino se propone igual, para poder asignarlo a mano", () => {
  const c = candidatasDe(DOCS, NOTAS, { version: 1, destinos: {}, descartadas: [] });
  const rf = c.find((x) => x.forma.toLowerCase() === "rf-012");
  assert.equal(rf !== undefined, true);
  assert.equal(rf.destino, null);
});

test("lo que está dentro de un bloque de código no se propone", () => {
  const c = candidatasDe(
    [{ id: "x.md", titulo: "X", texto: "```\nAAA-111\n```\n" }],
    NOTAS,
    { version: 1, destinos: {}, descartadas: [] },
  );
  assert.equal(c.some((x) => x.forma === "AAA-111"), false);
});

test("un título nombrado en la prosa se propone", () => {
  const c = candidatasDe(DOCS, NOTAS, { version: 1, destinos: {}, descartadas: [] });
  const g = c.find((x) => x.forma === "Guia de despliegue");
  assert.equal(g !== undefined, true);
  assert.equal(g.destino, "Guias/Guia de despliegue.md");
});

test("una nota no se propone a sí misma", () => {
  const c = candidatasDe(
    [{ id: "Indice.md", titulo: "Indice", texto: "Soy `Indice` y me nombro." }],
    NOTAS,
    { version: 1, destinos: {}, descartadas: [] },
  );
  assert.equal(c.some((x) => x.forma.toLowerCase() === "indice"), false);
});

test("volver a auditar NO vuelve a proponer lo ya descartado ni lo ya registrado", () => {
  const c = candidatasDe(DOCS, NOTAS, LEXICO);
  assert.equal(c.some((x) => x.forma.toLowerCase() === "hu-009"), false, "ya está en el léxico");
  assert.equal(c.some((x) => x.forma === "Estado"), false, "ya se descartó");
  assert.equal(c.some((x) => x.forma.toLowerCase() === "rf-012"), true, "esta sigue abierta");
});

test("primero las que apuntan a una nota real, después por apariciones", () => {
  const c = candidatasDe(DOCS, NOTAS, { version: 1, destinos: {}, descartadas: [] });
  const conDestino = c.filter((x) => x.destino !== null);
  const sinDestino = c.filter((x) => x.destino === null);
  assert.equal(
    c.slice(0, conDestino.length).every((x) => x.destino !== null),
    true,
    "sobre un vault técnico, ordenar solo por apariciones deja arriba puro backtick de código",
  );
  for (const grupo of [conDestino, sinDestino]) {
    for (let i = 1; i < grupo.length; i++) {
      assert.equal(grupo[i - 1].apariciones >= grupo[i].apariciones, true);
    }
  }
});

test("el ruido evidente se descarta, pero NUNCA si apunta a una nota", () => {
  const docs = [{ id: "x.md", titulo: "X", texto: "Con `---`, `.md`, `1.2.0` y `f(x)`." }];
  const c = candidatasDe(docs, NOTAS, { version: 1, destinos: {}, descartadas: [] });
  assert.deepEqual(c.map((x) => x.forma), [], "todo eso es sintaxis, no referencias");

  // La misma forma, pero existiendo una nota que se llama así: sobrevive.
  const conNota = candidatasDe(docs, [...NOTAS, { id: ".md", titulo: ".md" }], {
    version: 1,
    destinos: {},
    descartadas: [],
  });
  assert.equal(conNota.some((x) => x.forma === ".md"), true);
});

test("un prefijo de dos letras no basta para deducir un destino", () => {
  const c = candidatasDe(
    [{ id: "x.md", titulo: "X", texto: "Ver `HU` por ahí." }],
    NOTAS,
    { version: 1, destinos: {}, descartadas: [] },
  );
  const hu = c.find((x) => x.forma === "HU");
  assert.equal(hu === undefined || hu.destino === null, true);
});

test("cada candidata trae un ejemplo real donde aparece", () => {
  const c = candidatasDe(DOCS, NOTAS, { version: 1, destinos: {}, descartadas: [] });
  assert.equal(c[0].ejemplo.length > 0, true);
});

// ── Diagnóstico ───────────────────────────────────────────────────────────────

test("el diagnóstico dice lo útil, no «todo huérfano»", () => {
  const c = candidatasDe(DOCS, NOTAS, { version: 1, destinos: {}, descartadas: [] });
  const d = diagnosticar(DOCS, c);
  assert.equal(d.documentos, 2);
  assert.equal(d.sinEnlaces, 2, "ninguno tiene wikilinks todavía");
  assert.equal(d.wikilinks, 0);
  assert.equal(d.apariciones > 0, true);
});

// ── Léxico ────────────────────────────────────────────────────────────────────

test("el léxico va y vuelve de JSON", () => {
  assert.deepEqual(leerLexico(escribirLexico(LEXICO)), LEXICO);
});

test("un léxico ausente o corrupto no tumba la auditoría", () => {
  assert.deepEqual(leerLexico(null), { version: 1, destinos: {}, descartadas: [] });
  assert.deepEqual(leerLexico("{no es json"), { version: 1, destinos: {}, descartadas: [] });
});

test("conFormas agrega sin duplicar y sin mutar el original", () => {
  const antes = JSON.stringify(LEXICO);
  const nuevo = conFormas(LEXICO, [
    { forma: "HU 009", destino: "HU/HU-009 Gestion de usuarios.md", titulo: "HU-009 Gestion de usuarios" },
    { forma: "hu-009", destino: "HU/HU-009 Gestion de usuarios.md", titulo: "HU-009 Gestion de usuarios" },
  ]);
  assert.deepEqual(nuevo.destinos["HU/HU-009 Gestion de usuarios.md"].formas, [
    "HU-009",
    "HU009",
    "HU 009",
  ]);
  assert.equal(JSON.stringify(LEXICO), antes, "el original no se toca");
});

test("conDescartes no duplica", () => {
  const nuevo = conDescartes(LEXICO, [
    { forma: "estado", motivo: "otra vez" },
    { forma: "Nuevo", motivo: "x" },
  ]);
  assert.equal(nuevo.descartadas.length, 2);
});

// ── Reescritura al renombrar (FUN-M-08) ───────────────────────────────────────

test("reescribe el enlace simple", () => {
  const r = reescribirEnlaces("ver [[Nota vieja]] acá", "Nota vieja", "Nota nueva");
  assert.equal(r.texto, "ver [[Nota nueva]] acá");
  assert.equal(r.cambios, 1);
});

test("conserva el alias, el embed y el ancla", () => {
  const t = "[[Vieja|como la llamo]] y ![[Vieja]] y [[Vieja#Sección]] y [[Vieja^bloque]]";
  const r = reescribirEnlaces(t, "Vieja", "Nueva");
  assert.equal(
    r.texto,
    "[[Nueva|como la llamo]] y ![[Nueva]] y [[Nueva#Sección]] y [[Nueva^bloque]]",
  );
  assert.equal(r.cambios, 4);
});

test("el ancla y el alias juntos se conservan en orden", () => {
  const r = reescribirEnlaces("[[Vieja#Uno|alias]]", "Vieja", "Nueva");
  assert.equal(r.texto, "[[Nueva#Uno|alias]]");
});

test("no distingue mayúsculas, como la resolución de wikilinks", () => {
  const r = reescribirEnlaces("[[mi NOTA]]", "Mi Nota", "Otra");
  assert.equal(r.texto, "[[Otra]]");
});

test("no toca enlaces a otras notas", () => {
  const t = "[[Vieja]] y [[Viejaza]] y [[Otra]]";
  const r = reescribirEnlaces(t, "Vieja", "Nueva");
  assert.equal(r.texto, "[[Nueva]] y [[Viejaza]] y [[Otra]]");
  assert.equal(r.cambios, 1);
});

test("no toca lo que está dentro de un bloque de código", () => {
  const t = "[[Vieja]]\n\n```md\n[[Vieja]]\n```\n\n[[Vieja]]";
  const r = reescribirEnlaces(t, "Vieja", "Nueva");
  assert.equal(r.cambios, 2);
  assert.ok(r.texto.includes("```md\n[[Vieja]]\n```"));
});

test("sí reescribe dentro del frontmatter: una propiedad puede enlazar", () => {
  const t = "---\nrelacionada: [[Vieja]]\n---\n\ncuerpo";
  const r = reescribirEnlaces(t, "Vieja", "Nueva");
  assert.equal(r.texto, "---\nrelacionada: [[Nueva]]\n---\n\ncuerpo");
});

test("respeta el espaciado interno del destino", () => {
  const r = reescribirEnlaces("[[ Vieja ]]", "Vieja", "Nueva");
  assert.equal(r.texto, "[[ Nueva ]]");
});

test("renombrar al mismo nombre no cambia nada", () => {
  const r = reescribirEnlaces("[[Vieja]]", "Vieja", "Vieja");
  assert.equal(r.cambios, 0);
});

test("es idempotente: aplicarlo dos veces no cambia más", () => {
  const uno = reescribirEnlaces("[[Vieja]] [[Vieja]]", "Vieja", "Nueva");
  const dos = reescribirEnlaces(uno.texto, "Vieja", "Nueva");
  assert.equal(dos.cambios, 0);
  assert.equal(dos.texto, uno.texto);
});

// ── DEF-045: el alias de una tabla lleva la barra escapada ────────────────────
// La regla canonica vive en `lib/wikilinks.ts`; `lib/enlaces.ts` la lleva
// copiada porque es puro y sin imports, asi que estos tests son lo que impide
// que diverjan.

const ESC_ALIAS = String.fromCharCode(92) + "|";

test("renombrar alcanza a un enlace con la barra escapada (DEF-045)", () => {
  const r = reescribirEnlaces("ver [[Vieja" + ESC_ALIAS + "el alias]]", "Vieja", "Nueva");
  assert.equal(r.cambios, 1);
  assert.equal(r.texto, "ver [[Nueva" + ESC_ALIAS + "el alias]]");
});

test("al renombrar se CONSERVA el escape: quitarlo rompe la tabla", () => {
  const r = reescribirEnlaces("| [[Vieja" + ESC_ALIAS + "alias]] |", "Vieja", "Nueva");
  assert.ok(
    r.texto.includes(ESC_ALIAS),
    "sin la barra invertida la fila se partiria donde no debe",
  );
});

test("con la barra escapada tambien se conserva el ancla de seccion", () => {
  const r = reescribirEnlaces("[[Vieja#Parte" + ESC_ALIAS + "alias]]", "Vieja", "Nueva");
  assert.equal(r.texto, "[[Nueva#Parte" + ESC_ALIAS + "alias]]");
});

test("las dos formas del alias se renombran igual", () => {
  const normal = reescribirEnlaces("[[Vieja|a]]", "Vieja", "Nueva");
  const escapado = reescribirEnlaces("[[Vieja" + ESC_ALIAS + "a]]", "Vieja", "Nueva");
  assert.equal(normal.cambios, escapado.cambios);
});

// ── Reescritura al renombrar o mover, con pistas de carpeta (FUN-L-09) ────────

const cambio = (c) => ({ tituloViejo: "Plan", tituloNuevo: "Plan", carpetaVieja: "Área/Proyectos", carpetaNueva: "Área/Proyectos", extension: ".md", ...c });

test("renombrar: por título y con pista, conservando la pista", () => {
  const t = "[[Plan]] y [[Proyectos/Plan|el plan]] y ![[Área/Proyectos/Plan#Uno]] y [[Plan.md]]";
  const r = reescribirEnlacesMovidos(t, [cambio({ tituloNuevo: "Plan 2026" })]);
  assert.equal(r.texto, "[[Plan 2026]] y [[Proyectos/Plan 2026|el plan]] y ![[Área/Proyectos/Plan 2026#Uno]] y [[Plan 2026.md]]");
  assert.equal(r.cambios, 4);
});

test("mover: el enlace por título no se toca; el de pista pasa a la ruta completa nueva", () => {
  const t = "[[Plan]] · [[proyectos/plan]] · [[Otra/Plan]] · [[Plan|alias]]";
  const r = reescribirEnlacesMovidos(t, [cambio({ carpetaNueva: "Archivo/2026" })]);
  assert.equal(r.texto, "[[Plan]] · [[Archivo/2026/Plan]] · [[Otra/Plan]] · [[Plan|alias]]");
  assert.equal(r.cambios, 1);
});

test("mover a la raíz deja el título solo; mover y renombrar cambia las dos cosas", () => {
  assert.equal(reescribirEnlacesMovidos("[[Proyectos/Plan]]", [cambio({ carpetaNueva: "" })]).texto, "[[Plan]]");
  const r = reescribirEnlacesMovidos("[[Plan]] [[Proyectos/Plan]]", [cambio({ carpetaNueva: "X", tituloNuevo: "Hoja" })]);
  assert.equal(r.texto, "[[Hoja]] [[X/Hoja]]");
});

test("una carpeta movida repara a cada uno de sus archivos, y respeta la extensión escrita", () => {
  const cambios = [
    cambio({ tituloViejo: "A", tituloNuevo: "A", carpetaVieja: "Viejo", carpetaNueva: "Nuevo" }),
    cambio({ tituloViejo: "Dibujo", tituloNuevo: "Dibujo", carpetaVieja: "Viejo/Sub", carpetaNueva: "Nuevo/Sub", extension: ".excalidraw" }),
  ];
  const r = reescribirEnlacesMovidos("[[Viejo/A]] ![[Sub/Dibujo.excalidraw]] [[Dibujo]]\n```\n[[Viejo/A]]\n```", cambios);
  assert.equal(r.texto, "[[Nuevo/A]] ![[Nuevo/Sub/Dibujo.excalidraw]] [[Dibujo]]\n```\n[[Viejo/A]]\n```");
  assert.equal(r.cambios, 2);
});

test("sin cambio real no se toca nada", () => {
  const r = reescribirEnlacesMovidos("[[Plan]] [[Proyectos/Plan]]", [cambio({})]);
  assert.equal(r.cambios, 0);
});
