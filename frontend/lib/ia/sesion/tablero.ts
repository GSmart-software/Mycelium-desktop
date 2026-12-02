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

export type Decision = BaseItem & {
  tipo: "decision";
  texto: string;
  porque?: string;
  /** Si nació de responder una de «Por decidir»: la pregunta (el contexto de la decisión). */
  pregunta?: string;
};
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

/**
 * Una decisión que la IA deja **para el usuario** («Por decidir»):
 * una pregunta de su respuesta que no pausa la sesión y que, si no, quedaría
 * perdida en el historial. Agregado por la rama «por decidir».
 */
export type PorDecidir = BaseItem & {
  tipo: "por_decidir";
  /** La pregunta, corta. */
  pregunta: string;
  /** Por qué importa, qué depende de esto. */
  contexto?: string;
  /** Las opciones, si Claude las propuso. */
  opciones?: string[];
  /** La opción que recomienda Claude: su índice en `opciones` (desde 0) o un texto. */
  recomendacion?: number | string;
  /**
   * `abierta`: espera al usuario. `respondida`: el usuario respondió desde el
   * tablero (y se le mandó a Claude). `resuelta`: la cerró la IA con `resolver`.
   * `descartada`: el usuario la descartó.
   */
  estado: "abierta" | "respondida" | "resuelta" | "descartada";
  respuesta?: string;
  respondidaEn?: number;
  resueltaPor?: "usuario" | "ia";
  /** El globo de la conversación donde la planteó (id del elemento `ia`), si se sabe. */
  mensaje?: string;
};

/**
 * Una comprobación que la IA deja **para el usuario** («Para comprobar»,
 * `FUN-M-62`): algo que solo él puede verificar (probarlo en la app, mirarlo).
 * El usuario la marca ✓ o ✗ con un comentario opcional y **solo queda
 * anotado**: no se le manda nada a Claude, que lo ve al `leer` (NUEVO).
 */
export type Comprobacion = BaseItem & {
  tipo: "comprobacion";
  /** Qué mirar y qué debería pasar. */
  texto: string;
  /** El grupo de la llamada que la dejó: todas las de una llamada comparten id. */
  grupo: string;
  /** A qué se refiere el grupo (un título corto, una nota), si la IA lo dio. */
  titulo?: string;
  /** `ok`: funciona. `falla`: no funciona. Sin resultado, espera al usuario. */
  resultado?: "ok" | "falla";
  comentario?: string;
  /** Cuándo la marcó el usuario (o la reabrió). */
  marcadaEn?: number;
  /** El usuario la reabrió después de que la IA leyera su resultado. */
  reabierta?: boolean;
};

/**
 * «En curso» (`FUN-M-63`): lo que Claude está haciendo y lo que quedó abierto
 * (hilos, próximos pasos, qué espera del usuario). **Una sola entrada viva**
 * que la IA reemplaza con `en_curso` cuando cambia el rumbo; no es una lista.
 * Se le devuelve a Claude al compactar o retomar la sesión.
 */
export type EnCurso = {
  texto: string;
  /** Cuándo lo escribió la IA por última vez. */
  actualizado: number;
  /** Ya visto por el usuario (lo nuevo lleva la barra de glow). */
  visto: boolean;
};

export type TableroSesion = {
  sesion: IdSesion;
  /** «En curso» (`FUN-M-63`), si la IA lo dejó. */
  enCurso?: EnCurso;
  decisiones: Decision[];
  anotaciones: Anotacion[];
  propuestas: Propuesta[];
  fijados: Fijado[];
  /** Las decisiones pendientes del usuario. Opcional: los tableros guardados antes no la tienen. */
  porDecidir?: PorDecidir[];
  /** «Para comprobar» (`FUN-M-62`). Opcional: los tableros guardados antes no la tienen. */
  comprobaciones?: Comprobacion[];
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
  | { accion: "proponer"; sobre: string; destino: string; texto: string }
  /** Deja una decisión para el usuario («Por decidir»); `mensaje` lo agrega la app, no la IA. */
  | { accion: "preguntar"; pregunta: string; contexto?: string; opciones?: string[]; recomendacion?: number | string; mensaje?: string }
  /** Cierra una decisión pendiente (la resolvió sola, o el usuario respondió en el chat). */
  | { accion: "resolver"; id: string; respuesta?: string }
  /** Deja pasos «Para comprobar» (`FUN-M-62`), agrupados bajo `titulo` si lo hay. */
  | { accion: "comprobar"; pasos: string[]; titulo?: string }
  /** Quita una comprobación suya, o un grupo entero, por su id. */
  | { accion: "retirar"; id: string }
  /** Reemplaza «En curso» (`FUN-M-63`): el estado del trabajo, breve. */
  | { accion: "en_curso"; texto: string };
