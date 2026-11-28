import { create } from "zustand";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import type { Pendiente, TableroSesion } from "@/lib/ia/sesion/tablero";

/**
 * El tablero de cada sesión y los pendientes del vault (`FUN-XL-06`, spec § 5 y
 * § 4.10). ESQUELETO del contrato: lo completa la rama del tablero (persistencia,
 * acciones, `mycelium_tablero`). Se pueden AGREGAR cosas, no cambiar las firmas.
 */
type Estado = {
  tableros: Record<IdSesion, TableroSesion>;
  pendientes: Pendiente[];
  /** Cuántos elementos nuevos (no vistos) tiene el tablero de una sesión. */
  nuevos: (sesion: IdSesion) => number;
};

export const useTablero = create<Estado>()((_set, get) => ({
  tableros: {},
  pendientes: [],
  nuevos: (sesion) => {
    const t = get().tableros[sesion];
    if (!t) return 0;
    return [...t.decisiones, ...t.anotaciones, ...t.propuestas, ...t.fijados].filter((x) => !x.visto).length;
  },
}));
