/**
 * El título de una sesión del panel de Claude (`DEF-225`).
 *
 * Vive en dos lugares: en la **vista** (lo que reduce el registro: el evento
 * `titulo` del adaptador con el primer mensaje) y en el **índice** de Rust
 * (`resumenes`), que además guarda lo que el registro no trae: el renombre de
 * la persona (`claude_renombrar` escribe solo el índice; la vista que lo vio lo
 * aplica en local) y el título de una anterior traída de Claude Code.
 *
 * Una vista rehecha desde el registro —al volver de la ventana propia, al
 * reabrir una pestaña recordada— pierde ese título y queda con el de una vista
 * vacía. Por eso el índice manda cuando la vista se rehace, y la lista y las
 * pestañas usan el del índice cuando la vista solo tiene el de por defecto.
 *
 * Funciones puras: las prueba `scripts/test-titulo-sesion.mjs`.
 */

/** El título de una vista que todavía no recibió ninguno (`vistaVacia`). */
export const TITULO_POR_DEFECTO = "Nueva sesión";

const util = (t: string | null | undefined): string | null => {
  const limpio = t?.trim();
  return limpio && limpio !== TITULO_POR_DEFECTO ? limpio : null;
};

/**
 * El título que se muestra: el de la vista, salvo que sea el de por defecto (o
 * no haya vista) y el índice tenga uno.
 */
export function tituloElegido(deVista: string | null | undefined, delIndice: string | null | undefined): string {
  return util(deVista) ?? util(delIndice) ?? TITULO_POR_DEFECTO;
}

/**
 * Al rehacer una vista desde su registro: el título que hay que aplicarle para
 * que quede con el del índice, o `null` si ya lo tiene o el índice no sabe
 * ninguno. El índice manda: es lo único que ve un renombre hecho en otra
 * ventana.
 */
export function tituloQueFalta(deVista: string | null | undefined, delIndice: string | null | undefined): string | null {
  const indice = util(delIndice);
  return indice && indice !== deVista ? indice : null;
}
