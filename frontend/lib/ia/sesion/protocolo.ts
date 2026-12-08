/**
 * El protocolo de sesiones de IA de Mycelium (`FUN-XL-06`).
 *
 * Es el idioma común entre la pestaña de conversación y **cualquier** servicio de
 * IA ([[La IA de Mycelium no depende de un solo servicio]]): la pestaña solo
 * entiende esto, y un **adaptador** por servicio traduce en los dos sentidos. Para
 * Claude Code el adaptador es el mod que va **dentro de la app**
 * (`src-tauri/recursos/mod-claude/`, cargado con `--plugin-dir`; ver `canal.ts`):
 * corre dentro de Claude Code y manda estos eventos, no «lo que Claude le da».
 *
 * Reglas del contrato:
 * - **Versionado**: `PROTOCOLO_VERSION`. Un campo nuevo opcional no sube la mayor;
 *   quitar o cambiar el sentido de uno, sí. Lo desconocido se ignora (un adaptador
 *   más nuevo no rompe una pestaña más vieja).
 * - **Capacidades**: el adaptador declara qué sabe hacer en `hola`; la pestaña
 *   monta solo los bloques cuya capacidad está.
 * - **Observar es gratis**: todo lo que viaja aquí son eventos que ya ocurren en
 *   la sesión; ninguno lo escribe el modelo ni cuesta tokens.
 * - **Rutas** relativas al vault con `/` cuando el objeto es del vault; absolutas
 *   si no lo es (la pestaña decide si es un `[[enlace]]`).
 * - **Horas** en milisegundos desde la época (`Date.now()`).
 *
 * Solo tipos: no importa nada ni tiene efectos.
 */

export const PROTOCOLO_VERSION = "1.0.0";

/** Lo que un adaptador puede declarar (spec § 4.0). */
export type Capacidad =
  | "conversacion" // mensajes de las dos partes, con streaming
  | "herramientas" // pasos del proceso (tool.call)
  | "cambios" // diferencias de las ediciones
  | "estado" // estado de la sesión (quieta, trabajando…)
  | "consumo" // contexto, límites, tokens, costo
  | "permisos" // pedir y responder permisos desde la pestaña
  | "escribir" // enviar mensajes
  | "interrumpir" // cortar el turno
  | "avisar" // inyectar un aviso en el turno sin cortarlo (a confirmar)
  | "modelo" // ver y cambiar el modelo
  | "modo_permisos" // ver y cambiar el modo de permisos (normal, aceptar ediciones, plan, auto)
  | "comandos" // listar y correr comandos `/`
  | "tareas" // el plan nativo (TodoWrite)
  | "agentes" // subagentes
  | "sesiones" // listar sesiones anteriores y retomarlas
  | "avisos" // reintentos, errores, límites
  | "mods" // la interfaz de los otros mods del servicio (franja y paneles), en `ui_mod`; se pide con `mods_suscribir`
  | "mods_pulsar" // pulsar los botones de esos mods desde la pestaña (`mods_pulsar`); sin ella, se dibujan deshabilitados
  | "bash" // el modo `!` de la consola desde el compositor (orden `bash`)
  | "preguntas"; // las preguntas de Claude (AskUserQuestion) se responden en la pestaña (`pregunta`, `responder_pregunta`)

/** Identificadores. */
export type IdSesion = string;
export type IdTurno = string;
export type IdPaso = string; // una herramienta (tool_use id)
export type IdAgente = string;
export type IdPermiso = string;
export type IdPregunta = string;

/** Qué clase de herramienta es un paso: decide el nodo y el verbo (spec § 4.2). */
export type ClasePaso =
  | "leer"
  | "buscar"
  | "editar" // Edit, MultiEdit
  | "escribir" // Write (crear o reemplazar)
  | "ejecutar" // Bash
  | "web" // WebFetch, WebSearch
  | "plan" // TodoWrite
  | "agente" // lanzar un subagente (Task/Agent)
  | "mcp" // herramienta de un servidor MCP
  | "otro";

/** Una diferencia de una edición, ya calculada por el adaptador. */
export type Diferencia = {
  ruta: string;
  /** Líneas con su marca; `numero` es el de la línea en el archivo nuevo (o viejo si se quitó). */
  lineas: { tipo: "+" | "-" | " "; texto: string; numero?: number }[];
  agregadas: number;
  quitadas: number;
  /** Si `lineas` se recortó: cuántas tendría entera (para «se muestran 400 de N»). */
  total?: number;
};

