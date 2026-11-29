import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Deteccion, ResumenSesion } from "@/lib/ia/sesion/comandos";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";

/**
 * El estado de la interfaz que rodea a la conversación de Claude (`FUN-XL-06`,
 * el «cascarón»): cómo dejó el usuario el panel izquierdo y el tablero, cuál
 * fue la última pestaña de Claude, qué hay instalado, la lista de sesiones del
 * vault y cuáles están desprendidas en otra ventana.
 *
 * Lo de la sesión en sí (eventos, conversación, consumo) vive en
 * `panelClaudeStore`; esto es solo de la pestaña. Se persiste lo que es
 * preferencia de forma (proporción del divisor, ancho del panel derecho,
 * paneles plegados); lo que es de
 * esta corrida —detección, lista, ventanas desprendidas— no, porque al
 * reiniciar no vale (las ventanas y los procesos no sobreviven).
 */

/** Qué mitades del panel izquierdo están plegadas (spec § 3.3). */
export type MitadesPlegadas = "" | "ses" | "ag" | "ambas";

/** Lo que espera una sesión recién creada para mandarlo cuando diga `hola`. */
export type PrimerMensaje = { texto: string; adjuntos: string[] };

type Estado = {
  // ── Preferencias de forma (persistidas) ──
  /** Proporción de la mitad de sesiones, 20–80 (%). */
  divisor: number;
  /** El panel izquierdo oculto en su tira de 48px. */
  izqPlegado: boolean;
  mitades: MitadesPlegadas;
  /** El tablero plegado a su tira de 44px. */
  tableroPlegado: boolean;
  /**
   * El ancho del panel derecho (Tablero · Mods), en px, como lo dejó el
   * divisor. Al dibujar se acota a lo que entra (`ANCHO_TABLERO_MIN` y que el
   * chat no baje de `ANCHO_CHAT_MIN`).
   */
  anchoTablero: number;
  /** Id de la última pestaña de Claude usada (para el rail y Ctrl+Alt+C). */
  ultimaPestana: string | null;
  /** La franja de los mods (sobre la línea de actividad) plegada a su cabecera. */
  franjaModsPlegada: boolean;
  /** Qué muestra el panel derecho: el tablero o los paneles de los mods. */
  vistaDerecha: "tablero" | "mods";
  /** Las secciones del tablero plegadas a su cabecera (las mismas en todas las sesiones). */
  seccionesPlegadas: SeccionTablero[];

  // ── De esta corrida ──
  /** `null`: todavía no se preguntó. `"error"`: el comando falló. */
  deteccion: Deteccion | null | "error";
  /** Las sesiones del vault (vivas y anteriores), como las da Rust. */
  resumenes: ResumenSesion[];
  /** Sesiones desprendidas: id → etiqueta de su ventana. */
  desprendidas: Record<IdSesion, string>;
  /** Cuándo se lanzó cada sesión de esta corrida (para «El complemento no respondió»). */
  lanzadas: Record<IdSesion, number>;
  /** El primer mensaje de una sesión nueva, que sale cuando el adaptador saluda. */
  primerMensaje: Record<IdSesion, PrimerMensaje>;
  /** Sesiones de demostración cargadas en esta corrida (modo desarrollo). */
  demos: Record<IdSesion, true>;

  setDivisor: (pct: number) => void;
  setIzqPlegado: (v: boolean) => void;
  setMitades: (m: MitadesPlegadas) => void;
  setTableroPlegado: (v: boolean) => void;
  setAnchoTablero: (px: number) => void;
  setUltimaPestana: (tabId: string | null) => void;
  setFranjaModsPlegada: (v: boolean) => void;
  setVistaDerecha: (v: "tablero" | "mods") => void;
  /** Pliega o despliega una sección del tablero. */
  alternarSeccion: (s: SeccionTablero) => void;
  setDeteccion: (d: Deteccion | null | "error") => void;
  setResumenes: (r: ResumenSesion[]) => void;
  marcarDesprendida: (sesion: IdSesion, label: string | null) => void;
  marcarLanzada: (sesion: IdSesion) => void;
  setPrimerMensaje: (sesion: IdSesion, m: PrimerMensaje | null) => void;
  marcarDemo: (sesion: IdSesion) => void;
};

