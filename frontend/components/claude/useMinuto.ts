"use client";
import { useEffect, useState } from "react";

/**
 * La hora, renovada **una vez por minuto** y solo mientras `activo` (hay algo
 * relativo a la hora a la vista: un «hace X» del panel de sesiones, el «en
 * 49 min» de la barra de consumo). No es una animación: es un texto que cambia
 * una vez por minuto, y sin nada relativo a la vista no corre ningún reloj.
 */
export function useMinuto(activo: boolean): number {
  const [ahora, setAhora] = useState(() => Date.now());
  useEffect(() => {
    if (!activo) return;
    const tic = () => setAhora(Date.now());
    // Al activarse, la hora guardada puede ser vieja: se renueva enseguida.
    const primero = setTimeout(tic, 0);
    const cada = setInterval(tic, 60_000);
    return () => {
      clearTimeout(primero);
      clearInterval(cada);
    };
  }, [activo]);
  return ahora;
}
