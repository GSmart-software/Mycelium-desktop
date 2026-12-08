/**
 * Los comandos Tauri del panel de Claude (`FUN-XL-06`): el contrato entre la
 * interfaz y `src-tauri/src/panel_claude/`. La interfaz llama **solo** a estas
 * funciones; los nombres y las formas los implementa Rust tal cual.
 */
import { invoke } from "@tauri-apps/api/core";
import type { EventoSesion, IdSesion, OrdenSesion } from "./protocolo";

/** Qué hay instalado (spec § 7: «Sin Claude Code», «Sin sesión iniciada»). */
export type Deteccion = {
  instalado: boolean;
  ruta?: string;
  version?: string;
  /** `null` si no se pudo saber. */
  sesionIniciada: boolean | null;
};

/** Una sesión del vault, viva o anterior (spec § 3.3). */
export type ResumenSesion = {
  id: IdSesion;
  titulo: string;
  /** ms desde la época. */
  creada: number;
  actualizada: number;
  /** Viva: tiene proceso en esta app. */
  viva: boolean;
  /** Lanzada desde el panel (tiene registro de eventos) o solo de Claude Code (anterior). */
  origen: "panel" | "claude";
};

export type OpcionesSesion = {
  vault: string;
  /** Para retomar una anterior (`--resume`). */
  retomar?: IdSesion;
  modelo?: string;
  /** El nombre de una sesión nueva (`FUN-S-53`): el de la sesión de Claude Code. */
  nombre?: string;
};

export const panelClaude = {
  detectar: () => invoke<Deteccion>("claude_detectar"),
  /** Lanza Claude Code en un PTY oculto y devuelve el id (uuid) de la sesión. */
  crear: (op: OpcionesSesion) => invoke<IdSesion>("claude_sesion_crear", { opciones: op }),
  ordenar: (sesion: IdSesion, orden: OrdenSesion) => invoke<void>("claude_ordenar", { sesion, orden }),
  terminar: (sesion: IdSesion) => invoke<void>("claude_sesion_terminar", { sesion }),
  /** Las sesiones del vault: las del panel y las anteriores de Claude Code (`~/.claude/projects/<proyecto>/`). */
  listar: (vault: string) => invoke<ResumenSesion[]>("claude_sesiones", { vault }),
  /** Los eventos registrados de una sesión del panel, para redibujarla. */
  registro: (sesion: IdSesion) => invoke<EventoSesion[]>("claude_registro", { sesion }),
  /**
   * La transcripción de un subagente (`<sesión>/subagents/agent-<id>.jsonl`),
   * traducida a eventos del protocolo por Rust.
   */
  agente: (vault: string, sesion: IdSesion, agente: string) =>
    invoke<EventoSesion[]>("claude_agente", { vault, sesion, agente }),
  /** El id del PTY oculto, para «Ver la terminal cruda» (se abre como una consola). */
  terminalCruda: (sesion: IdSesion) => invoke<string>("claude_terminal_cruda", { sesion }),
  /**
   * Agregado: la clave con que llegan a esta ventana los eventos del panel
   * (`clave` en el cuerpo de `EVENTO_TAURI*` y del aviso de «Desprender»). Un
   * evento sin ella no lo mandó Rust: se descarta (ver `canal.ts`).
   */
  claveEventos: () => invoke<string>("claude_clave_eventos"),
  renombrar: (sesion: IdSesion, titulo: string) => invoke<void>("claude_renombrar", { sesion, titulo }),
  /**
   * «Borrar sesión»: la termina si está viva y borra su registro, su entrada del
   * índice, su tablero y la transcripción de Claude Code (con sus subagentes).
   * Solo una sesión del vault de esta ventana. Ya no se puede retomar.
   */
  borrar: (vault: string, sesion: IdSesion) => invoke<void>("claude_borrar_sesion", { vault, sesion }),
  /**
   * «Desprender»: la ventana que llama pasa a recibir los eventos de la sesión.
   * Lo puede hacer la ventana del vault (para traerla de vuelta) o la ventana
   * propia de esa sesión, abierta desde ella. Si esa se cierra, vuelven a la del vault.
   */
  adoptar: (sesion: IdSesion) => invoke<void>("claude_sesion_adoptar", { sesion }),
};
