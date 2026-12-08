/**
 * La mención `@` que se está escribiendo en el compositor (`DEF-241`): los
 * títulos de las notas llevan espacios, así que se puede escribir de corrido
 * (`@plan de riego`) o entre comillas (`@"plan de riego"`).
 *
 * Pura y sin imports: la prueba `scripts/test-mencion.mjs`.
 */
export type Mencion = {
  /** Lo escrito después de `@`, sin las comillas. */
  consulta: string;
  /** Dónde empieza (la posición de la `@`). */
  desde: number;
  /**
   * De corrido y con espacios: puede ser el resto de la frase. Solo es una
   * mención mientras algún título coincida.
   */
  dudosa: boolean;
};

/** Lo más largo que se busca de corrido. */
const TOPE = 80;

/** La mención que termina en el cursor (`antes`: el texto hasta él), o `null`. */
export function mencionEn(antes: string): Mencion | null {
  const comillas = /(^|\s)@"([^"\n]*)"?$/.exec(antes);
  if (comillas) return { consulta: comillas[2], desde: comillas.index + comillas[1].length, dudosa: false };
  const suelta = /(^|\s)@([^\s@"][^@"\n]*)?$/.exec(antes);
  const consulta = suelta?.[2] ?? "";
  if (!suelta || consulta.length > TOPE) return null;
  return { consulta, desde: suelta.index + suelta[1].length, dudosa: /\s/.test(consulta) };
}
