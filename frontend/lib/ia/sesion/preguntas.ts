/**
 * Las preguntas de Claude en la pestaña (`DEF-229`): qué eligió la persona en
 * cada pregunta y la respuesta que eso da. Puro, sin React: lo usa la tarjeta
 * (`components/claude/conversacion/Pregunta.tsx`) y lo prueba
 * `scripts/test-sesion-reductor.mjs`.
 *
 * La respuesta es la que escribiría el diálogo de Claude Code: la etiqueta de
 * la opción, varias unidas por «, », o el texto de «Otro».
 */
import type { PreguntaClaude, RespuestasPregunta } from "./protocolo";

/** Lo elegido en una pregunta: las opciones marcadas, si «Otro» está marcado y su texto. */
export type Eleccion = { elegidas: readonly string[]; otro: boolean; texto: string };

export const ELECCION_VACIA: Eleccion = { elegidas: [], otro: false, texto: "" };

/** Si la pregunta se responde escribiendo (de texto o de número), sin opciones. */
export const esLibre = (p: PreguntaClaude): boolean => p.forma === "texto" || p.forma === "numero" || p.opciones.length === 0;

/**
 * Marca o desmarca una opción (`null` es «Otro»). Con una sola respuesta, la
 * opción reemplaza a la anterior; con varias, se suma o se quita.
 */
export function elegir(p: PreguntaClaude, e: Eleccion, opcion: string | null): Eleccion {
  if (!p.multiple) return opcion === null ? { ...e, elegidas: [], otro: true } : { ...e, elegidas: [opcion], otro: false };
  if (opcion === null) return { ...e, otro: !e.otro };
  return { ...e, elegidas: e.elegidas.includes(opcion) ? e.elegidas.filter((x) => x !== opcion) : [...e.elegidas, opcion] };
}

/** Escribir en «Otro» lo marca (y, con una sola respuesta, desmarca las opciones). */
export function escribirOtro(p: PreguntaClaude, e: Eleccion, texto: string): Eleccion {
  if (esLibre(p)) return { ...e, texto };
  if (!p.multiple) return { elegidas: texto.trim() ? [] : e.elegidas, otro: texto.trim() ? true : e.otro, texto };
  return { ...e, otro: texto.trim() ? true : e.otro, texto };
}

/** La respuesta de una pregunta, o "" si todavía no tiene. */
export function respuestaDe(p: PreguntaClaude, e: Eleccion): string {
  const texto = e.texto.trim();
  if (esLibre(p)) {
    if (p.forma !== "numero" || !texto) return texto;
    const n = Number(texto.replace(",", "."));
    if (!Number.isFinite(n) || (p.min !== undefined && n < p.min) || (p.max !== undefined && n > p.max)) return "";
    return String(n);
  }
  // Las opciones en su orden, no en el que se marcaron.
  const elegidas = p.opciones.map((o) => o.etiqueta).filter((x) => e.elegidas.includes(x));
  if (e.otro && !texto) return "";
  const partes = e.otro ? [...elegidas, texto] : elegidas;
  return p.multiple ? partes.join(", ") : (partes[0] ?? "");
}

/** Las respuestas de todas las preguntas, o `null` si alguna no tiene. */
export function respuestasDe(preguntas: readonly PreguntaClaude[], elecciones: readonly Eleccion[]): RespuestasPregunta | null {
  const r: RespuestasPregunta = {};
  for (let i = 0; i < preguntas.length; i++) {
    const texto = respuestaDe(preguntas[i], elecciones[i] ?? ELECCION_VACIA);
    if (!texto) return null;
    r[preguntas[i].pregunta] = texto;
  }
  return r;
}

/** «Biblioteca: Luxon · Partes: Panel, Menú» (con el rótulo de cada pregunta, o la pregunta). */
export function resumenRespuestas(preguntas: readonly PreguntaClaude[], respuestas: RespuestasPregunta): string {
  const partes = preguntas
    .filter((p) => respuestas[p.pregunta] !== undefined)
    .map((p) => (preguntas.length > 1 || p.encabezado ? `${p.encabezado ?? p.pregunta}: ${respuestas[p.pregunta]}` : respuestas[p.pregunta]));
  return partes.join(" · ");
}