/** Las secciones del tablero que se pliegan. */
export type SeccionTablero = "por_decidir" | "decisiones" | "anotaciones" | "fijados";

const acotar = (pct: number) => Math.min(80, Math.max(20, Math.round(pct)));

/** El ancho mínimo (y por defecto) del panel derecho, en px. */
export const ANCHO_TABLERO_MIN = 280;
/** Lo mínimo que se le deja al chat al ensanchar el panel derecho, en px. */
export const ANCHO_CHAT_MIN = 420;
/** Un techo absoluto para lo guardado (el tope real depende del ancho de la pestaña). */
const ANCHO_TABLERO_TECHO = 2000;

export const useClaudeUi = create<Estado>()(
  persist(
    (set) => ({
      divisor: 54,
      izqPlegado: false,
      mitades: "",
      tableroPlegado: false,
      anchoTablero: ANCHO_TABLERO_MIN,
      ultimaPestana: null,
      franjaModsPlegada: false,
      vistaDerecha: "tablero",
      seccionesPlegadas: [],
      deteccion: null,
      resumenes: [],
      desprendidas: {},
      lanzadas: {},
      primerMensaje: {},
      demos: {},

      setDivisor: (pct) => set({ divisor: acotar(pct) }),
      setIzqPlegado: (izqPlegado) => set({ izqPlegado }),
      setMitades: (mitades) => set({ mitades }),
      setTableroPlegado: (tableroPlegado) => set({ tableroPlegado }),
      setAnchoTablero: (px) =>
        set({ anchoTablero: Number.isFinite(px) ? Math.min(ANCHO_TABLERO_TECHO, Math.max(ANCHO_TABLERO_MIN, Math.round(px))) : ANCHO_TABLERO_MIN }),
      setUltimaPestana: (ultimaPestana) => set({ ultimaPestana }),
      setFranjaModsPlegada: (franjaModsPlegada) => set({ franjaModsPlegada }),
      setVistaDerecha: (vistaDerecha) => set({ vistaDerecha }),
      alternarSeccion: (sec) =>
        set((s) => ({
          seccionesPlegadas: s.seccionesPlegadas.includes(sec) ? s.seccionesPlegadas.filter((x) => x !== sec) : [...s.seccionesPlegadas, sec],
        })),
      setDeteccion: (deteccion) => set({ deteccion }),
      setResumenes: (resumenes) => set({ resumenes }),
      marcarDesprendida: (sesion, label) =>
        set((s) => {
          const { [sesion]: _, ...resto } = s.desprendidas;
          return { desprendidas: label ? { ...resto, [sesion]: label } : resto };
        }),
      marcarLanzada: (sesion) => set((s) => ({ lanzadas: { ...s.lanzadas, [sesion]: Date.now() } })),
      setPrimerMensaje: (sesion, m) =>
        set((s) => {
          const { [sesion]: _, ...resto } = s.primerMensaje;
          return { primerMensaje: m ? { ...resto, [sesion]: m } : resto };
        }),
      marcarDemo: (sesion) => set((s) => ({ demos: { ...s.demos, [sesion]: true } })),
    }),
    {
      name: "mycelium-claude-ui",
      version: 1,
      partialize: (s) => ({
        divisor: s.divisor,
        izqPlegado: s.izqPlegado,
        mitades: s.mitades,
        tableroPlegado: s.tableroPlegado,
        anchoTablero: s.anchoTablero,
        ultimaPestana: s.ultimaPestana,
        franjaModsPlegada: s.franjaModsPlegada,
        vistaDerecha: s.vistaDerecha,
        seccionesPlegadas: s.seccionesPlegadas,
      }),
    },
  ),
);
