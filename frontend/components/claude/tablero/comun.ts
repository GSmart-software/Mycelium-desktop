"use client";
/**
 * Lo que comparten el tablero y la lista de pendientes (`FUN-XL-06`): «deja de
 * ser nuevo al estar a la vista». La hora en palabras es `horaConDia` de
 * `lib/ia/sesion/formato.ts`.
 */
import { useEffect, useRef } from "react";

/** Cuánto tiene que estar a la vista un elemento nuevo para dejar de serlo. */
const VISTO_TRAS_MS = 1200;

/**
 * Marca como visto un elemento nuevo cuando estuvo a la vista (al menos la
 * mitad, `VISTO_TRAS_MS`) o al recibir el foco (spec § 5.2). Devuelve la ref
 * para el elemento y el manejador de foco.
 */
export function useVistoAlVer<T extends HTMLElement>(nuevo: boolean, marcar: () => void) {
  const ref = useRef<T>(null);
  const marcarRef = useRef(marcar);
  marcarRef.current = marcar;
  useEffect(() => {
    const el = ref.current;
    if (!nuevo || !el || typeof IntersectionObserver === "undefined") return;
    let temporizador: ReturnType<typeof setTimeout> | null = null;
    const obs = new IntersectionObserver(
      ([e]) => {
        if (e?.isIntersecting && document.visibilityState === "visible") {
          temporizador ??= setTimeout(() => marcarRef.current(), VISTO_TRAS_MS);
        } else if (temporizador) {
          clearTimeout(temporizador);
          temporizador = null;
        }
      },
      { threshold: 0.5 },
    );
    obs.observe(el);
    return () => {
      obs.disconnect();
      if (temporizador) clearTimeout(temporizador);
    };
  }, [nuevo]);
  const onFocus = () => {
    if (nuevo) marcarRef.current();
  };
  return { ref, onFocus };
}
