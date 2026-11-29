/**
 * Los colores de los mods, traducidos a Mycelium (`FUN-XL-06`, spec § 10.1).
 *
 * Un mod de Claude Code pinta con nombres ANSI (`red`, `cyanBright`…), con los
 * del tema de Claude Code (`success`, `inactive`, `claude`…) o con los del
 * sistema de diseño (`text-danger`…). En la pestaña no se usan sus colores
 * tal cual: cada nombre va a un **token de Mycelium** mezclado con la tinta
 * según `--mic-callout-tinta`, el mismo criterio que el título de un callout y
 * los estados de tarea, que deja el texto en ≥ 4,5:1 en claro y en oscuro
 * (lo mide `scripts/test-mods-dibujo.mjs` en todos los temas).
 *
 * Lo que no está en la tabla (un `#hex`, `rgb(…)`, `ansi256(…)`, un nombre
 * nuevo) va con la tinta: es preferible perder el matiz que el contraste.
 *
 * Esta es la única tabla: la usan el dibujante (`traducir.ts`) y la prueba.
 */

/** Un token de Mycelium mezclado con la tinta para que se lea como texto. */
const conTinta = (token: string) => `color-mix(in srgb, var(${token}) var(--mic-callout-tinta), var(--mic-text-primary))`;

export const TINTA = "var(--mic-text-primary)";
/** El texto tenue (`dimColor`, `inactive`, `gray`): el mismo del tablero. */
export const TENUE = "color-mix(in srgb, var(--mic-text-muted) 70%, var(--mic-text-primary))";

const ROJO = conTinta("--mic-callout-error-border");
const VERDE = conTinta("--mic-callout-success-border");
/** El ámbar se oscurece un poco más: con la tinta sola quedaba en 4,42:1 sobre el lienzo claro de Arrecife. */
const AMBAR = `color-mix(in srgb, ${conTinta("--mic-callout-warning-border")} 85%, var(--mic-text-primary))`;
const AZUL = conTinta("--mic-callout-info-border");
/** Fijo en todos los temas (es una marca de consola), por eso no es el glow del tema. */
const CIAN = conTinta("--mic-consola-cian");
const VIOLETA = conTinta("--mic-callout-question-border");
/** El naranja de Claude: el de precaución de Mycelium. */
const NARANJA = conTinta("--mic-callout-caution-border");
const ACENTO = conTinta("--mic-accent");

/** Nombre del mod → color de Mycelium (para texto y bordes). */
export const COLORES_MODS: Readonly<Record<string, string>> = {
  // ANSI
  black: TINTA,
  white: TINTA,
  whiteBright: TINTA,
  gray: TENUE,
  grey: TENUE,
  blackBright: TENUE,
  red: ROJO,
  redBright: ROJO,
  green: VERDE,
  greenBright: VERDE,
  yellow: AMBAR,
  yellowBright: AMBAR,
  blue: AZUL,
  blueBright: AZUL,
  cyan: CIAN,
  cyanBright: CIAN,
  magenta: VIOLETA,
  magentaBright: VIOLETA,
  // Tema de Claude Code
  text: TINTA,
  inverseText: TINTA,
  promptBorder: TINTA,
  inactive: TENUE,
  subtle: TENUE,
  diffAddedDimmed: TENUE,
  diffRemovedDimmed: TENUE,
  success: VERDE,
  diffAdded: VERDE,
  diffAddedWord: VERDE,
  error: ROJO,
  diffRemoved: ROJO,
  diffRemovedWord: ROJO,
  warning: AMBAR,
  suggestion: AZUL,
  permission: AZUL,
  remember: AZUL,
  ide: AZUL,
  planMode: CIAN,
  autoAccept: VIOLETA,
  merged: VIOLETA,
  claude: NARANJA,
  bashBorder: NARANJA,
  // Sistema de diseño de Claude Code
  "text-primary": TINTA,
  "text-secondary": TENUE,
  "text-muted": TENUE,
  "text-disabled": TENUE,
  "fill-primary": TINTA,
  "fill-accent": ACENTO,
  "text-accent": ACENTO,
  "border-accent": ACENTO,
  "fill-danger": ROJO,
  "text-danger": ROJO,
  "border-danger": ROJO,
  "fill-success": VERDE,
  "text-success": VERDE,
  "border-success": VERDE,
  "fill-warning": AMBAR,
  "text-warning": AMBAR,
  "border-warning": AMBAR,
  "fill-pro": VIOLETA,
  "text-pro": VIOLETA,
  "border-pro": VIOLETA,
};

/** El color de Mycelium para el nombre de un mod (la tinta si no se conoce). */
export function colorMod(nombre: unknown): string {
  if (typeof nombre !== "string" || !nombre) return TINTA;
  return COLORES_MODS[nombre] ?? TINTA;
}

/** Un fondo (`backgroundColor`): el mismo color, diluido, para que el texto encima siga legible. */
export function fondoMod(nombre: unknown): string {
  return `color-mix(in srgb, ${colorMod(nombre)} 16%, transparent)`;
}
