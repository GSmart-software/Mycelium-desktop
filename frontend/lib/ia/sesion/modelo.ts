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
  ArbolMod,
  Capacidad,
  ClasePaso,
  ComandoDisponible,
  Consumo,
  Diferencia,
  IdAgente,
  IdPaso,
  IdPermiso,
  IdPregunta,
  IdSesion,
  IdTurno,
  ItemPlan,
  ModeloDisponible,
  PedidoPermiso,
  DecisionPlan,
  PreguntaClaude,
  RespuestasPregunta,
  TareaFondo,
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
  | "esperando_respuesta" // Claude le hizo una pregunta (`DEF-229`)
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
  /**
   * Un paso que no es una herramienta, sino algo que Mycelium arma con los
   * eventos: el razonamiento («Pensó · 4 s»), un reintento, el plan
   * («Armó el plan · 3 pasos»), un aviso de la cola («Le avisaste…») o el
   * fin de un subagente («Terminó Explore: …»).
   */
  especial?: EspecialPaso;
  /** El texto de un paso especial: el motivo de un reintento, lo que se avisó. */
  texto?: string;
  /** Para el paso del plan: su tamaño y en qué ítem va (el en curso, o los hechos). */
  plan?: { total: number; posicion: number; primero: boolean };
  /** Se cortó por una interrupción (el turno terminó con el paso en curso). */
  cortado?: boolean;
  /** Para «Enviar ahora»: se cortó para atender el mensaje del usuario (§ 4.9). */
  paraEnviar?: boolean;
  /** Un aviso sin interrumpir: si Claude ya lo vio, o si terminó antes de verlo. */
  aviso?: { id: string; estado: "pendiente" | "visto" | "no_visto" };
};

/** Lo que no es una herramienta pero va en el rastro (ver `Paso.especial`). */
export type EspecialPaso =
  | "pensar"
  | "reintento"
  | "plan"
  | "aviso"
  /**
   * Un subagente terminó (`DEF-222`): «Terminó Explore: <tarea> · 4 pasos · 9 s».
   * `agentes[0]` es el agente; `texto`, su tipo; `objeto`, su tarea; `resumen`,
   * sus pasos y su duración.
   */
  | "agente_fin";

/** De qué es una marca centrada: decide cómo la arma la interfaz (con la hora local). */
export type ClaseMarca =
  | "dia" // «Hoy · 14:20»: `texto` es la fecha local `AAAA-MM-DD`
  | "fin" // «Turno terminado · 48 s»
  | "interrumpido" // «Interrumpido por ti · 14:23»
  | "interrumpido_enviar" // «Interrumpido para enviar tu mensaje · 14:22:40»
  | "modelo" // «Modelo cambiado a Sonnet 4.5 · /model»
  | "modo" // «Modo de permisos: Plan» (`FUN-S-52`)
  | "encargo" // «Subagente · encargado a las 14:22:14»
  | "devolvio"; // «Devolvió el resultado a la sesión · 14:20:52 · 4 pasos · 9 s»

/** De qué es un mensaje del sistema (§ 7). */
export type ClaseSistema = "error" | "limite" | "terminal" | "terminada" | "info";

