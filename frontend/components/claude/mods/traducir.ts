/**
 * El dibujo de un mod, traducido a algo que la pestaña sabe mostrar
 * (`FUN-XL-06`, spec § 10.1). Función pura: recibe el árbol que manda el
 * adaptador (`ArbolMod`, el `RenderElement` de Claude Code como dato) y
 * devuelve `NodoDibujo`, que `DibujoMod.tsx` pasa a React y que la prueba
 * (`scripts/test-mods-dibujo.mjs`) recorre con los árboles reales.
 *
 * Cómo se traduce el vocabulario de la terminal:
 * - `Box` → una caja flex (en fila, como en Ink, salvo `flexDirection`). Las
 *   medidas son **columnas y filas de terminal**: el ancho va en `ch` (con la
 *   fuente monoespaciada, una columna es un `ch`) y el alto en líneas
 *   (`--mods-linea`). En la franja (`rigido` falso), una caja nunca pasa del
 *   100 % del lugar y se recorta lo que sobra; en un panel (`rigido`), conserva
 *   su ancho de terminal y lo que no entra se desplaza a lo ancho.
 * - `Text` → un tramo de texto con su color (`colores.ts`), `bold`, `dimColor`,
 *   cursiva, subrayado, tachado, invertido y su forma de cortar (`wrap`).
 * - `Button` → un botón; dibuja sus hijos si los tiene, si no su `label`. Su
 *   clave es su dirección para `mods_pulsar` (`DibujoMod` decide si se pulsa).
 * - `Link`, `Markdown` y `Code` → su texto, sin interpretar.
 * - `engine` → nada: es el lugar de lo que dibuja el propio motor.
 * - Cualquier otra cosa (`Client`, `Raster`, `Image`, `Input`…) → un aviso.
 */
import type { ArbolMod } from "@/lib/ia/sesion/protocolo";
import { TENUE, colorMod, fondoMod } from "./colores";

/** Estilo en línea, con los nombres de React (camelCase). */
export type EstiloDibujo = Record<string, string | number>;

export type NodoDibujo =
  | { k: "texto"; texto: string }
  | { k: "caja"; estilo: EstiloDibujo; hijos: NodoDibujo[] }
  | { k: "letra"; estilo: EstiloDibujo; corta: boolean; hijos: NodoDibujo[] }
  | {
      k: "boton";
      mod: string;
      /** La `key` del `Button`: su dirección, lo que pulsaría `mods_pulsar`. */
      clave: string;
      etiqueta: string;
      atajo?: string;
      plano: boolean;
      estilo: EstiloDibujo;
      hijos: NodoDibujo[];
    }
  | { k: "enlace"; destino: string; hijos: NodoDibujo[] }
  | { k: "codigo"; texto: string }
  | { k: "desconocido"; tipo: string };

/** Los tipos que la pestaña sabe mostrar (los demás se avisan). */
export const TIPOS_CONOCIDOS = new Set(["Box", "Text", "Button", "Link", "Markdown", "Code", "engine"]);

const LINEA = "var(--mods-linea)";

/** Pasos con nombre de un espacio de Ink: a lo ancho y a lo alto, en celdas. */
const PASOS_ANCHO: Record<string, number> = { xs: 1, sm: 1, md: 2, lg: 3, xl: 4 };
const PASOS_ALTO: Record<string, number> = { xs: 0, sm: 0, md: 1, lg: 1, xl: 2 };

function celdas(v: unknown, pasos: Record<string, number>): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return Math.max(0, v);
  if (typeof v === "string" && v in pasos) return pasos[v];
  return undefined;
}

const ancho = (v: unknown) => {
  const n = celdas(v, PASOS_ANCHO);
  return n === undefined ? undefined : `${n}ch`;
};
const alto = (v: unknown) => {
  const n = celdas(v, PASOS_ALTO);
  return n === undefined ? undefined : n === 0 ? "0" : `calc(${n} * ${LINEA})`;
};

/** Una medida de tamaño: un número son columnas (o filas); un texto con `%` va tal cual. */
function medida(v: unknown, eje: "ancho" | "alto"): string | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return eje === "ancho" ? `${Math.max(0, v)}ch` : `calc(${Math.max(0, v)} * ${LINEA})`;
  if (typeof v === "string" && /^\d+(\.\d+)?%$/.test(v)) return v;
  return undefined;
}

