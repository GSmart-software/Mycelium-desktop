import { create } from "zustand";
import type { EventoSesion, IdSesion } from "@/lib/ia/sesion/protocolo";
import { vistaVacia, type VistaSesion } from "@/lib/ia/sesion/modelo";
import { reducir } from "@/lib/ia/sesion/reductor";

/**
 * Las sesiones de IA del panel de Claude (`FUN-XL-06`): una `VistaSesion` por
 * sesión, alimentada por los eventos del protocolo.
 *
 * ESQUELETO del contrato. Lo completa la rama de la conversación: escucha del
 * evento Tauri (`canal.ts`), redibujado desde el registro, cola, órdenes. Las
 * firmas de abajo son el contrato con el cascarón de la pestaña y el tablero:
 * se pueden AGREGAR cosas, no cambiar las que están.
 */
type Estado = {
  sesiones: Record<IdSesion, VistaSesion>;
  /** Aplica eventos (en orden) a su sesión, creándola si hace falta. */
  aplicar: (sesion: IdSesion, eventos: EventoSesion[]) => void;
  /** Quita la vista de memoria (no termina el proceso). */
  olvidar: (sesion: IdSesion) => void;
  /**
   * Notas adjuntas al compositor de cada sesión, todavía sin enviar (rutas del
   * vault). Agregado por la rama del tablero para «Mencionar en el mensaje» del
   * explorador; el compositor las muestra como chips y las vacía al enviar.
   */
  adjuntos: Record<IdSesion, string[]>;
  /** Deja una nota adjunta en el compositor de la sesión (sin repetir). */
  adjuntar: (sesion: IdSesion, ruta: string) => void;
};

export const usePanelClaude = create<Estado>()((set) => ({
  sesiones: {},
  adjuntos: {},
  adjuntar: (sesion, ruta) =>
    set((s) => {
      const previos = s.adjuntos[sesion] ?? [];
      return previos.includes(ruta) ? s : { adjuntos: { ...s.adjuntos, [sesion]: [...previos, ruta] } };
    }),
  aplicar: (sesion, eventos) =>
    set((s) => {
      let v = s.sesiones[sesion] ?? vistaVacia(sesion, Date.now());
      for (const e of eventos) v = reducir(v, e);
      return { sesiones: { ...s.sesiones, [sesion]: v } };
    }),
  olvidar: (sesion) =>
    set((s) => {
      const { [sesion]: _, ...resto } = s.sesiones;
      return { sesiones: resto };
    }),
}));
