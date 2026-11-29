// El dibujante de los mods del panel de Claude (`FUN-XL-06`, spec § 10.1): los
// árboles reales que mandan los mods (`fixtures/mods/`, capturados en la prueba
// del 2026-11-28) se traducen sin nodos desconocidos, con las medidas en
// columnas y los colores de la tabla; y cada color de la tabla se lee en
// ≥ 4,5:1 sobre el fondo de la franja y del panel en todos los temas, claro y
// oscuro (resolviendo `styles/tokens.css` como lo haría el navegador).
//
//   node --test scripts/test-mods-dibujo.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const aUrl = (codigo) => `data:text/javascript,${encodeURIComponent(codigo)}`;
const leer = (ruta) => readFile(fileURLToPath(new URL(ruta, import.meta.url)), "utf8");

async function fuente(ruta, mapa = {}) {
  let { outputText } = ts.transpileModule(await leer(ruta), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  for (const [especificador, url] of Object.entries(mapa)) outputText = outputText.split(`"${especificador}"`).join(`"${url}"`);
  return aUrl(outputText);
}

const coloresUrl = await fuente("../components/claude/mods/colores.ts");
const C = await import(coloresUrl);
const T = await import(await fuente("../components/claude/mods/traducir.ts", { "./colores": coloresUrl }));
const A = await import(await fuente("../components/claude/mods/abrir.ts"));
const P = await import(await fuente("../components/claude/mods/pulsar.ts"));
const K = await import(await fuente("../components/claude/mods/teclas.ts"));
const fixture = async (n) => JSON.parse(await leer(`./fixtures/mods/${n}.json`));

/** Recorre los nodos traducidos. */
function recorrer(nodos, fn) {
  for (const n of nodos) {
    fn(n);
    if (n.hijos) recorrer(n.hijos, fn);
  }
}

/** Un HTML mínimo, para ver que el árbol se dibuja entero (y para mirarlo a mano). */
function html(nodos) {
  const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const estilo = (e) => Object.entries(e).map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}:${v}`).join(";");
  return nodos
    .map((n) => {
      switch (n.k) {
        case "texto":
          return esc(n.texto);
        case "caja":
          return `<span class="caja" style="${estilo(n.estilo)}">${html(n.hijos)}</span>`;
        case "letra":
          return `<span class="letra${n.corta ? " corta" : ""}" style="${estilo(n.estilo)}">${html(n.hijos)}</span>`;
        case "boton":
          return `<button disabled title="Se pulsa en la terminal cruda">${html(n.hijos)}</button>`;
        default:
          return "";
      }
    })
    .join("");
}

test("la franja real se traduce entera: sin desconocidos, botones con su mod y su key, anchos en columnas", async () => {
  const ev = await fixture("banda-120col");
  for (const f of ev.filas) {
    const nodos = T.traducir(f.arbol, f.mod);
    assert.deepEqual(T.desconocidos(nodos), [], `desconocidos en ${f.mod}`);
    const botones = [];
    const anchos = [];
    recorrer(nodos, (n) => {
      if (n.k === "boton") botones.push(n);
      if (n.k === "caja" && n.estilo.width) anchos.push(n.estilo);
    });
    assert.ok(botones.length > 0, `${f.mod} tiene botones`);
    for (const b of botones) {
      assert.equal(b.mod, f.mod);
      assert.ok(b.clave, "cada botón conserva su key");
      assert.ok(b.hijos.length > 0, "un botón dibuja sus hijos o su etiqueta");
    }
    for (const e of anchos) {
      assert.match(e.width, /^\d+ch$/);
      assert.equal(e.maxWidth, "100%");
    }
    const h = html(nodos);
    assert.ok(h.length > 200 && !h.includes("[object"), `${f.mod} se dibuja`);
  }
  // `engine` no dibuja nada.
  assert.deepEqual(T.traducir({ type: "engine", ref: 2 }, "x"), []);
});

test("los paneles reales: textos con su color de la tabla, negrita, tenue y truncado", async () => {
  for (const n of ["panel-progreso", "panel-mods-config", "panel-mods-tablero"]) {
    const ev = await fixture(n);
    const nodos = T.traducir(ev.arbol, ev.mod);
    assert.deepEqual(T.desconocidos(nodos), [], `desconocidos en ${n}`);
    const colores = new Set(Object.values(C.COLORES_MODS));
    recorrer(nodos, (x) => {
      if ((x.k === "letra" || x.k === "boton") && x.estilo.color) assert.ok(colores.has(x.estilo.color), `color fuera de la tabla: ${x.estilo.color}`);
    });
  }
  const progreso = T.traducir((await fixture("panel-progreso")).arbol, "progreso");
  let negrita = false;
  let corta = false;
  let tenue = false;
  recorrer(progreso, (x) => {
    if (x.k === "letra" && x.estilo.fontWeight === 700) negrita = true;
    if (x.k === "letra" && x.corta) corta = true;
    if (x.k === "letra" && x.estilo.color === C.TENUE) tenue = true;
  });
  assert.ok(negrita && corta && tenue);
  // `paddingX` en columnas, `marginTop` en líneas.
  const raiz = progreso[0];
  assert.equal(raiz.estilo.paddingLeft, "1ch");
  assert.equal(raiz.estilo.flexDirection, "column");
  assert.equal(T.estiloCaja({ marginTop: 1 }).marginTop, "calc(1 * var(--mods-linea))");
  assert.equal(T.estiloCaja({ gap: "md" }).columnGap, "2ch");
});

test("lo que la pestaña no sabe mostrar queda como aviso, y los colores raros van con la tinta", () => {
  const nodos = T.traducir({ type: "Box", children: [{ type: "Client", props: {} }, { type: "Raster" }, "hola"] }, "m");
  assert.deepEqual(T.desconocidos(nodos).sort(), ["Client", "Raster"]);
  assert.equal(C.colorMod("#ff00ff"), C.TINTA);
  assert.equal(C.colorMod("ansi256(200)"), C.TINTA);
  assert.equal(C.colorMod(undefined), C.TINTA);
  assert.equal(C.colorMod("cyan"), C.COLORES_MODS.cyan);
  // Un botón sin hijos dibuja su etiqueta; uno sin `press` es del mod del árbol.
  const [b] = T.traducir({ type: "Button", props: { key: "k", label: "[ Abrir ]", hotkey: "a" } }, "m");
  assert.equal(b.mod, "m");
  assert.equal(b.atajo, "a");
  assert.deepEqual(b.hijos, [{ k: "texto", texto: "[ Abrir ]" }]);
});

test("Abrir un panel: el comando visto, el único del mod, o se explica", () => {
  const comandos = [
    { nombre: "progreso", origen: "plugin", mod: "progreso" },
    { nombre: "mods-config", origen: "plugin", mod: "mods-config" },
    { nombre: "mods-tablero", origen: "plugin", mod: "mods-config" },
    { nombre: "help", origen: "servicio" },
  ];
  assert.deepEqual(A.comoAbrir({ mod: "progreso", comando: { nombre: "progreso", argumentos: "tablero" } }, comandos), {
    tipo: "comando",
    nombre: "progreso",
    argumentos: "tablero",
  });
  assert.deepEqual(A.comoAbrir({ mod: "progreso" }, comandos), { tipo: "comando", nombre: "progreso" });
  assert.deepEqual(A.comoAbrir({ mod: "mods-config" }, comandos), { tipo: "varios", nombres: ["mods-config", "mods-tablero"] });
  assert.deepEqual(A.comoAbrir({ mod: "otro" }, comandos), { tipo: "ninguno" });
  assert.equal(A.textoComando("progreso", "tablero"), "/progreso tablero");
});

// ── Contraste: los tokens resueltos como en el navegador ────────────────────

/** Los bloques de `tokens.css` (sin `@media`): selector y declaraciones. */
function bloques(css) {
  const sin = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const r = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  let orden = 0;
  while ((m = re.exec(sin))) {
    const sel = m[1].trim();
    if (sel.startsWith("@")) continue;
    const decl = {};
    for (const d of m[2].split(";")) {
      const i = d.indexOf(":");
      if (i < 0) continue;
      const k = d.slice(0, i).trim();
      if (k.startsWith("--")) decl[k] = d.slice(i + 1).trim();
    }
    for (const s of sel.split(",")) r.push({ sel: s.trim(), decl, orden: orden++ });
  }
  return r;
}

function aplica(sel, tema, oscuro) {
  if (sel === ":root") return true;
  const partes = sel.match(/:root|:not\(\[data-dark='true'\]\)|\[data-theme='[^']+'\]|\[data-dark='true'\]/g);
  if (!partes || partes.join("") !== sel.replace(/\s/g, "")) return false;
  for (const p of partes) {
    if (p === ":root") continue;
    if (p === ":not([data-dark='true'])" && oscuro) return false;
    if (p === "[data-dark='true']" && !oscuro) return false;
    const t = p.match(/\[data-theme='([^']+)'\]/);
    if (t && t[1] !== tema) return false;
  }
  return true;
}

function variables(lista, tema, oscuro) {
  const usados = lista
    .filter((b) => aplica(b.sel, tema, oscuro))
    .map((b) => ({ ...b, esp: (b.sel.match(/\[|:root/g) ?? []).length }))
    .sort((a, b) => a.esp - b.esp || a.orden - b.orden);
  const v = {};
  for (const b of usados) Object.assign(v, b.decl);
  return v;
}

/** Un color CSS a [r, g, b] (0–255), resolviendo `var()` y `color-mix(in srgb, …)`. */
function color(expr, vars, prof = 0) {
  if (prof > 30) throw new Error(`demasiado hondo: ${expr}`);
  expr = expr.trim();
  const v = expr.match(/^var\((--[\w-]+)\)$/);
  if (v) return color(vars[v[1]] ?? (() => { throw new Error(`falta ${v[1]}`); })(), vars, prof + 1);
  if (expr.startsWith("#")) {
    let h = expr.slice(1);
    if (h.length === 3) h = [...h].map((c) => c + c).join("");
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  const rgb = expr.match(/^rgba?\(([^)]*)\)$/);
  if (rgb) return rgb[1].split(/[ ,/]+/).slice(0, 3).map(Number);
  const mix = expr.match(/^color-mix\(in srgb,(.*)\)$/);
  if (mix) {
    const args = partir(mix[1]);
    const [a, pa] = conPorcentaje(args[0], vars);
    const [b, pb] = conPorcentaje(args[1], vars);
    const p1 = pa ?? (pb !== undefined ? 100 - pb : 50);
    const ca = color(a, vars, prof + 1);
    const cb = color(b, vars, prof + 1);
    return ca.map((x, i) => (x * p1 + cb[i] * (100 - p1)) / 100);
  }
  throw new Error(`color no entendido: ${expr}`);
}

function partir(s) {
  const r = [];
  let prof = 0;
  let actual = "";
  for (const c of s) {
    if (c === "(") prof++;
    if (c === ")") prof--;
    if (c === "," && prof === 0) {
      r.push(actual);
      actual = "";
    } else actual += c;
  }
  r.push(actual);
  return r.map((x) => x.trim());
}

function conPorcentaje(arg, vars) {
  const m = arg.match(/^(.*?)\s+(var\(--[\w-]+\)|[\d.]+%)$/);
  if (!m) return [arg, undefined];
  let p = m[2];
  if (p.startsWith("var(")) p = vars[p.slice(4, -1)];
  return [m[1], parseFloat(p)];
}

const lum = ([r, g, b]) => {
  const c = (x) => {
    x /= 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
};
const contraste = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

test("cada color de la tabla se lee en ≥ 4,5:1 sobre la franja y el panel, en todos los temas y modos", async () => {
  const lista = bloques(await leer("../styles/tokens.css"));
  const temas = [...new Set(lista.map((b) => b.sel.match(/data-theme='([^']+)'/)?.[1]).filter(Boolean))];
  assert.ok(temas.length >= 5, `temas: ${temas}`);
  const usados = [...new Set([...Object.values(C.COLORES_MODS), C.TENUE, C.TINTA])];
  const peores = [];
  for (const tema of temas) {
    for (const oscuro of [false, true]) {
      const vars = variables(lista, tema, oscuro);
      for (const fondo of ["var(--mic-bg-surface)", "var(--mic-bg-canvas)"]) {
        const f = color(fondo, vars);
        for (const c of usados) {
          const r = contraste(color(c, vars), f);
          if (r < 4.5) peores.push(`${tema} ${oscuro ? "oscuro" : "claro"} ${fondo}: ${c} → ${r.toFixed(2)}`);
        }
      }
    }
  }
  assert.deepEqual(peores, []);
});

test("la clave de un botón es su dirección: key, o label, o su único texto", () => {
  const [b1] = T.traducir({ type: "Button", props: { key: "k", label: "Abrir" } }, "m");
  const [b2] = T.traducir({ type: "Button", props: { label: "Abrir" } }, "m");
  const [b3] = T.traducir({ type: "Button", children: ["Sí"] }, "m");
  assert.deepEqual([b1.clave, b2.clave, b3.clave], ["k", "Abrir", "Sí"]);
});

test("pulsar: qué se reintenta y qué se le dice a la persona", () => {
  for (const e of ["sin_acuse", "ocupado", "sin_respuesta", "fallo: no handler"]) assert.equal(P.debeReintentar(e), true, e);
  for (const e of [undefined, "no_esta", "no_a_la_vista", "sin_atajo", "envio: x"]) assert.equal(P.debeReintentar(e), false, String(e));
  assert.match(P.mensajePulsar("sin_acuse"), /diálogo abierto.*terminal cruda/);
  assert.match(P.mensajePulsar("sin_atajo"), /keybindings\.json/);
  assert.match(P.mensajePulsar("no_a_la_vista"), /ábrelo/);
  assert.match(P.mensajePulsar("raro"), /raro/);
  // Español neutro, sin voseo.
  for (const e of ["sin_acuse", "no_esta", "no_a_la_vista", "sin_atajo", "ocupado", "fallo", "sin_respuesta", "envio", ""])
    assert.doesNotMatch(P.mensajePulsar(e), /(respondelo|abrilo|esperá|pulsá|devolvelo)/i);
});

test("teclas: cada hotkey del panel real de mods-config lleva a su botón (sin teclas crudas)", async () => {
  const ev = await fixture("panel-mods-config");
  const teclas = K.teclasDelDibujo(T.traducir(ev.arbol, ev.mod, { rigido: true }));
  // Las del mod: m cambia lo que se edita, 1–9 (y 0) eligen un elemento, x cierra, p el tablero.
  for (const t of ["m", "1", "2", "9", "x", "p"]) assert.ok(teclas.has(t), `falta la tecla ${t}`);
  assert.equal(teclas.get("m").clave, "editando");
  assert.equal(teclas.get("x").clave, "cerrar");
  assert.match(teclas.get("1").clave, /^elegir-/);
  for (const t of teclas.values()) {
    assert.equal(t.mod, "mods-config");
    assert.match(t.tecla, /^[0-9a-z]$/);
  }
  assert.match(K.resumenTeclas(teclas.keys()), /^1–9, (0, )?m/);
});

test("teclas: empates como en la terminal, y qué evento es una hotkey", () => {
  const boton = (mod, key, hotkey) => ({ type: "Button", props: { key, hotkey }, press: { mod } });
  const mismo = K.teclasDelDibujo(T.traducir([boton("a", "uno", "q"), boton("a", "dos", "q")], "a"));
  assert.equal(mismo.get("q").clave, "dos", "del mismo mod gana el último");
  const otros = K.teclasDelDibujo(T.traducir([boton("a", "uno", "q"), boton("b", "dos", "q"), boton("a", "tres", "q")], "a"));
  assert.equal(otros.has("q"), false, "de dos mods, ninguno");
  const mal = K.teclasDelDibujo(T.traducir([boton("a", "uno", "Enter"), boton("a", "dos", "ab")], "a"));
  assert.equal(mal.size, 0);
  const ev = (key, m = {}) => ({ key, ctrlKey: false, altKey: false, metaKey: false, ...m });
  assert.equal(K.teclaDeEvento(ev("t")), "t");
  assert.equal(K.teclaDeEvento(ev("T")), "t", "Shift+T es t, como en el motor");
  assert.equal(K.teclaDeEvento(ev("7")), "7");
  for (const e of [ev("t", { ctrlKey: true }), ev("t", { altKey: true }), ev("Enter"), ev("ArrowUp"), ev(" "), ev("ñ"), ev("!")])
    assert.equal(K.teclaDeEvento(e), null, e.key);
  assert.equal(K.resumenTeclas(["3", "1", "2", "0", "x", "t"]), "1–3, 0, x, t");
  assert.equal(K.resumenTeclas(["1", "5"]), "1, 5");
  assert.equal(K.resumenTeclas([]), "");
});

/** Las declaraciones de una regla de `Mods.module.css` (la primera con ese selector exacto). */
function regla(css, selector) {
  css = css.replace(/\r\n/g, "\n");
  // El selector empieza su línea y no sigue a otro de la misma regla (sin «,» antes).
  const buscado = `\n${selector} {\n`;
  let i = -1;
  for (let j = css.indexOf(buscado); j >= 0; j = css.indexOf(buscado, j + 1)) {
    if (css[j - 1] !== ",") {
      i = j;
      break;
    }
  }
  assert.ok(i >= 0, `falta la regla ${selector}`);
  return css.slice(css.indexOf("{", i) + 1, css.indexOf("}", i));
}

test("un panel conserva la disposición de la terminal: no encoge cajas ni corta palabras, se desplaza a lo ancho", async () => {
  for (const n of ["panel-mods-config", "panel-progreso", "panel-mods-tablero"]) {
    const ev = await fixture(n);
    assert.ok(ev.columnas > 0, `${n} trae el ancho de su terminal`);
    const rigido = T.traducir(ev.arbol, ev.mod, { rigido: true });
    const suelto = T.traducir(ev.arbol, ev.mod);
    assert.deepEqual(T.desconocidos(rigido), []);
    // En el panel, las cajas con ancho conservan sus columnas y no se topan al 100 %.
    recorrer(rigido, (x) => {
      if (x.k === "caja" && x.estilo.width) {
        assert.match(x.estilo.width, /^\d+ch$/);
        assert.equal(x.estilo.maxWidth, undefined, `${n}: una caja de panel no se topa`);
      }
    });
    // Lo demás es igual: mismo texto y mismos nodos que en la franja.
    const textos = (ns) => {
      const r = [];
      recorrer(ns, (x) => x.k === "texto" && r.push(x.texto));
      return r.join("");
    };
    assert.equal(textos(rigido), textos(suelto));
  }
  // El caso del defecto: «Elementos » es un texto que no corta (`wrap` normal), junto a uno largo.
  const config = T.traducir((await fixture("panel-mods-config")).arbol, "mods-config", { rigido: true });
  let elementos;
  recorrer(config, (x) => {
    if (x.k === "letra" && x.hijos.length === 1 && x.hijos[0].texto === "Elementos ") elementos = x;
  });
  assert.ok(elementos && !elementos.corta, "«Elementos » se traduce como texto que no trunca");

  // El CSS: en un panel, ni cajas ni textos bajan de su palabra más larga, las
  // palabras no se parten y el lienzo se desplaza; la franja sigue recortando.
  const css = await leer("../components/claude/mods/Mods.module.css");
  assert.match(regla(css, ".terminal .caja,\n.terminal .letra").replace(/\s+/g, " "), /min-width: auto/);
  assert.match(regla(css, ".terminal .letra"), /overflow-wrap: normal/);
  assert.match(regla(css, ".lienzo"), /overflow: auto/);
  assert.match(regla(css, ".letra"), /overflow-wrap: anywhere/, "la franja sigue cortando donde haga falta");
  const dibujo = await leer("../components/claude/mods/DibujoMod.tsx");
  assert.match(dibujo, /const rigido = sitio === "panel"/);
  assert.match(dibujo, /minWidth: `\$\{Math\.round\(columnas\)\}ch`/);
  assert.match(await leer("../components/claude/mods/VistaMods.tsx"), /columnas=\{panel\.columnas\}/);
});
