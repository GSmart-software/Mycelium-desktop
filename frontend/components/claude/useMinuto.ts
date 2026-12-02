"use client";
import { useSyncExternalStore } from "react";

/**
 * La hora, renovada **una vez por minuto** y solo mientras `activo` (hay algo
 * relativo a la hora a la vista: un «hace X» del panel de sesiones, el «en
 * 49 min» de la barra de consumo, lo que lleva un paso en curso). No es una
 * animación: es un texto que cambia una vez por minuto, y sin nada relativo a
 * la vista no corre ningún reloj.
 *
 * Un solo reloj para todos (`FUN-M-64`): cada componente que lo usa se suscribe
 * al mismo temporizador, que corre solo mientras haya alguno suscrito y da el
 * minuto al cambiar el minuto del reloj. Así diez pasos en curso, la línea de
 * actividad y el panel de sesiones no son diez relojes (`DEF-221`).
 */
export function useMinuto(activo: boolean): number {
  return useSyncExternalStore(activo ? suscribir : sinReloj, leer, leer);
}

let ahora = Date.now();
const oyentes = new Set<() => void>();
let reloj: ReturnType<typeof setTimeout> | undefined;

const leer = () => ahora;
const sinReloj = () => () => {};

function tic() {
  ahora = Date.now();
  programar();
  for (const o of [...oyentes]) o();
}

/** El próximo tic, al cambiar el minuto del reloj (un poco después, para caer ya en él). */
function programar() {
  reloj = setTimeout(tic, 60_000 - (Date.now() % 60_000) + 20);
}

function suscribir(oyente: () => void) {
  oyentes.add(oyente);
  if (oyentes.size === 1) {
    // Al activarse, la hora guardada puede ser vieja: se renueva enseguida
    // (React vuelve a leerla al suscribirse y redibuja si cambió).
    ahora = Date.now();
    programar();
  }
  return () => {
    oyentes.delete(oyente);
    if (oyentes.size === 0 && reloj !== undefined) {
      clearTimeout(reloj);
      reloj = undefined;
    }
  };
}