const ALINEAR = new Set(["flex-start", "center", "flex-end", "stretch", "baseline"]);
const JUSTIFICAR = new Set(["flex-start", "center", "flex-end", "space-between", "space-around", "space-evenly"]);
const DIRECCION = new Set(["row", "column", "row-reverse", "column-reverse"]);
const ENVOLVER = new Set(["nowrap", "wrap", "wrap-reverse"]);

/** Cómo se traduce: `rigido` conserva la disposición de la terminal (los paneles). */
export type OpcionesTraducir = { rigido?: boolean };

/** El estilo de una `Box`. */
export function estiloCaja(p: Record<string, unknown>, rigido = false): EstiloDibujo {
  const e: EstiloDibujo = {};
  const pon = (k: string, v: string | number | undefined) => {
    if (v !== undefined) e[k] = v;
  };
  if (p.display === "none") e.display = "none";
  if (typeof p.flexDirection === "string" && DIRECCION.has(p.flexDirection)) e.flexDirection = p.flexDirection;
  if (typeof p.flexWrap === "string" && ENVOLVER.has(p.flexWrap)) e.flexWrap = p.flexWrap;
  if (typeof p.alignItems === "string" && ALINEAR.has(p.alignItems)) e.alignItems = p.alignItems;
  if (typeof p.alignSelf === "string" && (ALINEAR.has(p.alignSelf) || p.alignSelf === "auto")) e.alignSelf = p.alignSelf;
  if (typeof p.justifyContent === "string" && JUSTIFICAR.has(p.justifyContent)) e.justifyContent = p.justifyContent;
  if (typeof p.flexGrow === "number") e.flexGrow = p.flexGrow;
  if (typeof p.flexShrink === "number") e.flexShrink = p.flexShrink;

  // Ancho y alto: en columnas y filas. En la franja, nunca más que el lugar
  // que hay; en un panel, el ancho de la terminal (el panel se desplaza).
  const w = medida(p.width, "ancho");
  if (w) {
    e.width = w;
    if (!rigido) e.maxWidth = "100%";
    e.flexShrink = e.flexShrink ?? 1;
  }
  pon("minWidth", medida(p.minWidth, "ancho"));
  const h = medida(p.height, "alto");
  if (h) {
    e.height = h;
    e.overflow = "hidden";
  }
  pon("minHeight", medida(p.minHeight, "alto"));

  // Espacios: lo de los lados en columnas, lo de arriba y abajo en líneas.
  const gap = p.gap;
  pon("columnGap", ancho(p.columnGap ?? gap));
  pon("rowGap", alto(p.rowGap ?? gap));
  const lados = (prefijo: "margin" | "padding") => {
    const todo = p[prefijo];
    const x = p[`${prefijo}X`] ?? todo;
    const y = p[`${prefijo}Y`] ?? todo;
    pon(`${prefijo}Top`, alto(p[`${prefijo}Top`] ?? y));
    pon(`${prefijo}Bottom`, alto(p[`${prefijo}Bottom`] ?? y));
    pon(`${prefijo}Left`, ancho(p[`${prefijo}Left`] ?? x));
    pon(`${prefijo}Right`, ancho(p[`${prefijo}Right`] ?? x));
  };
  lados("margin");
  lados("padding");

  if (typeof p.borderStyle === "string" && p.borderStyle) {
    e.border = `1px solid ${p.borderColor ? (p.borderDimColor ? TENUE : colorMod(p.borderColor)) : "var(--mic-border)"}`;
    e.borderRadius = p.borderStyle === "round" ? "var(--mic-radius-sm)" : 0;
  }
  if (p.backgroundColor) e.background = fondoMod(p.backgroundColor);
  if (p.overflow === "hidden") e.overflow = "hidden";
  return e;
}

const CORTES = new Set(["truncate", "truncate-end", "truncate-start", "truncate-middle", "end", "middle", "clip"]);

/** El estilo de un `Text` (o de un `Button`, que lleva los de texto). */
export function estiloLetra(p: Record<string, unknown>): { estilo: EstiloDibujo; corta: boolean } {
  const e: EstiloDibujo = {};
  if (p.color) e.color = colorMod(p.color);
  else if (p.dimColor) e.color = TENUE;
  if (p.bold || p.weight === "bold" || p.weight === "semibold") e.fontWeight = 700;
  else if (p.weight === "medium") e.fontWeight = 600;
  if (p.italic) e.fontStyle = "italic";
  const deco = [p.underline && "underline", p.strikethrough && "line-through"].filter(Boolean);
  if (deco.length) e.textDecoration = deco.join(" ");
  if (p.inverse) {
    e.background = e.color ?? "var(--mic-text-primary)";
    e.color = "var(--mic-bg-surface)";
  } else if (p.backgroundColor) {
    e.background = fondoMod(p.backgroundColor);
  }
  const corta = typeof p.wrap === "string" && CORTES.has(p.wrap);
  return { estilo: e, corta };
}

