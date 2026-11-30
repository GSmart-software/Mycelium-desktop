/**
 * El modo `!` del compositor (`FUN-XL-06`, orden `bash` de `protocolo.ts`):
 * `!git status` corre el comando como en la consola, sin pasar por el modelo.
 * Puro, sin efectos (lo prueba `scripts/test-sesion-reductor.mjs`).
 *
 * Lo valida igual que el adaptador y que Rust (`hooks/bash.js`,
 * `panel_claude/bash.rs`): una línea, sin caracteres de control. Un comando de
 * varias líneas queda fuera por ahora.
 */

/** Lo más largo que se acepta (una línea de consola). */
export const TOPE_COMANDO_BASH = 2000;

/** Qué es un texto del compositor para el modo `!`. */
export type TextoBash = { comando: string } | { error: string } | null;

/**
 * `null` si el texto no es un `!` (no empieza con `!`, lleva adjuntos o no
 * trae comando: se envía como siempre); si no, el comando a correr o por qué
 * no se puede.
 */
export function textoBash(texto: string, adjuntos: readonly string[] = []): TextoBash {
  const t = texto.trim();
  if (!t.startsWith("!") || adjuntos.length > 0) return null;
  const comando = t.slice(1).trim();
  if (!comando) return null;
  if (/[\r\n]/.test(comando)) return { error: "El modo ! corre una sola línea: escribe el comando en una línea." };
  if (comando.length > TOPE_COMANDO_BASH) return { error: `El comando es demasiado largo (más de ${TOPE_COMANDO_BASH} caracteres).` };
  if ([...comando].some(esControl)) return { error: "El comando lleva caracteres de control: escríbelo sin ellos." };
  return { comando };
}

/** Un carácter de control (C0, Supr, C1) o un separador de línea Unicode (U+2028, U+2029). */
function esControl(c: string): boolean {
  const n = c.codePointAt(0) ?? 0;
  return n < 0x20 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029;
}

/** Por qué no se corre ahora, según la sesión y su cola (o `null` si se puede). */
export function bashNoAhora(
  v: { capacidades: readonly string[]; estado: string },
  cola: readonly { noEnviado?: boolean }[],
): string | null {
  if (!v.capacidades.includes("bash")) return "Esta sesión no sabe correr comandos con !: empieza una sesión nueva para usarlo.";
  if (v.estado !== "quieta" || cola.some((m) => !m.noEnviado)) return "Claude está trabajando: el modo ! se usa con la sesión quieta.";
  return null;
}