export type ItemPlan = { texto: string; estado: "pendiente" | "en_curso" | "hecho"; forma_activa?: string };

export type LimiteUso = {
  /** `cinco_horas`, `semana` u otro que informe el servicio (se muestra con su nombre). */
  ventana: "cinco_horas" | "semana" | string;
  /** 0–100, puede pasar de 100. */
  usado: number;
  /** ISO 8601. */
  reinicia?: string;
};

export type Consumo = {
  /** Porcentaje del contexto usado, 0–100. */
  contexto?: number;
  tokens?: number;
  /** Costo estimado en dólares (no es la factura). */
  costo_usd?: number;
  /** Vacío hasta la primera respuesta del servicio. */
  limites: LimiteUso[];
};

export type ComandoDisponible = {
  nombre: string; // sin la barra
  descripcion?: string;
  origen: "servicio" | "skill" | "plugin" | "propio";
  argumentos?: string;
  /** Con origen `plugin`: el mod que lo agregó, si el servicio lo sabe (para abrir su panel). */
  mod?: string;
};

export type ModeloDisponible = { id: string; nombre: string; descripcion?: string };

/**
 * El modo de permisos de Claude Code, como lo escriben sus ajustes. La pestaña
 * ofrece cambiar a los cuatro primeros; los otros solo se muestran.
 */
export type ModoPermisos = "default" | "acceptEdits" | "plan" | "auto" | "bypassPermissions" | "dontAsk";

/** Lo que pide un permiso, para mostrarlo en la compuerta (spec § 4.5). */
export type PedidoPermiso = {
  herramienta: string;
  clase: ClasePaso;
  /** Lo que se aprueba, entero: el comando, la ruta, la URL (de un MCP, «servidor · herramienta»). */
  resumen: string;
  /** Si es una edición, la diferencia propuesta. */
  diferencia?: Diferencia;
  /** Una edición de la que no se pudo armar la diferencia: se dice «sin vista previa del cambio». */
  sin_vista_previa?: boolean;
  /**
   * El archivo que toca, siempre visible en la compuerta: relativo si está en el
   * vault, absoluto si no; `avisos` para lo de fuera del vault o de configuración.
   */
  ruta?: { texto: string; en_vault: boolean; avisos?: string[] };
  /**
   * Si se ofrece «Permitir siempre en esta sesión» y qué cubre (lo decide el
   * adaptador, que conoce el vault). Sin él, el botón no aparece.
   */
  siempre?: { etiqueta: string };
  entrada?: unknown;
};

/**
 * Una pregunta que Claude le hace a la persona (AskUserQuestion, `DEF-229`):
 * se elige una opción (o varias, con `multiple`), o se escribe otra respuesta
 * («Otro», siempre). `forma`: una pregunta de solo texto o de un número (las
 * traen algunas versiones del servicio); sin ella, se elige.
 */
export type PreguntaClaude = {
  /** La pregunta entera: es también la clave de su respuesta. */
  pregunta: string;
  /** Un rótulo corto («Biblioteca»). */
  encabezado?: string;
  /** Una línea de ayuda bajo la pregunta. */
  ayuda?: string;
  opciones: { etiqueta: string; descripcion?: string; vista_previa?: string }[];
  multiple: boolean;
  forma?: "texto" | "numero";
  min?: number;
  max?: number;
  incremento?: number;
  unidad?: string;
};

/** Las respuestas: pregunta → respuesta (varias elegidas, unidas por «, »). */
export type RespuestasPregunta = Record<string, string>;

/** Lo que se decide de un plan (ExitPlanMode): aprobarlo, o que Claude siga planificando. */
export type DecisionPlan = "aprobar" | "seguir";

/** Lo que manda la pestaña al responder una tarjeta: las respuestas de las preguntas, o la decisión del plan. */
export type RespuestaATarjeta = { respuestas: RespuestasPregunta } | { plan: DecisionPlan; motivo?: string };

/**
 * Una tarea en segundo plano (`FUN-M-64`): un comando lanzado con
 * `run_in_background` (o pasado al fondo con Ctrl+B), un monitor u otra que el
 * motor informe. Los subagentes en segundo plano no: van como agentes.
 */
export type TareaFondo = {
  id: string;
  clase: "comando" | "monitor" | "otra";
  /** El comando (o la dirección que vigila un monitor), recortado. */
  comando?: string;
  /** Lo que dijo Claude que hace («Levantar el servidor»). */
  descripcion?: string;
  /** Desde cuándo corre (ms): el inicio de su paso, o cuando se vio por primera vez. */
  desde: number;
  /** El subagente que la lanzó. */
  agente?: IdAgente;
};

