/**
 * Las teclas del panel de un mod, usadas desde la vista «Mods» (`FUN-XL-06`,
 * spec § 10.1). Función pura, sin efectos (la prueba `test-mods-dibujo.mjs`
 * la recorre con los árboles reales).
 *
 * Por qué así (investigado el 2026-11-28 con Claude Code 2.1.332): en la
 * terminal, la `hotkey` de un `Button` solo lo pulsa mientras el panel de su
 * mod tiene el teclado (tras Ctrl+X Tab o un clic), nunca desde el prompt, y
 * ningún mod puede darle el foco al panel de otro (`$.ui.focus` solo mueve el
 * suyo). Mandar la tecla cruda al PTY sin saber dónde está el foco la
 * escribiría en el prompt. Pero una `hotkey` no hace nada más que **pulsar su
 * botón**: así que la tecla se traduce al botón que la lleva y se pulsa con
 * `mods_pulsar`, el mismo camino que un clic. Nada crudo llega a la terminal.
 *
 * Lo que queda fuera: las teclas que el motor maneja por su cuenta dentro del
 * panel (Tab y las flechas recorren y desplazan; Enter pulsa lo enfocado).
 * Esas se hacen en Mycelium mismo: Tab recorre los botones dibujados, Enter
 * pulsa el enfocado y la rueda o las flechas desplazan el dibujo.
 */
import type { NodoDibujo } from "./traducir";

/** Un botón que se pulsa con una tecla. */
export type TeclaMod = { tecla: string; mod: string; clave: string; etiqueta: string };

/** Una `hotkey` válida: un dígito o una letra minúscula (las demás, el motor las rechaza). */
const VALIDA = /^[0-9a-z]$/;

/** El texto de un botón (sus hijos), para nombrarlo. */
function textoDe(nodos: NodoDibujo[]): string {
  let t = "";
  for (const n of nodos) {
    if (n.k === "texto") t += n.texto;
    else if (n.k === "codigo") t += n.texto;
    else if ("hijos" in n) t += textoDe(n.hijos);
  }
  return t;
}

/**
 * Las teclas de un dibujo traducido: tecla → botón. Como en la terminal, dos
 * botones del mismo mod con la misma tecla: gana el último; de dos mods
 * distintos, ninguno (no se sabe cuál querría la persona).
 */
export function teclasDelDibujo(nodos: NodoDibujo[]): Map<string, TeclaMod> {
  const r = new Map<string, TeclaMod>();
  const empatadas = new Set<string>();
  const ver = (n: NodoDibujo) => {
    if (n.k === "boton") {
      const tecla = n.atajo?.toLowerCase();
      if (tecla && VALIDA.test(tecla) && n.clave && !empatadas.has(tecla)) {
        const antes = r.get(tecla);
        if (antes && antes.mod !== n.mod) {
          r.delete(tecla);
          empatadas.add(tecla);
        } else {
          const etiqueta = (n.etiqueta || textoDe(n.hijos)).replace(/\s+/g, " ").trim();
          r.set(tecla, { tecla, mod: n.mod, clave: n.clave, etiqueta });
        }
      }
    }
    if ("hijos" in n) n.hijos.forEach(ver);
  };
  nodos.forEach(ver);
  return r;
}

/** Lo mínimo de un `KeyboardEvent` que hace falta mirar. */
export type TeclaPulsada = { key: string; ctrlKey: boolean; altKey: boolean; metaKey: boolean };

/**
 * La tecla de un evento como la leería el motor (en minúscula: Shift+W es
 * `w`), o `null` si no puede ser la `hotkey` de un botón: con Ctrl, Alt o
 * Meta (esas son de Mycelium), o si no es un dígito ni una letra.
 */
export function teclaDeEvento(e: TeclaPulsada): string | null {
  if (e.ctrlKey || e.altKey || e.metaKey) return null;
  const k = e.key.length === 1 ? e.key.toLowerCase() : "";
  return VALIDA.test(k) ? k : null;
}

/**
 * Las teclas en una línea corta: los dígitos seguidos se juntan en un tramo
 * («1–9»), las letras van una por una. Ordenadas: dígitos y después letras,
 * en el orden en que el mod las dibujó.
 */
export function resumenTeclas(teclas: Iterable<string>): string {
  const todas = [...new Set(teclas)];
  // El 0 va al final, como en el teclado (es el décimo), y no entra en un tramo.
  const digitos = todas.filter((t) => /[1-9]/.test(t)).sort();
  const letras = todas.filter((t) => /[a-z]/.test(t));
  const partes: string[] = [];
  let i = 0;
  while (i < digitos.length) {
    let j = i;
    while (j + 1 < digitos.length && Number(digitos[j + 1]) === Number(digitos[j]) + 1) j++;
    partes.push(j - i >= 2 ? `${digitos[i]}–${digitos[j]}` : digitos.slice(i, j + 1).join(", "));
    i = j + 1;
  }
  if (todas.includes("0")) partes.push("0");
  return [...partes, ...letras].join(", ");
}
