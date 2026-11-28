import { create } from "zustand";
import type { EventoSesion, IdSesion } from "@/lib/ia/sesion/protocolo";
import { vistaVacia, type VistaSesion } from "@/lib/ia/sesion/modelo";
import { reducir } from "@/lib/ia/sesion/reductor";
import { sesionDemo } from "@/lib/ia/sesion/demo";
import { EVENTO_TAURI, EVENTO_TAURI_FIN } from "@/lib/ia/sesion/canal";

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
   * Carga la sesión de ejemplo (`sesionDemo`) con ese id: el modo de
   * demostración en desarrollo. (Agregado por el cascarón; lo completa la
   * rama de la conversación.)
   */
  cargarDemo: (sesion: IdSesion) => void;
};

export const usePanelClaude = create<Estado>()((set) => ({
  sesiones: {},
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
  cargarDemo: (sesion) => {
    const eventos = sesionDemo(sesion, Date.now() - 60_000);
    set((s) => {
      let v = vistaVacia(sesion, eventos[0]?.ts ?? Date.now());
      for (const e of eventos) v = reducir(v, e);
      return { sesiones: { ...s.sesiones, [sesion]: v } };
    });
  },
}));

let escuchando = false;

/**
 * Empieza a escuchar los eventos de las sesiones en esta ventana (una vez).
 * ESQUELETO agregado por el cascarón: la pestaña la llama al montarse. La rama
 * de la conversación la completa (redibujado, cola, órdenes pendientes).
 */
export async function iniciarEscuchaPanelClaude(): Promise<void> {
  if (escuchando || typeof window === "undefined") return;
  escuchando = true;
  try {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const ventana = getCurrentWebviewWindow();
    await ventana.listen<{ sesion: IdSesion; eventos: EventoSesion[] }>(EVENTO_TAURI, ({ payload }) =>
      usePanelClaude.getState().aplicar(payload.sesion, payload.eventos),
    );
    await ventana.listen<{ sesion: IdSesion }>(EVENTO_TAURI_FIN, ({ payload }) =>
      usePanelClaude
        .getState()
        .aplicar(payload.sesion, [{ tipo: "chau", sesion: payload.sesion, ts: Date.now(), motivo: "fin del proceso" }]),
    );
  } catch {
    // Fuera de Tauri (o sin permiso de eventos) no hay nada que escuchar.
    escuchando = false;
  }
}