// ── Adaptador → Mycelium ─────────────────────────────────────────────────────

type Base = { sesion: IdSesion; ts: number };

/**
 * Un nodo del árbol de dibujo de un mod (el `RenderElement` de Claude Code, como
 * dato): `Box`, `Text`, `Button`… con sus props e hijos; en un botón, de qué mod
 * es (`press.mod`; su dirección es `props.key`). `engine` marca el lugar de lo
 * que dibuja el propio motor: se ignora. Lo que la pestaña no conoce se avisa,
 * no se adivina (`components/claude/mods/traducir.ts`).
 */
export type ArbolMod =
  | string
  | { type: string; props?: Record<string, unknown>; children?: ArbolMod[]; press?: { mod: string }; ref?: number };

/** Una fila de la franja de los mods: la de un mod, con su árbol. */
export type FilaModEvento = { mod: string; arbol: ArbolMod };

export type EventoSesion =
  /** Primer evento de una conexión. */
  | (Base & {
      tipo: "hola";
      protocolo: string;
      servicio: string; // "claude-code"
      version_servicio?: string;
      version_adaptador: string;
      capacidades: Capacidad[];
      cwd?: string;
      modelo?: string;
      titulo?: string;
    })
  | (Base & { tipo: "titulo"; titulo: string })
  | (Base & { tipo: "modelo"; modelo: string; disponibles?: ModeloDisponible[] })
  /**
   * El modo de permisos de la sesión (`FUN-S-52`): al conectar y en cada cambio
   * (la orden `modo_permisos`, Shift+Tab en la terminal cruda, Claude que sale
   * del plan). Un modo que esta versión no conoce llega tal cual.
   */
  | (Base & { tipo: "modo_permisos"; modo: ModoPermisos | (string & {}) })
  | (Base & { tipo: "comandos"; comandos: ComandoDisponible[] })
  /** El usuario (o la pestaña) mandó un mensaje; abre un turno. */
  | (Base & { tipo: "mensaje_usuario"; turno: IdTurno; texto: string; adjuntos?: string[] })
  | (Base & { tipo: "turno_inicio"; turno: IdTurno; agente?: IdAgente })
  /**
   * La pestaña corrió un comando `/` (orden `comando`, o un `enviar` cuyo texto
   * es un comando): se ve como lo que escribió la persona. `comando` lo une con
   * su `comando_fin`; `orden` es el id de la orden que lo pidió. Si el comando
   * abre un turno (un skill, `/compact`), llegan además sus eventos de siempre,
   * sin otro `mensaje_usuario`.
   */
  | (Base & {
      tipo: "comando_inicio";
      comando: string;
      nombre: string;
      argumentos?: string;
      orden?: string;
      /**
       * Agregado (modo `!`): `bash` es un comando de la consola corrido con `!`
       * (orden `bash`, o escrito en la terminal cruda); `nombre` es el comando
       * entero, tal cual, y se ve como `!nombre`. Sin `clase`, un comando `/`.
       */
      clase?: "bash";
    })
  /**
   * Terminó el comando. `salida`: lo que mostró como texto (la tabla de
   * `/context`), recortada; `error`: por qué falló, en palabras.
   */
  | (Base & { tipo: "comando_fin"; comando: string; ok: boolean; salida?: string; error?: string })
  /** Texto de la IA: `delta` va sumando; `fin` cierra ese bloque de texto (un globo). */
  | (Base & { tipo: "texto"; turno: IdTurno; bloque: string; delta: string; fin?: boolean; agente?: IdAgente })
  | (Base & { tipo: "pensando"; turno: IdTurno; agente?: IdAgente })
  | (Base & {
      tipo: "paso_inicio";
      turno: IdTurno;
      paso: IdPaso;
      herramienta: string;
      clase: ClasePaso;
      /** Ruta o patrón sobre el que actúa, el comando, la URL. */
      objeto?: string;
      entrada?: unknown;
      agente?: IdAgente;
    })
  | (Base & {
      tipo: "paso_fin";
      turno: IdTurno;
      paso: IdPaso;
      ok: boolean;
      /** Resumen corto del resultado: «salió con 0», «12 coincidencias». */
      resumen?: string;
      salida?: string; // recortada por el adaptador
      diferencia?: Diferencia;
      negado?: boolean;
      agente?: IdAgente;
    })
  | (Base & { tipo: "plan"; turno: IdTurno; items: ItemPlan[] })
  | (Base & { tipo: "permiso_pedido"; turno: IdTurno; permiso: IdPermiso; paso?: IdPaso; pedido: PedidoPermiso; agente?: IdAgente })
  | (Base & { tipo: "permiso_resuelto"; permiso: IdPermiso; decision: "permitir" | "negar"; por: "usuario" | "regla" | "terminal" })
  /**
   * Claude le pregunta algo a la persona (capacidad `preguntas`): se responde en
   * la pestaña con `responder_pregunta`. Mientras espera, la sesión espera a la
   * persona, como con un permiso. `paso` es la llamada a la herramienta.
   *
   * Con `clase: "plan"` es un plan para aprobar (ExitPlanMode): `preguntas`
   * va vacía y `plan` trae el plan en Markdown (si se pudo leer). Se responde
   * con `plan: "aprobar"` o `"seguir"` (seguir planificando).
   */
  | (Base & {
      tipo: "pregunta";
      turno: IdTurno;
      pregunta: IdPregunta;
      paso?: IdPaso;
      preguntas: PreguntaClaude[];
      clase?: "plan";
      plan?: string;
      agente?: IdAgente;
    })
  /**
   * La pregunta dejó de esperar. `usuario`: la respondió en la pestaña (o cortó
   * el turno, sin `respuestas`); `terminal`: la contestó en la terminal cruda,
   * o se pasó a la terminal (sin canal, sin respuesta a tiempo).
   */
  | (Base & {
      tipo: "pregunta_resuelta";
      pregunta: IdPregunta;
      por: "usuario" | "terminal";
      respuestas?: RespuestasPregunta;
      /** Un plan: si se aprobó o se pidió seguir planificando, y lo que se le dijo a Claude. */
      plan?: DecisionPlan;
      motivo?: string;
    })
  /**
   * Claude espera algo que no pasa por los hooks: se responde en la terminal
   * cruda. Si es una pregunta o un plan que no llegó al complemento
   * (`DEF-238`), trae su paso, las preguntas y la versión del servicio.
   */
  | (Base & { tipo: "espera_terminal"; detalle?: string; paso?: IdPaso; preguntas?: PreguntaClaude[]; version_servicio?: string })
  | (Base & {
      tipo: "agente_inicio";
      agente: IdAgente;
      padre_paso?: IdPaso;
      tipo_agente: string;
      tarea: string;
      transcripcion?: string;
      /** El encargo completo que le dio Claude (el `prompt` de la llamada a Agent), recortado. */
      encargo?: string;
    })
  | (Base & {
      tipo: "agente_fin";
      agente: IdAgente;
      ok: boolean;
      pasos?: number;
      duracion_ms?: number;
      /** La transcripción del subagente, como la informa el motor al terminar (`agent-*.jsonl`). */
      transcripcion?: string;
    })
  /**
   * El turno del subagente terminó, pero el agente no: espera algo suyo en
   * segundo plano (un comando con `run_in_background`, `DEF-231`). Sigue
   * trabajando; su `agente_fin` llega cuando de verdad termina.
   */
  | (Base & { tipo: "agente_espera"; agente: IdAgente })
  | (Base & { tipo: "reintento"; intento: number; maximo?: number; a_las?: number; motivo?: string })
  | (Base & { tipo: "error"; mensaje: string; codigo?: string })
  | (Base & { tipo: "limite_alcanzado"; ventana: string; vuelve?: string })
  | (Base & { tipo: "consumo"; consumo: Consumo })
  | (Base & { tipo: "turno_fin"; turno: IdTurno; motivo: "terminado" | "interrumpido" | "error"; duracion_ms?: number })
  /**
   * Las tareas en segundo plano de la sesión, enteras (`FUN-M-64`): cada cambio
   * manda la lista nueva (vacía: no queda ninguna). Ver `mod-claude/hooks/fondo.js`.
   */
  | (Base & { tipo: "tareas_fondo"; tareas: TareaFondo[] })
  | (Base & { tipo: "aviso_visto"; aviso: string })
  /**
   * Lo que dibujan los otros mods del servicio, como árbol de datos (capacidad
   * `mods`). Sale solo mientras la pestaña lo pidió (`mods_suscribir`), junto
   * cada segundo como mucho y **solo con lo que cambió**; al suscribirse llega
   * todo de nuevo. No se guarda en el registro de la sesión: es el presente.
   *
   * - `banda`: la franja sobre el prompt. `orden` son los mods que la tienen
   *   ahora, en su orden (uno que falta se quitó); `filas`, solo las que
   *   cambiaron. `columnas` es el ancho con el que dibujaron.
   * - `panel`: el panel de un mod (`$.ui.open`), por su id. `arbol` falta si no
   *   cambió. `a_la_vista`: si la terminal oculta lo dibuja ahora (solo hay uno
   *   a la vista a la vez); `cerrado`: se cerró y no vuelve sin su comando.
   *   `comando`: el que lo abrió, si el adaptador lo vio, para volver a abrirlo.
   */
  | (Base & {
      tipo: "ui_mod";
      sitio: "banda" | "panel";
      superficie?: string;
      vista?: { columns: number; rows: number; isFullscreen?: boolean };
      columnas?: number;
      // ── banda ──
      orden?: string[];
      filas?: FilaModEvento[];
      trabajando?: boolean;
      plegada?: boolean;
      // ── panel ──
      panel?: string;
      mod?: string;
      titulo?: string;
      arbol?: ArbolMod;
      ubicacion?: string;
      a_la_vista?: boolean;
      cerrado?: boolean;
      comando?: { nombre: string; argumentos?: string };
    })
  /**
   * Pulsar un botón de otro mod (orden `mods_pulsar`, capacidad `mods_pulsar`).
   * El adaptador le prestó al `Button` la acción del motor `accion` y ya se
   * dibujó armado: Mycelium (Rust) escribe en la terminal el atajo que la
   * persona tiene para esa acción, si está en su lista cerrada
   * (`panel_claude/pulsar.rs`); si no, le manda `mods_pulsar_cancelar`.
   * `acorde` es el que el adaptador conoció al arrancar (informativo).
   * Lo consume Rust; la pestaña lo ignora.
   */
  | (Base & { tipo: "mods_pulsar_listo"; pulsar: string; accion: string; acorde?: string })
  /**
   * Cómo terminó una pulsación (`pulsar` = el `id` de la orden). `error`:
   * `no_esta` (el botón no se dibujó en ese sitio), `sin_acuse` (se armó pero
   * el atajo no llegó: un diálogo abierto en la terminal), `sin_atajo` (la
   * persona dejó la acción sin un atajo que Mycelium sepa escribir), `fallo: …`
   * (el dibujo ya era otro), u otro texto.
   */
  | (Base & { tipo: "mods_pulsar_fin"; pulsar: string; ok: boolean; error?: string })
  /** El atajo cayó en otro botón armado antes: no corrió, y la pulsación sigue en pie. */
  | (Base & { tipo: "mods_pulsar_desvio"; pulsar: string; mod: string; elemento: string })
  /**
   * El modo `!` (orden `bash`): el adaptador pide a **Rust** teclear un paso en
   * el prompt oculto (`salir`: Retroceso; `modo`: `!`; `texto`: el comando de
   * la orden `bash` con id `bash`; `enter`: Enter) o, con `fin`, que olvide el
   * comando. Rust escribe solo esos pasos y solo para esa orden
   * (`panel_claude/bash.rs`). La pestaña lo ignora.
   */
  | (Base & { tipo: "bash_teclas"; bash: string; paso: "salir" | "modo" | "texto" | "enter" | "fin" })
  /**
   * La orden `modo_permisos` con id `orden`: el adaptador pide a **Rust** una
   * pulsación de la acción `chat:cycleMode` (Shift+Tab) en la terminal oculta.
   * Rust la escribe solo mientras esa orden siga en curso y hasta un tope
   * (`panel_claude/modo.rs`). La pestaña lo ignora.
   */
  | (Base & { tipo: "modo_teclas"; orden: string })
  | (Base & { tipo: "chau"; motivo?: string });

