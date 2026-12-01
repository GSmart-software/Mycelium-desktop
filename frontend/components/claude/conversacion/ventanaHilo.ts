/**
 * Qué parte de la conversación se monta (`DEF-221`), sin React: lo usa
 * `Hilo.tsx` y lo prueba `scripts/test-sesion-reductor.mjs`.
 *
 * Una sesión larga tiene cientos de turnos, y montarlos todos cuesta (casi
 * 3 s al abrir una de 150 turnos, y cada cambio recalcula el diseño de todo).
 * El hilo monta solo los últimos `TURNOS_MONTADOS` y carga los anteriores al
 * subir: con el desplazamiento cerca del principio, con ↑ desde lo primero
 * cargado, o cuando algo pide llegar a un elemento que todavía no está («Ir
 * al paso» de la línea de actividad, «Ir al mensaje» de Por decidir, Alt+P).
 *
 * Quien pide llegar a algo dispara `EVENTO_CARGAR` sobre el hilo
 * (`cargarHastaEnHilo`): el hilo lo atiende en el momento (con `flushSync`), así
 * que al volver el elemento ya está en el documento.
 */
import type { Bloque } from "./bloques";

/** Los turnos que se montan al abrir la conversación (y a los que vuelve al bajar hasta el final). */
export const TURNOS_MONTADOS = 20;
/** Los turnos que se suman cada vez que se cargan los anteriores. */
export const TURNOS_POR_CARGA = 20;

/** Lo que alguien quiere ver en el hilo. */
export type DestinoHilo = { paso?: string; globo?: string; compuerta?: string; todo?: boolean };

/** El evento que pide al hilo cargar hasta un destino (`detail`: `DestinoHilo`). */
export const EVENTO_CARGAR = "mic-hilo-cargar";

/**
 * Pide a los hilos dentro de `raiz` que carguen hasta `destino`. Vuelve cuando
 * ya está en el documento (si existe en la conversación).
 */
export function cargarHastaEnHilo(raiz: ParentNode | null | undefined, destino: DestinoHilo) {
  raiz?.querySelectorAll<HTMLElement>("[data-hilo]").forEach((el) => el.dispatchEvent(new CustomEvent(EVENTO_CARGAR, { detail: destino })));
}

/**
 * Dónde empieza lo montado para mostrar los últimos `n` turnos de `bloques`
 * (contando desde `hasta`, sin incluirlo): el bloque de ese turno y lo suelto
 * que lo precede (el mensaje de la persona, la marca del día). 0 si no hay tantos.
 */
export function inicioDeVentana(bloques: readonly Bloque[], n: number, hasta = bloques.length): number {
  let turnos = 0;
  let i = hasta;
  while (i > 0 && turnos < n) {
    i--;
    if (bloques[i].tipo === "turno") turnos++;
  }
  if (turnos < n) return 0;
  while (i > 0 && bloques[i - 1].tipo === "suelto") i--;
  return i;
}

/** El índice del bloque que contiene el destino, o -1. `todo`: el primero. */
export function bloqueDe(bloques: readonly Bloque[], destino: DestinoHilo): number {
  if (destino.todo) return bloques.length ? 0 : -1;
  return bloques.findIndex((b) => {
    if (b.tipo === "suelto") return b.el.id === destino.globo || b.el.id === destino.compuerta;
    return b.elementos.some(
      (e) =>
        (e.tipo === "ia" && e.id === destino.globo) ||
        (e.tipo === "permiso" && (e.id === destino.compuerta || e.id === destino.paso)) ||
        (e.tipo === "pregunta" && (e.id === destino.compuerta || e.id === destino.paso)) ||
        (e.tipo === "pasos" && destino.paso !== undefined && e.pasos.includes(destino.paso)),
    );
  });
}
