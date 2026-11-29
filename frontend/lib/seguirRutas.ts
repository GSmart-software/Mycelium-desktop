/**
 * Avisar que una nota o una carpeta cambió de ruta, para quien guarda rutas y
 * las tiene que seguir (`FUN-XL-06`: los fijados del tablero del panel de
 * Claude, spec § 5.5).
 *
 * En Mycelium la identidad de una nota en el índice **es su ruta**: renombrar o
 * mover la vuelve a indexar con la nueva (`rekeyIndice`). Así que «seguir a la
 * nota» es enterarse del par de antes y después. Avisan:
 * - `vaultStore` al renombrar o mover desde la app o por la IA
 *   (`mycelium_renombrar` / `mycelium_mover` van por las mismas acciones);
 * - `renombresExternos` cuando el watcher detecta un renombre hecho por fuera
 *   (`FUN-M-47`).
 * Un oyente que falla no impide a los demás ni a la operación.
 */
export type Oyente = (tipo: "nota" | "carpeta", de: string, a: string) => void;

const oyentes = new Set<Oyente>();

export function alCambiarRuta(fn: Oyente): () => void {
  oyentes.add(fn);
  return () => oyentes.delete(fn);
}

export function avisarCambioDeRuta(tipo: "nota" | "carpeta", de: string, a: string): void {
  if (de === a) return;
  for (const fn of oyentes) {
    try {
      fn(tipo, de, a);
    } catch (e) {
      console.warn("[rutas] un oyente falló al seguir un cambio de ruta", e);
    }
  }
}
