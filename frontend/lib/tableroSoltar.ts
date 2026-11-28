/**
 * Soltar una nota del explorador en la sección Fijados del tablero del panel de
 * Claude (`FUN-XL-06`, spec § 5.5: «Suelta para fijar»).
 *
 * El árbol arrastra con dnd-kit, no con HTML5, así que —como con la consola
 * (`lib/consolaSoltar.ts`)— el destino se encuentra por geometría: cada sección
 * Fijados visible lleva `[data-tablero-soltar="<sesión>"]`. El explorador
 * publica el destino mientras se arrastra (para el «Suelta para fijar») y al
 * soltar fija la nota. Las pestañas y los archivos que no son notas llegan por
 * HTML5 y los atiende la propia sección.
 */
import { create } from "zustand";

export const useTableroDestino = create<{ sesion: string | null; fijar: (sesion: string | null) => void }>()((set) => ({
  sesion: null,
  fijar: (sesion) => set((s) => (s.sesion === sesion ? s : { sesion })),
}));

/** La sesión cuya sección Fijados está bajo el punto, si hay. */
export function tableroEnPunto(x: number, y: number): string | null {
  if (typeof document === "undefined") return null;
  for (const el of document.querySelectorAll<HTMLElement>("[data-tablero-soltar]")) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    return el.dataset.tableroSoltar ?? null;
  }
  return null;
}
