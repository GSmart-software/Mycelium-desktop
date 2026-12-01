/**
 * Las acciones del hilo con identidad estable (`DEF-221`), sin React: lo usa
 * `Conversacion.tsx` y lo prueba `scripts/test-sesion-reductor.mjs`.
 *
 * Las acciones entran en el `memo` de cada turno (`turnoIgual` compara
 * `acciones` y las funciones del contexto del rastro). Si una de ellas es una
 * función nueva en cada dibujo —una prop en línea del cascarón, un `useCallback`
 * con una dependencia que cambia con cada evento—, todos los turnos se vuelven
 * a dibujar con cada lote: fue la causa de `DEF-221`. Acá cada acción es una
 * envoltura que llama a la **última** función recibida (como `useEvent`), así
 * que el objeto no cambia aunque cambien las funciones.
 *
 * El objeto sí cambia cuando cambia **qué** acciones hay: que exista
 * `onReintentar` o `onTerminalCruda` decide si se dibuja un botón.
 */
import type { AccionesHilo } from "./Hilo";

const CLAVES = [
  "abrir",
  "onAbrirAgente",
  "onResponderPermiso",
  "onResponderPregunta",
  "onTerminalCruda",
  "onReintentar",
  "onNuevaSesion",
  "onRetomar",
  "onEnviarAviso",
] as const satisfies readonly (keyof AccionesHilo)[];

type Clave = (typeof CLAVES)[number];
type Funcion = (...args: never[]) => unknown;

export type AccionesEstables = {
  /** Recibe las acciones de este dibujo y devuelve las estables (las mismas mientras haya las mismas). */
  fijar: (ultimas: AccionesHilo) => AccionesHilo;
};

export function crearAccionesEstables(): AccionesEstables {
  let ultimas: AccionesHilo | null = null;
  let actuales: AccionesHilo | null = null;
  let firma = "";
  const envolturas = new Map<Clave, Funcion>();
  const envoltura = (k: Clave): Funcion => {
    let f = envolturas.get(k);
    if (!f) {
      f = (...args: never[]) => (ultimas?.[k] as Funcion | undefined)?.(...args);
      envolturas.set(k, f);
    }
    return f;
  };
  return {
    fijar(n) {
      ultimas = n;
      const presentes = CLAVES.filter((k) => n[k] !== undefined);
      const f = presentes.join(",");
      if (!actuales || f !== firma) {
        firma = f;
        actuales = Object.fromEntries(presentes.map((k) => [k, envoltura(k)])) as AccionesHilo;
      }
      return actuales;
    },
  };
}
