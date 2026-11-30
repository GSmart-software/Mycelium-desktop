/**
 * El nombre de una sesión del panel de Claude.
 *
 * Desde `DEF-226` el nombre **es el de la sesión de Claude Code** (el que se
 * ve en `/resume` y en la terminal) y lo decide Rust (`titulo_efectivo` en
 * `panel_claude/mod.rs`): la vista lo recibe en el registro (`claude_registro`
 * lo agrega al final), en los lotes del adaptador y, cuando cambia, en
 * `EVENTO_TAURI_TITULO`, que llega a todas las ventanas; la lista
 * (`resumenes`) lo trae de `claude_sesiones`. Mycelium no guarda un nombre
 * propio, así que la vista y la lista dicen lo mismo.
 *
 * Lo único que queda por elegir es qué mostrar cuando **no hay vista** (una
 * fila de la lista que nunca se abrió) o la vista todavía no recibió ninguno.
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
 * El título que se muestra: el de la vista; si no hay vista o todavía no tiene
 * ninguno, el de la lista.
 */
export function tituloElegido(deVista: string | null | undefined, deLista: string | null | undefined): string {
  return util(deVista) ?? util(deLista) ?? TITULO_POR_DEFECTO;
}
