import { create } from "zustand";

/**
 * Soltar notas en el compositor del panel de Claude (`FUN-XL-06`, spec § 4.7):
 * «Suelta para adjuntar» y un chip.
 *
 * Es el mismo problema que `FUN-S-43` resolvió para la consola
 * (`lib/consolaSoltar.ts`): el árbol del explorador arrastra con dnd-kit
 * (eventos de puntero, no HTML5), así que el compositor no recibe nada. El
 * explorador ubica el compositor bajo el puntero por geometría
 * ({@link claudeEnPunto}), publica el destino en {@link useClaudeDestino} para
 * que se vea la indicación y, al soltar, adjunta la nota
 * ({@link alSoltarEnClaude}). Las pestañas, los otros archivos y los enlaces
 * (arrastre HTML5) los atiende el propio compositor.
 *
 * Liviano a propósito: lo importa el explorador, que se carga siempre.
 */

/** Atributo del área del compositor que acepta notas: su valor es el id de la sesión. */
export const ATRIBUTO_SOLTAR = "data-claude-soltar";

/** El compositor sobre el que está el puntero mientras se arrastra desde el explorador. */
export const useClaudeDestino = create<{ sesion: string | null; fijar: (sesion: string | null) => void }>(
  (set, get) => ({
    sesion: null,
    fijar: (sesion) => {
      if (get().sesion !== sesion) set({ sesion });
    },
  }),
);

/** El compositor de Claude bajo un punto de pantalla, por geometría (como `consolaEnPunto`). */
export function claudeEnPunto(x: number, y: number): string | null {
  if (typeof document === "undefined") return null;
  for (const el of document.querySelectorAll<HTMLElement>(`[${ATRIBUTO_SOLTAR}]`)) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    return el.getAttribute(ATRIBUTO_SOLTAR);
  }
  return null;
}

type Adjuntar = (sesion: string, ruta: string) => void;
let adjuntar: Adjuntar | null = null;

/** Lo registra el store del panel (así el explorador no importa el store entero). */
export function registrarAdjuntarClaude(fn: Adjuntar | null): void {
  adjuntar = fn;
}

/** Soltar una nota (ruta relativa al vault) en el compositor de una sesión. */
export function alSoltarEnClaude(sesion: string, ruta: string): void {
  adjuntar?.(sesion, ruta);
}