/** Lo que aparece en la conversación, en orden. */
export type Elemento =
  | { tipo: "marca"; id: string; texto: string; ts: number; clase?: ClaseMarca } // «Hoy · 14:20», «Turno terminado · 48 s», «Interrumpido por ti»
  | { tipo: "usuario"; id: string; turno: IdTurno; texto: string; adjuntos: string[]; ts: number }
  | { tipo: "ia"; id: string; turno: IdTurno; texto: string; completo: boolean; ts: number; agente?: IdAgente }
  | { tipo: "pasos"; id: string; turno: IdTurno; pasos: IdPaso[] } // un rastro: pasos seguidos entre dos globos
  | {
      tipo: "permiso";
      id: IdPermiso;
      turno: IdTurno;
      pedido: PedidoPermiso;
      estado: "pendiente" | "permitido" | "negado";
      ts: number;
      /** El paso que espera el permiso, si el adaptador lo dice. */
      paso?: IdPaso;
      /** El subagente que lo pidió (la compuerta va igual en la conversación de la sesión). */
      agente?: IdAgente;
      /** Quién lo resolvió y cuándo. */
      por?: "usuario" | "regla" | "terminal";
      resuelto?: number;
    }
  /**
   * Una pregunta de Claude (AskUserQuestion, `DEF-229`): una tarjeta en la
   * hifa, como la compuerta de un permiso. Pendiente, se responde ahí;
   * respondida, queda como resumen («Respondiste: …»).
   */
  | {
      tipo: "pregunta";
      id: IdPregunta;
      turno: IdTurno;
      preguntas: PreguntaClaude[];
      estado: "pendiente" | "respondida" | "cerrada";
      ts: number;
      paso?: IdPaso;
      /** El subagente que pregunta (la tarjeta va igual en la conversación de la sesión). */
      agente?: IdAgente;
      /** Un plan para aprobar (ExitPlanMode): el plan en Markdown, si se pudo leer. */
      clase?: "plan";
      plan?: string;
      /** Lo que se respondió, si se sabe (en la pestaña o en la terminal). */
      respuestas?: RespuestasPregunta;
      /** De un plan: si se aprobó o se pidió seguir planificando, y lo que se dijo. */
      decision?: DecisionPlan;
      motivo?: string;
      /** Dónde se resolvió: en la pestaña o en la terminal cruda. */
      por?: "usuario" | "terminal";
      resuelto?: number;
    }
  /**
   * Un comando `/` que corrió la pestaña: se dibuja como lo que escribió la
   * persona (en mono) y, debajo, su salida.
   */
  | {
      tipo: "comando";
      id: string;
      nombre: string;
      argumentos?: string;
      ts: number;
      estado: "corriendo" | "ok" | "error";
      salida?: string;
      error?: string;
      fin?: number;
      /** La orden que lo pidió (para no repetir su error como mensaje del sistema). */
      orden?: string;
      /** Un comando de la consola corrido con `!` (`nombre` es el comando entero). */
      bash?: boolean;
    }
  | {
      tipo: "sistema";
      id: string;
      nivel: "info" | "aviso" | "error";
      texto: string;
      ts: number;
      clase?: ClaseSistema;
      /** El detalle técnico (plegado): el código de un error. */
      detalle?: string;
      /** Hora de vuelta de un límite (ISO 8601). */
      vuelve?: string;
      /** Ya no pide nada (la espera en la terminal se resolvió). */
      resuelto?: boolean;
      /** La pregunta o el plan que no llegó al complemento (`DEF-238`): se lee acá y se responde en la terminal. */
      sinLlegar?: { preguntas: PreguntaClaude[]; version?: string };
    };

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
  destino?: { tipo: "paso"; id: IdPaso } | { tipo: "permiso"; id: IdPermiso } | { tipo: "pregunta"; id: IdPregunta } | { tipo: "agentes" };
  /** Qué situación es (decide cómo se dibuja el objeto y la hora). */
  clase?: ClaseActividad;
  /** La clase del paso en curso: el objeto es un `[[enlace]]`, un comando… */
  clasePaso?: ClasePaso;
  /** Una hora que no es «desde»: la del próximo reintento, la de vuelta de un límite. */
  hora?: number;
  /** Con subagentes: el que se movió último y qué hace («Explore está leyendo …»). */
  agente?: { tipo: string; verbo: string; objeto?: string; clasePaso?: ClasePaso };
  /** En la vista de un subagente: cuántos pasos lleva. */
  pasos?: number;
  /**
   * Mientras trabaja: el minuto (redondeado hacia arriba) del último evento que
   * llegó **después** de que empezó esta actividad (`FUN-M-64`). Sin ella, no
   * llegó nada desde `desde`. Es para «sin novedades hace 6 min»
   * (`tiempoDeActividad`): al minuto, para que la actividad no cambie con cada
   * evento (`DEF-221`), y hacia arriba, para no decir «sin novedades» antes de tiempo.
   */
  novedad?: number;
};

export type ClaseActividad =
  | "conectando"
  | "quieta"
  | "interrumpido"
  | "pensando"
  | "escribiendo"
  | "paso"
  | "agentes"
  | "permiso"
  | "pregunta"
  | "terminal"
  | "reintento"
  | "error"
  | "limite"
  | "terminada"
  | "terminado" // un subagente que ya devolvió su resultado
  | "fondo"; // un subagente que espera algo suyo en segundo plano (`DEF-231`)

export type VistaAgente = {
  id: IdAgente;
  tipoAgente: string;
  tarea: string;
  estado: "trabajando" | "esperando_permiso" | "esperando_respuesta" | "terminado" | "error";
  inicio: number;
  fin?: number;
  pasos: number;
  /** La línea de actividad del agente. */
  actividad?: Actividad;
  padrePaso?: IdPaso;
  transcripcion?: string;
  /** Su conversación en vivo (los eventos con `agente`), para verlo sin transcripción. */
  elementos?: Elemento[];
  duracionMs?: number;
  /** El turno en que lo lanzaron, o en que lo retomaron (para «recientes son los de los dos últimos turnos»). */
  turno?: IdTurno;
  /**
   * Cuándo empezó el tramo de trabajo en curso (o el último), si no es el
   * primero: un agente que terminó y Claude retoma (`SendMessage`) vuelve a
   * trabajar (`DEF-228`). Sin él, el tramo empezó en `inicio`.
   */
  tramo?: number;
  /** Los pasos que llevaba al empezar ese tramo: su «Terminó …» cuenta solo los del tramo. */
  pasosAntes?: number;
};

