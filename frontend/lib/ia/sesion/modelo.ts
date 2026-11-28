/**
 * El modelo de vista de una sesión de IA (`FUN-XL-06`): lo que la pestaña de
 * conversación dibuja, derivado de los eventos del protocolo (`protocolo.ts`) por
 * el reductor (`reductor.ts`). Solo tipos.
 *
 * Quién usa qué:
 * - La pestaña y el panel izquierdo (estado, actividad, subagentes, consumo,
 *   permisos pendientes) leen `VistaSesion` de `stores/panelClaudeStore.ts`.
 * - La conversación dibuja `elementos` y `actividad`.
 * - El reductor es el único que escribe una `VistaSesion`.
 */
import type {
  Capacidad,
  ClasePaso,
  ComandoDisponible,
  Consumo,
  Diferencia,
  IdAgente,
  IdPaso,
  IdPermiso,
  IdSesion,
  IdTurno,
  ItemPlan,
  ModeloDisponible,
  PedidoPermiso,
} from "./protocolo";

/** Estado de la sesión, dicho con palabras en la interfaz (spec § 7). */
export type EstadoSesion =
  | "sin_conexion" // todavía no llegó `hola`, o el adaptador se fue
  | "arrancando"
  | "quieta"
  | "pensando"
  | "escribiendo"
  | "ejecutando" // hay un paso en curso
  | "esperando_agentes"
  | "esperando_permiso"
  | "esperando_terminal"
  | "reintentando"
  | "error"
  | "limite"
  | "terminada";

/** Un paso del rastro (spec § 4.2). Los agrupados son varios pasos de la misma clase seguidos. */
export type Paso = {
  id: IdPaso;
  turno: IdTurno;
  herramienta: string;
  clase: ClasePaso;
  objeto?: string;
  entrada?: unknown;
  inicio: number;
  fin?: number;
  estado: "en_curso" | "ok" | "error" | "negado";
  resumen?: string;
  salida?: string;
  diferencia?: Diferencia;
  /** Subagentes lanzados por este paso. */
  agentes?: IdAgente[];
  agente?: IdAgente;
};

/** Lo que aparece en la conversación, en orden. */
export type Elemento =
  | { tipo: "marca"; id: string; texto: string; ts: number } // «Hoy · 14:20», «Turno terminado · 48 s», «Interrumpido por ti»
  | { tipo: "usuario"; id: string; turno: IdTurno; texto: string; adjuntos: string[]; ts: number }
  | { tipo: "ia"; id: string; turno: IdTurno; texto: string; completo: boolean; ts: number; agente?: IdAgente }
  | { tipo: "pasos"; id: string; turno: IdTurno; pasos: IdPaso[] } // un rastro: pasos seguidos entre dos globos
  | { tipo: "permiso"; id: IdPermiso; turno: IdTurno; pedido: PedidoPermiso; estado: "pendiente" | "permitido" | "negado"; ts: number }
  | { tipo: "sistema"; id: string; nivel: "info" | "aviso" | "error"; texto: string; ts: number };

/** La línea de actividad (spec § 4.3): el presente, armado con eventos. */
export type Actividad = {
  /** Verbo y objeto ya listos para mostrar: «Leyendo», «docs/Bandeja de entrada.md». */
  verbo: string;
  objeto?: string;
  /** Detalle extra: «Explore está leyendo …», «la API está sobrecargada». */
  detalle?: string;
  desde: number;
  tono: "normal" | "aviso" | "error" | "quieta";
  /** A qué lleva un clic: un paso, la compuerta o la mitad de subagentes. */
  destino?: { tipo: "paso"; id: IdPaso } | { tipo: "permiso"; id: IdPermiso } | { tipo: "agentes" };
};

export type VistaAgente = {
  id: IdAgente;
  tipoAgente: string;
  tarea: string;
  estado: "trabajando" | "esperando_permiso" | "terminado" | "error";
  inicio: number;
  fin?: number;
  pasos: number;
  /** La línea de actividad del agente. */
  actividad?: Actividad;
  padrePaso?: IdPaso;
  transcripcion?: string;
};

export type MensajeEnCola = { id: string; texto: string; adjuntos: string[]; creado: number };

export type VistaSesion = {
  id: IdSesion;
  titulo: string;
  servicio?: string;
  versionAdaptador?: string;
  capacidades: Capacidad[];
  estado: EstadoSesion;
  modelo?: string;
  modelos: ModeloDisponible[];
  comandos: ComandoDisponible[];
  elementos: Elemento[];
  pasos: Record<IdPaso, Paso>;
  agentes: Record<IdAgente, VistaAgente>;
  /** Orden de los agentes para la mitad de abajo del panel. */
  ordenAgentes: IdAgente[];
  plan: ItemPlan[];
  permisosPendientes: IdPermiso[];
  actividad: Actividad;
  consumo: Consumo;
  cola: MensajeEnCola[];
  turnoActual?: IdTurno;
  ultimoTurnoMs?: number;
  creada: number;
  actualizada: number;
};

/** Una `VistaSesion` nueva, antes de cualquier evento. */
export function vistaVacia(id: IdSesion, ahora: number): VistaSesion {
  return {
    id,
    titulo: "Nueva sesión",
    capacidades: [],
    estado: "sin_conexion",
    modelos: [],
    comandos: [],
    elementos: [],
    pasos: {},
    agentes: {},
    ordenAgentes: [],
    plan: [],
    permisosPendientes: [],
    actividad: { verbo: "Conectando", desde: ahora, tono: "quieta" },
    consumo: { limites: [] },
    cola: [],
    creada: ahora,
    actualizada: ahora,
  };
}
