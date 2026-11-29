/**
 * Las conexiones se atenúan al alejar la vista (`DEF-220`).
 *
 * Con muchos cúmulos, de lejos las aristas tapaban a los nodos: miles de trazos
 * de 1,1 px de pantalla (el grosor no baja con el zoom) se sumaban en «un
 * espacio verde». Este factor baja la opacidad —y un poco el grosor— de las
 * aristas comunes cuando el zoom es chico, y más cuanto más densas están en la
 * pantalla. De cerca no cambia nada; de lejos no llegan a desaparecer (el
 * piso deja ver la estructura). Las aristas resaltadas (nodo apuntado) no se
 * atenúan nunca: quien llama solo aplica el factor a las comunes.
 *
 * Se calcula UNA vez por pasada de dibujo, no por arista. Sin imports a
 * propósito: el test lo transpila y lo importa suelto.
 */

/** Por encima de este zoom las aristas se ven como siempre. */
export const ZOOM_CERCA = 0.8;
/** Por debajo de este zoom la atenuación por zoom es completa. */
export const ZOOM_LEJOS = 0.15;
/** Aristas por megapíxel CSS a partir de las cuales la densidad empieza a pesar. */
export const DENSIDAD_BAJA = 300;
/** Aristas por megapíxel CSS con las que la densidad pesa del todo. */
export const DENSIDAD_ALTA = 3000;
/** Opacidad mínima de una arista común (fracción de la de siempre). */
export const PISO_OPACIDAD = 0.25;
/** Grosor de una arista común, en px de pantalla: el de siempre y el mínimo. */
export const GROSOR_CERCA_PX = 1.1;
export const GROSOR_LEJOS_PX = 0.75;

const recortar = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
/** Curva suave entre 0 y 1 (sin quiebres al cruzar los umbrales). */
const suave = (t: number) => t * t * (3 - 2 * t);

/**
 * Factor de opacidad (de `PISO_OPACIDAD` a 1) de las aristas comunes.
 *
 * - `escala`: el zoom del grafo (1 = tamaño natural).
 * - `densidad`: aristas visibles por megapíxel CSS de la parte del lienzo que
 *   ocupan. Un grafo ralo alejado se atenúa la mitad que uno denso: ahí las
 *   aristas no tapan nada.
 * - `activo`: la opción «Atenuar las conexiones al alejar»; apagada, 1.
 */
export function factorAristas(escala: number, densidad: number, activo = true): number {
  if (!activo || !(escala > 0)) return 1;
  // El zoom se interpola en escala logarítmica: de 0,8 a 0,4 pesa lo mismo
  // que de 0,4 a 0,2, que es como se percibe la rueda.
  const lejos =
    1 - suave(recortar(Math.log(escala / ZOOM_LEJOS) / Math.log(ZOOM_CERCA / ZOOM_LEJOS)));
  if (lejos === 0) return 1;
  const d = Number.isFinite(densidad) ? densidad : DENSIDAD_ALTA;
  const denso = recortar((d - DENSIDAD_BAJA) / (DENSIDAD_ALTA - DENSIDAD_BAJA));
  const atenuacion = lejos * (0.5 + 0.5 * denso);
  return 1 - atenuacion * (1 - PISO_OPACIDAD);
}

/** Grosor en px de pantalla de una arista común para un factor de `factorAristas`. */
export function grosorAristas(factor: number): number {
  const t = recortar((factor - PISO_OPACIDAD) / (1 - PISO_OPACIDAD));
  return GROSOR_LEJOS_PX + (GROSOR_CERCA_PX - GROSOR_LEJOS_PX) * t;
}

/** Aristas por megapíxel CSS, para `factorAristas`. */
export function densidadAristas(visibles: number, anchoCss: number, altoCss: number): number {
  const mpx = (anchoCss * altoCss) / 1e6;
  return mpx > 0 ? visibles / mpx : 0;
}
