/**
 * El tablero de la sesión y los pendientes del vault (`FUN-XL-06`, spec § 5 y
 * § 4.10). Solo tipos: el store (`stores/tableroStore.ts`), la herramienta MCP
 * `mycelium_tablero` y la interfaz los comparten.
 *
 * - **Tablero**: de cada sesión. Memoria de trabajo de corto plazo: decisiones,
 *   anotaciones y fijados.
 * - **Pendientes**: del vault, los mismos en todas las sesiones.
 * Lo que deba durar se **lleva al vault** como nota (spec § 5.4).
 */
import type { IdSesion } from "./protocolo";

export type Autor = "usuario" | "ia";

type BaseItem = {
  id: string;
  autor: Autor;
  creado: number;
  /** Sesión donde nació (para «en «Auditoría de huérfanas»»). */
  sesion?: IdSesion;
  /** Ya visto por el usuario (lo nuevo lleva la barra de glow). */
  visto: boolean;
  /** Si se llevó al vault: la ruta de la nota. */
  enVault?: string;
  /**
   * Lo escribió el usuario y la IA ya lo leyó con `leer` (lo no leído va marcado
   * «nuevo del usuario» en lo que recibe la IA). Agregado por la rama del tablero.
   */
  leidoPorIa?: boolean;
  /** Descartado (ms): no se muestra ni se le da a la IA, pero queda en el archivo. */
  descartado?: number;
};

export type Decision = BaseItem & { tipo: "decision"; texto: string; porque?: string };
export type Anotacion = BaseItem & { tipo: "anotacion"; texto: string };
/** Una propuesta de la IA para llevar algo al vault, que el usuario acepta o descarta. */
export type Propuesta = BaseItem & { tipo: "propuesta"; sobre: string; destino: string; texto: string };

export type Fijado =
  | (BaseItem & {
      tipo: "fijado_nota";
      ruta: string;
      motivo?: string;
      estado?: "ok" | "en_papelera" | "no_existe";
      /** La ruta anterior si la nota se renombró o movió y el usuario todavía no lo vio. */
      renombradaDesde?: string;
    })
  | (BaseItem & { tipo: "fijado_mensaje"; mensaje: string; extracto: string });

export type TableroSesion = {
  sesion: IdSesion;
  decisiones: Decision[];
  anotaciones: Anotacion[];
  propuestas: Propuesta[];
  fijados: Fijado[];
};

export type Pendiente = BaseItem & {
  texto: string;
  hecho: boolean;
  hechoEn?: number;
  /** «para después», o el título de la sesión de origen. */
  origen?: string;
};

/** Acciones de `mycelium_tablero` (la IA) — el usuario hace lo mismo desde la interfaz. */
export type AccionTablero =
  | { accion: "leer" }
  | { accion: "decidir"; texto: string; porque?: string }
  | { accion: "anotar"; texto: string }
  | { accion: "fijar"; ruta: string; motivo: string } // fija una nota o archivo «para mirar»
  | { accion: "desfijar"; ruta: string } // solo lo que fijó la IA; si no, FIJADO_POR_USUARIO
  | { accion: "pendiente"; texto: string }
  | { accion: "completar"; id: string }
  | { accion: "proponer"; sobre: string; destino: string; texto: string };