export type MensajeEnCola = {
  id: string;
  texto: string;
  adjuntos: string[];
  creado: number;
  /** La sesión terminó o falló con el mensaje todavía en cola (§ 4.9). */
  noEnviado?: boolean;
};

export type VistaSesion = {
  id: IdSesion;
  titulo: string;
  servicio?: string;
  versionAdaptador?: string;
  capacidades: Capacidad[];
  estado: EstadoSesion;
  modelo?: string;
  modelos: ModeloDisponible[];
  /** El modo de permisos (`FUN-S-52`), como lo escribe Claude Code (`plan`, `acceptEdits`…). */
  modoPermisos?: string;
  comandos: ComandoDisponible[];
  elementos: Elemento[];
  /** Los pasos de la sesión, por id: se leen con `pasoDe` y `todosLosPasos`. */
  pasos: MapaPasos;
  agentes: Record<IdAgente, VistaAgente>;
  /** Orden de los agentes para la mitad de abajo del panel. */
  ordenAgentes: IdAgente[];
  plan: ItemPlan[];
  permisosPendientes: IdPermiso[];
  /** Las preguntas de Claude sin responder (`DEF-229`), en orden de llegada. */
  preguntasPendientes: IdPregunta[];
  actividad: Actividad;
  consumo: Consumo;
  turnoActual?: IdTurno;
  ultimoTurnoMs?: number;
  creada: number;
  actualizada: number;

  // ── Agregados por la conversación (opcionales; los escribe el reductor) ──
  /** Llegó `hola`: hay adaptador. */
  conectada?: boolean;
  /**
   * El complemento dejó de hablar (`DEF-233`): cuándo lo notó Mycelium. Hasta
   * que vuelva (`local_canal` conectado, o un `hola` de un adaptador nuevo).
   */
  desconectada?: number;
  turnoInicio?: number;
  ultimoTurnoFin?: number;
  /** Última vez que algo avanzó dentro del turno: el «desde» de «Pensando». */
  ultimoAvance?: number;
  /**
   * La hora del último evento que dice que algo pasó (no los informativos:
   * consumo, comandos, modelo…), de la sesión o de un subagente (`FUN-M-64`).
   * De ahí sale `Actividad.novedad`.
   */
  ultimaNovedad?: number;
  /** Las tareas en segundo plano que siguen corriendo (`FUN-M-64`), por orden de inicio. */
  tareasFondo?: TareaFondo[];
  /** La fecha local (`AAAA-MM-DD`) de la última marca de día. */
  ultimoDia?: string;
  /** El turno terminó interrumpido (hasta el próximo mensaje). */
  interrumpido?: number;
  /** `paso`: la pregunta o el plan que espera; mientras ese paso siga, la espera sigue. */
  esperaTerminal?: { desde: number; detalle?: string; paso?: IdPaso };
  reintento?: { intento: number; maximo?: number; aLas?: number; motivo?: string; desde: number; paso: IdPaso };
  error?: { mensaje: string; codigo?: string; ts: number };
  limite?: { ventana: string; vuelve?: string; ts: number };
  terminada?: number;
  /** «Enviar ahora» pidió cortar el turno: la marca dice por qué (§ 4.9). */
  paraEnviar?: boolean;
  /** Turnos en orden de llegada (para los subagentes recientes). */
  turnos?: IdTurno[];
  /**
   * Sube cada vez que cambia un paso de editar o escribir: lo que derivan
   * «Cambios n» (`cambiosDeSesion`) y las notas tocadas (`notasTocadas`) solo
   * se recalcula cuando sube, no con cada paso de la sesión.
   */
  versionCambios?: number;
  /**
   * Una versión por rastro de la conversación (por el id de su elemento
   * `pasos`), que sube cuando cambia uno de sus pasos o un subagente que se ve
   * en él (lanzado por uno de sus pasos o terminado ahí). Un turno cuyos
   * rastros no cambiaron de versión no se vuelve a dibujar (`turnoIgual`).
   * Por rastro y no por turno: un turno largo se parte en varios bloques (un
   * mensaje, una marca en medio) y cada uno se redibuja solo por lo suyo.
   */
  versionesRastro?: Record<string, number>;
};

// ── Los pasos de una sesión, en cubetas ─────────────────────────────────────