export type TipoEvento = EventoSesion["tipo"];

// ── Mycelium → adaptador ─────────────────────────────────────────────────────

export type OrdenSesion =
  | { orden: "enviar"; id: string; texto: string; adjuntos?: string[] }
  | { orden: "interrumpir"; id: string }
  /** Cortar el turno y, con la sesión quieta, enviar (spec § 4.9). */
  | { orden: "enviar_ahora"; id: string; texto: string; adjuntos?: string[] }
  | { orden: "avisar"; id: string; aviso: string; texto: string }
  | { orden: "responder_permiso"; id: string; permiso: IdPermiso; decision: "permitir" | "negar"; siempre?: boolean; motivo?: string }
  /**
   * Responder una pregunta de Claude: una respuesta por pregunta, con la
   * pregunta entera como clave. La respuesta dice si se aceptó (`ok: false` con
   * el motivo: falta una respuesta, ya no estaba pendiente). Un plan se
   * responde con `plan` (y, al pedir seguir planificando, un `motivo` opcional).
   */
  | { orden: "responder_pregunta"; id: string; pregunta: IdPregunta; respuestas?: RespuestasPregunta; plan?: DecisionPlan; motivo?: string }
  /**
   * Correr un comando `/`. Con `silencioso` no se muestra en la conversación
   * (volver a abrir el panel de un mod). Un `enviar` cuyo texto empieza con un
   * comando (`/context`, `/progreso tablero`) también lo corre así.
   */
  | { orden: "comando"; id: string; nombre: string; argumentos?: string; silencioso?: boolean }
  /**
   * Cambiar el modelo **solo para esta sesión** (spec § 4.6). No va por `/model`:
   * ese comando guarda el modelo como el predeterminado del usuario y, a mitad de
   * una conversación, abre un diálogo en la terminal oculta. El adaptador lo
   * aplica a cada paso siguiente y responde con el evento `modelo`.
   */
  | { orden: "modelo"; id: string; modelo: string }
  | { orden: "pedir_comandos"; id: string }
  /**
   * Cambiar el modo de permisos de esta sesión (`FUN-S-52`). Solo con la
   * capacidad `modo_permisos`. La API de hooks no tiene con qué cambiarlo: el
   * adaptador pulsa Shift+Tab (por Rust, `modo_teclas`) hasta llegar. La
   * respuesta dice si llegó o por qué no (el modo no está en esta sesión, un
   * diálogo abierto); el modo en que quedó llega en `modo_permisos`. Omitir
   * permisos no se acepta: Claude Code lo exige al lanzarse.
   */
  | { orden: "modo_permisos"; id: string; modo: "default" | "acceptEdits" | "plan" | "auto" }
  /** La manda **Rust**: no tiene un atajo de `chat:cycleMode` que pueda escribir (`modo_orden`). */
  | { orden: "modo_sin_atajo"; id: string; modo_orden: string }
  /**
   * Que el adaptador mande (o deje de mandar) `ui_mod`. La pestaña lo pide
   * mientras la franja de los mods o la vista «Mods» están a la vista; con
   * `activo: true` el adaptador vuelve a mandar todo lo que tiene.
   */
  | { orden: "mods_suscribir"; id: string; activo: boolean }
  /**
   * Pulsar el botón `boton` (la `key` del `Button`) del mod `mod`, en la franja
   * o en un panel (`panel`: su id; solo el que está a la vista). Solo con la
   * capacidad `mods_pulsar`. Una a la vez. La respuesta dice si se armó
   * (`ocupado`: hay otra en curso; `no_a_la_vista`: ese panel no se dibuja
   * ahora; `sin_atajo`); el resultado llega en `mods_pulsar_fin` con
   * `pulsar` = `id`, en unos 0,3–0,5 s (o 3 s, con `no_esta` / `sin_acuse`).
   */
  | { orden: "mods_pulsar"; id: string; mod: string; sitio: "banda" | "panel"; panel?: string; boton: string }
  /**
   * La manda **Rust**, no la pestaña: no pudo escribir el atajo de la pulsación
   * `pulsar` (`error`: `sin_atajo`). El adaptador la termina con ese error.
   */
  | { orden: "mods_pulsar_cancelar"; id: string; pulsar: string; error?: string }
  | { orden: "pedir_consumo"; id: string }
  /**
   * El modo `!` de la consola: correr `comando` (una línea, sin caracteres de
   * control) como si se escribiera `!comando` en la terminal, sin pasar por el
   * modelo. Solo con la capacidad `bash` y la sesión quieta. Se ve como un
   * `comando_inicio` con `clase: "bash"` y su `comando_fin` con la salida; la
   * respuesta dice si llegó a correr o por qué no (el texto vuelve al
   * compositor). Rust guarda `comando`: es lo único que teclea como texto.
   */
  | { orden: "bash"; id: string; comando: string };

/** Respuesta del adaptador a una orden (por el mismo canal de eventos). */
export type RespuestaOrden = { orden_id: string; ok: boolean; error?: string };