function hijosDe(n: { children?: unknown; props?: Record<string, unknown> }): unknown[] {
  const h = n.children ?? n.props?.children;
  if (Array.isArray(h)) return h;
  if (h === undefined || h === null) return [];
  return [h];
}

/** Junta textos seguidos (Ink los concatena; menos nodos que dibujar). */
function juntar(nodos: NodoDibujo[]): NodoDibujo[] {
  const r: NodoDibujo[] = [];
  for (const n of nodos) {
    const u = r[r.length - 1];
    if (n.k === "texto" && u?.k === "texto") r[r.length - 1] = { k: "texto", texto: u.texto + n.texto };
    else r.push(n);
  }
  return r;
}

/** Profundidad máxima: un árbol más hondo se corta (nadie dibuja tanto en una terminal). */
const PROFUNDIDAD = 64;

/** El árbol de un mod → nodos de la pestaña. `mod` es el dueño, para los botones sin `press`. */
export function traducir(
  arbol: ArbolMod | ArbolMod[] | null | undefined | unknown,
  mod: string,
  opciones: OpcionesTraducir = {},
  prof = 0,
): NodoDibujo[] {
  if (arbol === null || arbol === undefined || arbol === false || prof > PROFUNDIDAD) return [];
  if (Array.isArray(arbol)) return juntar(arbol.flatMap((a) => traducir(a, mod, opciones, prof + 1)));
  if (typeof arbol === "string") return arbol ? [{ k: "texto", texto: arbol }] : [];
  if (typeof arbol === "number") return [{ k: "texto", texto: String(arbol) }];
  if (typeof arbol !== "object") return [];
  const n = arbol as { type?: unknown; props?: Record<string, unknown>; press?: { mod?: string } };
  const p = n.props ?? {};
  const hijos = () => juntar(hijosDe(n).flatMap((h) => traducir(h, mod, opciones, prof + 1)));
  switch (n.type) {
    case "engine":
      return [];
    case "Box":
      return [{ k: "caja", estilo: estiloCaja(p, opciones.rigido), hijos: hijos() }];
    case "Text": {
      const { estilo, corta } = estiloLetra(p);
      return [{ k: "letra", estilo, corta, hijos: hijos() }];
    }
    case "Button": {
      const { estilo } = estiloLetra(p);
      const etiqueta = typeof p.label === "string" ? p.label : "";
      const propios = hijos();
      return [
        {
          k: "boton",
          mod: n.press?.mod ?? mod,
          // Sin `key`, el motor lo direcciona por su `label` (o su único texto).
          clave: typeof p.key === "string" ? p.key : etiqueta || (propios.length === 1 && propios[0].k === "texto" ? propios[0].texto : ""),
          etiqueta,
          ...(typeof p.hotkey === "string" ? { atajo: p.hotkey } : {}),
          plano: p.plain === true,
          estilo,
          hijos: propios.length ? propios : etiqueta ? [{ k: "texto", texto: etiqueta }] : [],
        },
      ];
    }
    case "Link": {
      const destino = typeof p.href === "string" ? p.href : "";
      const propios = hijos();
      const texto = typeof p.label === "string" ? p.label : destino;
      return [{ k: "enlace", destino, hijos: propios.length ? propios : [{ k: "texto", texto }] }];
    }
    case "Markdown": {
      const { estilo } = estiloLetra(p);
      return [{ k: "letra", estilo, corta: false, hijos: typeof p.text === "string" ? [{ k: "texto", texto: p.text }] : [] }];
    }
    case "Code":
      return [{ k: "codigo", texto: typeof p.source === "string" ? p.source : "" }];
    default:
      return [{ k: "desconocido", tipo: typeof n.type === "string" ? n.type : "?" }];
  }
}

/** Los tipos desconocidos que trae un árbol (para avisar una sola vez). */
export function desconocidos(nodos: NodoDibujo[]): string[] {
  const r = new Set<string>();
  const ver = (n: NodoDibujo) => {
    if (n.k === "desconocido") r.add(n.tipo);
    else if ("hijos" in n) n.hijos.forEach(ver);
  };
  nodos.forEach(ver);
  return [...r];
}