/**
 * Los pasos de una sesión, repartidos en `CUBETAS_PASOS` cubetas por un hash
 * del id. Inmutable como el resto de la vista: cambiar un paso copia la lista
 * de cubetas y **una** cubeta, no el mapa entero (una sesión larga tiene miles
 * de pasos y se copiaban todos en cada lote, `DEF-221`).
 */
export type MapaPasos = {
  readonly cubetas: readonly Readonly<Record<IdPaso, Paso>>[];
  /** Cuántos pasos hay. */
  readonly total: number;
};

export const CUBETAS_PASOS = 64;

/** La cubeta de un id (FNV-1a de 32 bits). */
export function cubetaDe(id: IdPaso): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % CUBETAS_PASOS;
}

/**
 * Una cubeta: sin prototipo, para que un id cualquiera (incluso `__proto__`)
 * sea una clave como las demás. `copia`: con las claves de esa otra.
 */
export function cubetaNueva(copia?: Readonly<Record<IdPaso, Paso>>): Record<IdPaso, Paso> {
  const c = Object.create(null) as Record<IdPaso, Paso>;
  return copia ? Object.assign(c, copia) : c;
}

export function pasosVacios(): MapaPasos {
  return { cubetas: Array.from({ length: CUBETAS_PASOS }, () => cubetaNueva()), total: 0 };
}

/** El paso de ese id, si está. */
export function pasoDe(pasos: MapaPasos, id: IdPaso): Paso | undefined {
  const c = pasos.cubetas[cubetaDe(id)];
  return Object.prototype.hasOwnProperty.call(c, id) ? c[id] : undefined;
}

/** Todos los pasos (en el orden de las cubetas, no en el de llegada). */
export function todosLosPasos(pasos: MapaPasos): Paso[] {
  const todos: Paso[] = [];
  for (const c of pasos.cubetas) for (const id in c) todos.push(c[id]);
  return todos;
}

/** Un mapa armado de una lista de pasos (para pruebas y vistas armadas a mano). */
export function mapaDePasos(lista: readonly Paso[]): MapaPasos {
  const cubetas: Record<IdPaso, Paso>[] = Array.from({ length: CUBETAS_PASOS }, () => cubetaNueva());
  let total = 0;
  for (const p of lista) {
    const c = cubetas[cubetaDe(p.id)];
    if (!Object.prototype.hasOwnProperty.call(c, p.id)) total++;
    c[p.id] = p;
  }
  return { cubetas, total };
}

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
    pasos: pasosVacios(),
    agentes: {},
    ordenAgentes: [],
    plan: [],
    permisosPendientes: [],
    preguntasPendientes: [],
    actividad: { verbo: "Conectando", desde: ahora, tono: "quieta" },
    consumo: { limites: [] },
    creada: ahora,
    actualizada: ahora,
  };
}

// ── La interfaz de los otros mods (capacidad `mods`, spec § 10.1) ───────────

/** Una fila de la franja de los mods: la de un mod, con su último dibujo. */
export type FilaMod = { mod: string; arbol: ArbolMod };

/** El panel de un mod (`$.ui.open`), con su último dibujo. */
export type PanelMod = {
  /** El id con el que el mod lo abrió. */
  id: string;
  mod: string;
  titulo?: string;
  /** El último dibujo (sigue aunque el panel ya no esté a la vista). */
  arbol?: ArbolMod;
  /** El ancho, en columnas de terminal, con el que dibujó. */
  columnas?: number;
  /** Si la terminal oculta lo dibuja ahora (solo uno a la vez). */
  aLaVista: boolean;
  /** Se cerró: no vuelve a dibujarse sin su comando. */
  cerrado?: boolean;
  /** El comando que lo abrió, si el adaptador lo vio. */
  comando?: { nombre: string; argumentos?: string };
  /** Cuándo llegó su último dibujo. */
  actualizado: number;
};

/**
 * Lo que dibujan los otros mods en la terminal oculta de una sesión. No es
 * parte de `VistaSesion` a propósito: cambia cada pocos segundos (los relojes
 * de los mods) y, metido ahí, haría volver a dibujar la conversación entera.
 * El store lo guarda aparte (`panelClaudeStore.mods`) y lo arma `reducirMods`.
 */
export type VistaMods = {
  /** La franja, una fila por mod, en el orden de la terminal. */
  banda: FilaMod[];
  /** El ancho de la franja en columnas de terminal. */
  columnasBanda?: number;
  /** Los paneles, en el orden en que aparecieron. */
  paneles: PanelMod[];
  actualizada: number;
};

export function modsVacios(ahora: number): VistaMods {
  return { banda: [], paneles: [], actualizada: ahora };
}
