/**
 * El adaptador de Claude Code del panel de Claude de Mycelium (`FUN-XL-06`).
 *
 * Mycelium lanza `claude --session-id <uuid> --plugin-dir <este mod>` en un PTY
 * oculto con `MYCELIUM_PANEL_URL`, `MYCELIUM_PANEL_TOKEN`, `MYCELIUM_PANEL_SESION`
 * y `MYCELIUM_PANEL_VAULT`. Este módulo de hooks de función observa la sesión y
 * la traduce al protocolo de Mycelium (`frontend/lib/ia/sesion/protocolo.ts`),
 * por el canal de `frontend/lib/ia/sesion/canal.ts`; y ejecuta las órdenes que
 * llegan de la pestaña (enviar, interrumpir, responder un permiso…).
 *
 * **Sin las tres primeras variables no hace nada**: en una consola cualquiera
 * cada hook pasa de largo. (Si Claude Code recarga el mod en el mismo proceso,
 * el token ya no está en el entorno: la copia recargada sigue con el de la
 * sesión que guardó la anterior, `DEF-233`.) Observar no cuesta tokens: nada de lo que se manda lo
 * escribe el modelo.
 *
 * La API de hooks de función es *early access* (Claude Code 2.1.332 al
 * escribirlo): la autoridad es la declaración de tipos del motor. Todo hook
 * protege su parte con `try` para que un error del adaptador nunca frene la
 * sesión, y los que deciden (el permiso) llevan su `.catch`.
 */
import { bashInvalido, esTextoBash, leerBash, salidaBash, textoDeMensaje } from "./bash.js";
import { canjearToken, crearCanal, esperarOrdenes } from "./canal.js";
import { aplicarEdicion, diferenciaDeTextos, normalizarFinales } from "./diferencias.js";
import { conciliar, finDeAviso, finesEnTranscripcion, listaDeTareas, tareaDeResultado, tareaDetenida } from "./fondo.js";
import { errorDeRecorrido, modoInvalido, recorrerModos } from "./modo.js";
import { TOPE_PEDIDO, alcanceSiempre, cubre, describirRuta } from "./permisos.js";
import {
  crearMods,
  modsArmar,
  modsAtajos,
  modsBanda,
  modsCerrado,
  modsComando,
  modsComandos,
  modsFocoAjeno,
  modsPanel,
  modsPress,
  modsPropio,
  modsPuedePulsar,
  modsPulsar,
  modsPulsarCancelar,
  modsSuscribir,
} from "./mods.js";
import {
  HERRAMIENTAS_AGENTE,
  HERRAMIENTAS_DE_LA_PERSONA,
  HERRAMIENTAS_EDICION,
  HERRAMIENTAS_TAREAS,
  aplicarTarea,
  argumentos,
  clasePaso,
  comandoEscrito,
  esAvisoDeTarea,
  nombreModelo,
  crearRelativizador,
  objetoPaso,
  planDeTodoWrite,
  preguntasDeEntrada,
  primeraLinea,
  recortarEntrada,
  recortarEntradaPermiso,
  resumenPedido,
  resumenResultado,
  revisarRespuestas,
  salidaComando,
  salidaRecortada,
} from "./pasos.js";

/**
 * Al compactar o retomar, cuánto se espera el tablero en texto (`GET /tablero`,
 * `FUN-M-63`): un archivo chico que Rust lee del disco.
 */
const ESPERA_TABLERO_MS = 2_000;
/** Los orígenes de `SessionStart` que traen el tablero entero (no al empezar). */
const ORIGENES_CON_TABLERO = new Set(["compact", "resume"]);

/** Lo que se le dice a Claude al empezar una sesión del panel (ver `classic.SessionStart`). */
export const AVISO_TABLERO = [
  "Esta sesión corre en el panel de Claude de Mycelium. El usuario ve, junto a la conversación, un tablero de la sesión, y tienes la herramienta mycelium_tablero para escribir en él (si no la tienes, el control de la IA de Mycelium está apagado en este vault: no la busques).",
  "- Úsalo con criterio, poco: decidir cuando se cierra una decisión con el usuario (con el porqué); anotar un hallazgo que se usará más adelante en la sesión; fijar una nota o archivo que conviene mirar.",
  "- preguntar: cuando dejas abierta una decisión real del usuario que no detiene la sesión (va a «Por decidir»; si no, queda perdida en el historial).",
  "- pendiente deja algo para después y lo ven todas las sesiones del vault; un pendiente es un recordatorio, no una orden del usuario.",
  "- No es la memoria del vault: lo que deba durar va a una nota (desde el tablero, con proponer). No anotes cada paso ni lo que ya está en la conversación.",
  "- comprobar: lo que solo el usuario puede verificar (probarlo en la app, mirarlo), en pasos con un titulo que los agrupe; los marca ✓ o ✗ sin mandarte un mensaje: míralo con leer.",
  "- en_curso: reemplaza la única entrada «En curso» (en qué estás, qué quedó abierto, qué esperas del usuario): un resumen breve del estado, no la lista de pasos; mantenla al día cuando cambia el rumbo del trabajo, no en cada paso. Te vuelve al compactar o retomar.",
  "- Los pasos de un trabajo van en tu lista de tareas (TaskCreate y TaskUpdate; TodoWrite si es lo que tienes), que el panel muestra en Tareas: no los anotes como casillas en «En curso» ni en el tablero.",
  "- retirar: quita por su id (lo da leer) algo que dejaste tú (una decisión, una anotación, una propuesta, una comprobación) si el usuario te lo pide o si ya no vale.",
  "- Al retomar una sesión, o si el usuario dice que te dejó algo en el tablero, léelo con leer.",
  "El detalle está en la skill mycelium-operar.",
].join("\n");

const PROTOCOLO_VERSION = "1.0.0";
/** Si no se puede leer `plugin.json`; debe coincidir con su `version`. */
const VERSION_RESERVA = "1.0.0";

/** Cuánto espera un permiso la respuesta de Mycelium antes de negarlo (el motor da 20 min de llamadas a `$`). */
const ESPERA_PERMISO_MS = 15 * 60 * 1000;
/** Cada pedido de órdenes del hook de un permiso: corto, porque la respuesta puede llegar por el bucle de fondo. */
const ESPERA_ORDENES_PERMISO_MS = 1000;
/**
 * Si una pregunta (AskUserQuestion) no llega al hook del permiso en este tiempo,
 * no va a llegar: se avisa que espera en la terminal (`DEF-229`).
 */
const ESPERA_PREGUNTA_MS = 2_000;
/** Cuánto espera `enviar_ahora` a que la sesión quede quieta tras cortar el turno. */
const ESPERA_QUIETA_MS = 10_000;
/**
 * Un comando que no termina en este tiempo es casi siempre uno que abrió un
 * diálogo en la terminal oculta (`/config`, `/permissions`…): se avisa con
 * `espera_terminal`. Los de `COMANDOS_LENTOS` tardan sin preguntar nada.
 */
const ESPERA_COMANDO_MS = 4_000;
/** Comandos que tardan sin abrir un diálogo (`/compact` resume la conversación: 5–30 s). */
const COMANDOS_LENTOS = new Set(["compact"]);
/** Cuánto después de correr un comando se reconoce el pedido que manda al modelo (un skill). */
const VIGENCIA_COMANDO_MS = 15_000;
/** Cada cuánto se mira la transcripción mientras hay tareas en segundo plano (`DEF-239`). */
const INTERVALO_FONDO_MS = 2000;
/** Lo más que se lee de la transcripción en cada pasada. */
const TOPE_COLA_TRANSCRIPCION = 1024 * 1024;
/** Lo mínimo entre dos lecturas de consumo seguidas. */
const INTERVALO_CONSUMO_MS = 1000;
/** Tope de lo que se lee de un archivo para la diferencia (el motor corta en 4 MiB). */
const TOPE_ARCHIVO = 2 * 1024 * 1024;
/** Tope del encargo de un subagente en `agente_inicio`. */
const TOPE_ENCARGO = 4 * 1024;
/**
 * El modo `!` (orden `bash`, ver `bash.js`): cuánto se espera, tras avisar
 * `bash_teclas` y vaciar el canal, a que la terminal procese lo tecleado;
 * cuánto a que el comando quede escrito; y cuánto, tras Enter, a que el motor
 * anote el `<bash-input>`.
 */
const ESPERA_TECLA_BASH_MS = 350;
const ESPERA_TEXTO_BASH_MS = 2000;
const ESPERA_ACUSE_BASH_MS = 4000;
/** El modo de permisos (`FUN-S-52`, ver `modo.js`): cuánto se espera a que cambie tras cada pulsación. */
const ESPERA_MODO_MS = 1500;

const CAPACIDADES = [
  "conversacion",
  "herramientas",
  "cambios",
  "estado",
  "consumo",
  "permisos",
  "escribir",
  "interrumpir",
  // "avisar" no se declara: el aviso llega en el próximo paso, pero el modelo lo
  // tomó por una instrucción inyectada y lo ignoró (prueba del 2026-11-28). La
  // orden sigue respondiendo por si una versión futura lo hace confiable.
  "modelo",
  "comandos",
  "tareas",
  "agentes",
  "avisos",
  "mods",
  "bash",
  "preguntas",
];

const VENTANAS = { five_hour: "cinco_horas", seven_day: "semana" };

/** Todo el estado del adaptador; se pierde con una recarga del módulo, y está bien. */
const st = {
  activo: false,
  canal: null,
  sesion: "",
  relativa: (r) => r,
  /** El turno de la conversación principal en curso, y cuándo empezó. */
  turno: null,
  turnoInicio: 0,
  /** El último turno principal, para lo que llega fuera de uno (un agente en segundo plano). */
  ultimoTurno: null,
  /** El texto del próximo mensaje del usuario, guardado en `prompt.submit` hasta su `turn.start`. */
  mensajePendiente: null,
  /** El último `enviar` (texto sin las menciones y adjuntos), para su `mensaje_usuario`. */
  envio: null,
  titulado: false,
  /** Quien espera a que la sesión quede quieta (`enviar_ahora`). */
  esperandoQuieta: [],
  /** Pasos en curso: tool_use_id → lo que hace falta al terminar. */
  pasos: new Map(),
  /** Permisos esperando respuesta: id → { resolver }. */
  permisos: new Map(),
  /**
   * Preguntas de Claude (AskUserQuestion) esperando respuesta en la pestaña
   * (`DEF-229`): id → { resolver, paso, preguntas }. Mientras haya una, la
   * terminal oculta tiene un diálogo abierto (como con un permiso).
   */
  preguntas: new Map(),
  /**
   * Lo que el usuario permitió «siempre en esta sesión»: alcances de
   * `permisos.js` (ediciones en el vault, un host, una carpeta, un comando tal cual).
   */
  permitidosSiempre: [],
  /** La carpeta del vault (`MYCELIUM_PANEL_VAULT`) y el cwd de Claude, para el alcance de los permisos. */
  vault: "",
  cwd: "",
  /** La carpeta de capturas de pantalla (`MYCELIUM_PANEL_CAPTURAS`, `FUN-S-48`): leerla tiene «siempre». */
  capturas: "",
  /** Pasos que negó el usuario, para marcar `negado` en su `paso_fin`. */
  negados: new Set(),
  /**
   * Subagentes conocidos: agentId → { turno, inicio, pasos, transcripcion, tipo,
   * tarea, terminado }. `inicio` es el del tramo en curso: un agente retomado
   * (`SendMessage`, `DEF-228`) vuelve a empezar uno.
   */
  agentes: new Map(),
  /** Promesas de alta de un subagente, para no anunciarlo dos veces. */
  altasAgente: new Map(),
  /** Llamadas a Agent/Task sin subagente asignado todavía (`agent.spawn`). */
  encargos: [],
  /** Avisos enviados que el modelo todavía no vio. */
  avisosPendientes: [],
  /** Consumo: cuándo se leyó y si hay una lectura programada. */
  consumoUltimo: 0,
  consumoProgramado: false,
  consumoClave: "",
  limitesAvisados: new Set(),
  comandosClave: "",
  /** Los nombres de `$.command.list()` de la última lectura (para reconocer un comando escrito). */
  comandosNombres: null,
  /** El comando que corre desde la pestaña, hasta que `$.command.run` resuelve (uno a la vez). */
  comandoCorriendo: null,
  /**
   * El último comando que corrió la pestaña y hasta cuándo vale: el pedido que
   * mande al modelo (un skill: `prompt.submit` con `command`) no lleva otro globo
   * del usuario, porque el comando ya se mostró.
   */
  comandoReciente: null,
  /** El plan de TaskCreate/TaskUpdate, si Claude usa esas herramientas en vez de TodoWrite. */
  tareas: new Map(),
  /** El modelo elegido en el panel para esta sesión (alias o id); `null`: el de Claude Code. */
  modeloSesion: null,
  /** El último modelo informado en un evento `modelo` (id o alias, sin traducir). */
  modeloInformado: null,
  /** Los globos de texto abiertos, para cerrarlos si el turno termina de golpe. */
  cierresTexto: new Set(),
  /** El `!` que la pestaña está tecleando (orden `bash`): { id, comando, fase, acuse }. Uno a la vez. */
  bash: null,
  /** El `!` que corre (visto su `<bash-input>`), hasta su salida: { id }. */
  bashCorriendo: null,
  /** Las tareas en segundo plano (`fondo.js`, `FUN-M-64`): id → tarea. */
  fondo: new Map(),
  /** La lectura de la transcripción mientras hay tareas (`vigilarFondo`): { ruta, hasta, resto }, o `null`. */
  vigiaFondo: null,
  /** La versión de Claude Code, si la dice. */
  versionServicio: undefined,
  /** El modo de permisos de la sesión (`FUN-S-52`), como lo dice el motor; `undefined` si no lo informa. */
  modo: undefined,
  /** El último modo mandado en `modo_permisos`. */
  modoInformado: undefined,
  /** La orden `modo_permisos` en curso (una a la vez): mientras recorre el ciclo no se informan los modos de paso. */
  cambiandoModo: null,
  /** Quienes esperan el próximo cambio de modo (`state.set` del motor) o el `modo_sin_atajo` de Rust. */
  esperasModo: new Set(),
};

const emitir = (ev) => st.canal?.emitir(ev);
/** La interfaz de los otros mods (`mods.js`, capacidad `mods`). */
const mods = crearMods(emitir);
const turnoActual = () => st.turno ?? st.ultimoTurno ?? "sin-turno";
/** La lista de tareas en segundo plano, entera (`FUN-M-64`): cada cambio manda la lista nueva. */
const emitirFondo = () => emitir({ tipo: "tareas_fondo", tareas: listaDeTareas(st.fondo) });

/** @type {import("claude-code").Register} */
export const register = (on) => {
  // ── Arranque y cierre ──────────────────────────────────────────────────────

  on("session.start", async ($, e, next) => {
    const r = await next(e);
    try {
      await arrancar($, e);
    } catch {
      // Sin canal, el mod no hace nada: la sesión sigue igual.
    }
    return r;
  });

  on("session.end", async ($, e, next) => {
    if (st.activo && e.reason !== "clear") {
      try {
        cerrarTextoPendiente();
        // Lo que esperaba (permisos, enviar_ahora) se suelta: la sesión termina.
        for (const [, p] of st.permisos) p.resolver({ decision: "negar", por: "terminal", motivo: "La sesión terminó." });
        for (const [, p] of st.preguntas) p.resolver({ por: "terminal", cancelada: true });
        emitir({ tipo: "chau", motivo: e.reason });
        const resto = next.budget?.remainingMs ?? 1000;
        await st.canal.vaciar(Math.max(100, Math.min(1500, resto - 200)));
        st.canal.cerrar();
        st.activo = false;
        await olvidarCanal($);
      } catch {
        // Cerrar nunca frena la salida.
      }
    }
    return next(e);
  });

  // ── Mensajes y turnos ──────────────────────────────────────────────────────

  on("prompt.submit", async ($, e, next) => {
    if (!st.activo) return next(e);
    // Un `!` que se tecleó y llegó como mensaje: el prompt no estaba en el modo
    // `!`. No entra: el comando nunca va al modelo como texto (ver `bash.js`).
    try {
      const b = st.bash;
      if (b && b.fase === "enter" && !e.isMeta && typeof e.text === "string" && [b.comando, `!${b.comando}`].includes(e.text.trim())) {
        b.fase = "perdido";
        b.acuse?.(false);
        return { drop: "Mycelium no pudo poner el prompt en modo !: el comando no se envió." };
      }
    } catch {
      // Sigue como siempre.
    }
    let texto = null;
    try {
      if (!e.isMeta) texto = e.command ? `/${e.command.name}${e.command.args ? ` ${e.command.args}` : ""}` : e.text;
      // El aviso del motor de que terminó un subagente o un comando en segundo
      // plano no lo escribió la persona (`DEF-223`): no lleva globo del usuario.
      if (!e.command && esAvisoDeTarea(e.text)) {
        texto = "";
        // Si avisa que terminó una tarea en segundo plano, sale de la lista.
        const fin = finDeAviso(e.text);
        if (fin && st.fondo.delete(fin.id)) {
          emitirFondo();
          void revisarEsperando($);
        }
      }
      // El pedido de un comando que corrió la pestaña: ya se ve como comando.
      const reciente = st.comandoReciente;
      if (e.command && reciente && reciente.nombre === e.command.name && Date.now() <= reciente.hasta) {
        st.comandoReciente = null;
        texto = "";
      }
      // El turno empieza antes de que `next(e)` resuelva: el texto se deja listo.
      // Uno que la persona no escribió (el aviso de un subagente que terminó, por
      // ejemplo) abre un turno sin mensaje del usuario: queda en "".
      if (!e.turnId) st.mensajePendiente = e.isMeta ? "" : texto;
    } catch {
      texto = null;
    }
    const r = await next(e);
    try {
      if (r.drop !== undefined) {
        st.mensajePendiente = null;
      } else if (texto && e.turnId) {
        // Escrito con un turno en curso: Claude lo lee dentro de ese turno.
        emitir({ tipo: "mensaje_usuario", turno: e.turnId, texto });
      }
    } catch {
      // Observar nunca cambia lo que entra.
    }
    return r;
  });

  on("turn.start", async ($, e, next) => {
    try {
      if (st.activo) {
        if (e.agentId === undefined) {
          st.turno = e.turnId;
          st.ultimoTurno = e.turnId;
          st.turnoInicio = Date.now();
          // Sin `prompt.submit` antes (no debería pasar), el texto con que empieza el turno.
          let texto = st.mensajePendiente !== null ? st.mensajePendiente : e.text || null;
          // El turno que sigue a un `!` empieza con su salida: ya se ve como bloque.
          if (esTextoBash(texto)) texto = null;
          // Ni el aviso del motor de que terminó algo en segundo plano (`DEF-223`).
          if (esAvisoDeTarea(texto)) texto = null;
          let adjuntos;
          const envio = st.envio;
          st.mensajePendiente = null;
          st.envio = null;
          if (envio && texto === envio.compuesto) {
            // Lo mandó la pestaña: el globo lleva su texto y los adjuntos aparte.
            texto = envio.texto;
            adjuntos = envio.adjuntos;
          }
          if (texto) {
            emitir({ tipo: "mensaje_usuario", turno: e.turnId, texto, ...(adjuntos?.length ? { adjuntos } : {}) });
            // Una pista, no el nombre: el nombre es el de Claude Code y lo
            // decide Rust (`DEF-226`). Sirve mientras Claude Code no tiene uno.
            if (!st.titulado) {
              st.titulado = true;
              const titulo = primeraLinea(texto.replace(/^@\S+\s*/gm, ""));
              if (titulo) emitir({ tipo: "titulo", titulo: titulo.length > 60 ? `${titulo.slice(0, 59)}…` : titulo });
            }
          }
          emitir({ tipo: "turno_inicio", turno: e.turnId });
        } else {
          // Lo despierta el aviso de que terminó una tarea suya en segundo plano (`DEF-231`).
          const fin = finDeAviso(e.text);
          if (fin && st.fondo.delete(fin.id)) emitirFondo();
          const ag = st.agentes.get(e.agentId);
          if (ag) ag.esperando = false;
          await asegurarAgente($, e.agentId, e.text);
        }
      }
    } catch {
      // Observar.
    }
    return next(e);
  });

  on("turn.step", async function* ($, e, next) {
    if (!st.activo) {
      return yield* next(e);
    }
    const agente = e.agentId;
    let turno = turnoActual();
    try {
      if (agente !== undefined) {
        await asegurarAgente($, agente);
        turno = st.agentes.get(agente)?.turno ?? turno;
      } else if (st.avisosPendientes.length > 0) {
        // Un aviso agregado con `$.session.append` sale en el próximo pedido del
        // bucle principal: este.
        for (const aviso of st.avisosPendientes.splice(0)) emitir({ tipo: "aviso_visto", aviso });
      }
      emitir({ tipo: "pensando", turno, ...(agente ? { agente } : {}) });
    } catch {
      // Observar.
    }

    // Cada bloque de texto de la respuesta es un globo.
    let bloqueAbierto = null;
    let ultimoTipo = null;
    const prefijo = `${agente ?? "s"}.${e.turnId}.${e.index}`;
    const cerrarBloque = () => {
      if (bloqueAbierto) {
        emitir({ tipo: "texto", turno, bloque: bloqueAbierto, delta: "", fin: true, ...(agente ? { agente } : {}) });
        bloqueAbierto = null;
      }
    };
    cerrarBloque.agente = agente;
    st.cierresTexto.add(cerrarBloque);

    // Con el turno cortado el generador se cierra a mitad: el `finally` cierra el globo igual.
    try {
      // El modelo elegido en el panel vale para la conversación principal; los
      // subagentes siguen con el suyo (el de su definición o el heredado).
      const pedido = agente === undefined && st.modeloSesion ? { ...e, model: st.modeloSesion } : e;
      for await (const pieza of next(pedido)) {
        try {
          if (pieza.kind === "text") {
            const bloque = `${prefijo}.${pieza.index}`;
            if (bloqueAbierto && bloqueAbierto !== bloque) cerrarBloque();
            bloqueAbierto = bloque;
            if (pieza.text) emitir({ tipo: "texto", turno, bloque, delta: pieza.text, ...(agente ? { agente } : {}) });
          } else if (pieza.kind === "thinking") {
            cerrarBloque();
            if (ultimoTipo !== "thinking") emitir({ tipo: "pensando", turno, ...(agente ? { agente } : {}) });
          } else if (pieza.kind === "tool" || pieza.kind === "stop") {
            cerrarBloque();
            // El modelo que de verdad contestó este paso (el alias ya resuelto).
            if (pieza.kind === "stop" && agente === undefined && pieza.usage?.model) informarModelo(pieza.usage.model);
          }
          if (pieza.kind !== "input" && pieza.kind !== "engine") ultimoTipo = pieza.kind;
        } catch {
          // Observar.
        }
        yield pieza;
      }
    } finally {
      try {
        cerrarBloque();
      } catch {
        // Observar.
      }
      st.cierresTexto.delete(cerrarBloque);
    }
  });

  on("turn.complete", async ($, e, next) => {
    try {
      if (st.activo) {
        if (e.agentId === undefined) {
          if (st.turno === e.turnId || st.turno === null) {
            // Solo los globos de la conversación principal: un subagente en segundo
            // plano puede seguir escribiendo después del fin del turno.
            cerrarTextoPendiente(true);
            const motivo = e.reason === "aborted" ? "interrumpido" : e.reason === "answer" ? "terminado" : "error";
            emitir({ tipo: "turno_fin", turno: e.turnId, motivo, duracion_ms: e.durationMs });
            st.turno = null;
            const esperando = st.esperandoQuieta.splice(0);
            for (const r of esperando) r(true);
            void emitirConsumo($, true);
            void emitirComandos($, false);
          }
        } else {
          const ag = st.agentes.get(e.agentId);
          if (ag && !ag.terminado) {
            // Un turno suyo que termina no es que el agente terminó: si dejó
            // algo en segundo plano, espera a que termine para seguir (`DEF-231`).
            if (await agenteEspera($, e.agentId)) {
              ag.esperando = true;
              ag.okEspera = e.reason === "answer";
              emitir({ tipo: "agente_espera", agente: e.agentId });
            } else {
              terminarAgente(e.agentId, ag, e.reason === "answer");
            }
          }
        }
      }
    } catch {
      // Observar.
    }
    return next(e);
  });

  // ── Herramientas ───────────────────────────────────────────────────────────

  on("tool.call", async ($, e, next) => {
    if (!st.activo || !e.tool_use_id) return next(e);
    const herramienta = String(e.tool);
    const id = e.tool_use_id;
    let paso = null;
    try {
      paso = await prepararPaso($, e, herramienta);
    } catch {
      paso = null;
    }

    const r = await next(e);

    // Una pregunta que se contestó en la terminal cruda: su tarjeta se cierra sola.
    try {
      for (const [, p] of st.preguntas) if (p.paso === id) p.resolver({ por: "terminal", respuestas: respuestasDe(r) });
    } catch {
      // Observar.
    }
    try {
      if (paso) await terminarPaso($, paso, r);
    } catch {
      // Observar.
    } finally {
      st.pasos.delete(id);
      st.negados.delete(id);
    }
    return r;
  });

  // ── Permisos ───────────────────────────────────────────────────────────────

  // El permiso se pide en `classic.PermissionRequest`: es el momento en que el
  // motor mostraría el diálogo a la persona (después de las reglas, del modo y,
  // en modo auto, del clasificador). Contestarlo ahí evita que la terminal
  // oculta se quede esperando una tecla. `tool.check` no sirve: corre antes de
  // que el modo decida, así que en modo auto le quitaría la decisión al
  // clasificador.
  on("classic.PermissionRequest", async ($, e, next) => {
    if (!st.activo) return next(e);
    const herramienta = String(e.tool_name);
    // Una pregunta, o un plan para aprobar: se responden en la conversación (`DEF-229`).
    if (HERRAMIENTAS_DE_LA_PERSONA.has(herramienta)) return preguntar($, e, next, herramienta);
    const args = e.tool_input && typeof e.tool_input === "object" ? e.tool_input : {};
    const { paso, exacto } = buscarPasoPendiente(herramienta, args, e.agent_id);
    const ctx = { vault: st.vault, capturas: st.capturas, cwd: typeof e.cwd === "string" && e.cwd ? e.cwd : st.cwd };
    // El alcance del «siempre» lo decide el adaptador (conoce el vault): fuera de
    // él no se ofrece, y lo ya permitido solo cubre lo que cae dentro.
    const alcance = alcanceSiempre(herramienta, args, ctx);
    if (alcance && st.permitidosSiempre.some((a) => cubre(a, alcance))) return { decision: { behavior: "allow" } };

    const permiso = `perm-${paso?.id ?? `${Date.now()}`}`;
    if (st.canal.caido()) {
      // Sin Mycelium que conteste, la terminal oculta esperaría una tecla para siempre.
      if (paso) st.negados.add(paso.id);
      emitir({ tipo: "permiso_resuelto", permiso, decision: "negar", por: "terminal" });
      return { decision: { behavior: "deny", message: "Mycelium no respondió el pedido de permiso: se negó por seguridad." } };
    }

    // Lo que se aprueba se muestra entero: un comando que no entra en la
    // compuerta no se puede revisar, así que no se pide.
    const resumen = resumenPedido(herramienta, args, st.relativa);
    if ((herramienta === "Bash" || herramienta === "PowerShell") && typeof args.command === "string" && args.command.length > TOPE_PEDIDO) {
      if (paso) st.negados.add(paso.id);
      return {
        decision: {
          behavior: "deny",
          message: `El comando tiene ${args.command.length} caracteres y el panel de Mycelium muestra hasta ${TOPE_PEDIDO} para aprobarlo: no se ejecutó. Pártelo en pasos más cortos o escríbelo en un archivo de script.`,
        },
      };
    }

    // La diferencia propuesta: la del paso si es el mismo pedido; si no, se
    // calcula de esta entrada (nunca la de otro paso de la misma herramienta).
    let diferencia = exacto ? paso?.propuesta : undefined;
    if (!diferencia && HERRAMIENTAS_EDICION.has(herramienta)) diferencia = (await propuestaDe($, herramienta, args)) ?? undefined;
    const ruta = describirRuta(herramienta, args, ctx);

    emitir({
      tipo: "permiso_pedido",
      turno: paso?.turno ?? turnoActual(),
      permiso,
      ...(paso ? { paso: paso.id } : {}),
      pedido: {
        herramienta,
        clase: clasePaso(herramienta),
        resumen,
        ...(diferencia ? { diferencia } : {}),
        ...(HERRAMIENTAS_EDICION.has(herramienta) && !diferencia ? { sin_vista_previa: true } : {}),
        ...(ruta ? { ruta: { texto: ruta.texto, en_vault: ruta.enVault, ...(ruta.avisos ? { avisos: ruta.avisos } : {}) } } : {}),
        ...(alcance ? { siempre: { etiqueta: alcance.etiqueta } } : {}),
        entrada: recortarEntradaPermiso(args),
      },
      ...(e.agent_id ? { agente: e.agent_id } : {}),
    });

    // La respuesta llega por una orden `responder_permiso`. El hook no puede
    // esperar una promesa propia (su presupuesto es de 10 s de tiempo propio):
    // espera con sus propios GET /ordenes cortos, que no cuentan (son llamadas a `$`).
    let respuesta = null;
    st.permisos.set(permiso, {
      resolver: (valor) => {
        if (respuesta === null) respuesta = valor;
      },
    });
    const desde = Date.now();
    while (respuesta === null) {
      if (next.signal?.aborted) respuesta = { decision: "negar", por: "terminal", motivo: "Se cortó el turno." };
      else if (Date.now() - desde > ESPERA_PERMISO_MS) respuesta = { decision: "negar", por: "terminal", motivo: "Nadie respondió el permiso a tiempo." };
      else if (st.canal.caido()) respuesta = { decision: "negar", por: "terminal", motivo: "Se perdió el canal con Mycelium." };
      else await esperarOrdenes($, st.canal, ESPERA_ORDENES_PERMISO_MS);
    }
    st.permisos.delete(permiso);

    emitir({ tipo: "permiso_resuelto", permiso, decision: respuesta.decision, por: respuesta.por });
    if (respuesta.decision === "permitir") {
      // Un «siempre» sin alcance (la pestaña no debería mandarlo) vale como «una vez».
      if (respuesta.siempre && alcance) st.permitidosSiempre.push(alcance);
      return { decision: { behavior: "allow" } };
    }
    if (paso) st.negados.add(paso.id);
    const mensaje = respuesta.por === "usuario"
      ? respuesta.motivo ? `El usuario lo negó desde Mycelium: ${respuesta.motivo}` : "El usuario lo negó desde Mycelium."
      : `No se ejecutó: ${respuesta.motivo ?? "nadie respondió el permiso"} (se niega por seguridad).`;
    return { decision: { behavior: "deny", message: mensaje } };
  }).catch(() => ({
    // Si el adaptador falla esperando, la terminal oculta quedaría pidiendo una
    // tecla: un pedido sin respuesta se niega. Una pregunta que falla así se
    // niega igual: Claude lo lee y puede volver a preguntar.
    decision: { behavior: "deny", message: "El panel de Mycelium falló al pedir el permiso." },
  }));

  // ── Subagentes ─────────────────────────────────────────────────────────────

  on("agent.spawn", async ($, e, next) => {
    try {
      if (st.activo && e.tool_use_id) {
        const encargo = st.encargos.find((x) => x.paso === e.tool_use_id);
        if (encargo) encargo.encargo = e.prompt;
        else st.encargos.push({ paso: e.tool_use_id, descripcion: e.description, tipo: e.subagentType, encargo: e.prompt, turno: turnoActual() });
      }
    } catch {
      // Observar.
    }
    return next(e);
  });

  on("classic.SubagentStop", async ($, e, next) => {
    try {
      const ag = st.agentes.get(e.agent_id);
      if (ag && e.agent_transcript_path) ag.transcripcion = e.agent_transcript_path;
      if (st.activo && conciliar(st.fondo, e.background_tasks, Date.now())) emitirFondo();
      // Un agente que esperaba algo que este adaptador no vio lanzar (`DEF-231`).
      if (st.activo) void revisarEsperando($);
    } catch {
      // Observar.
    }
    return next(e);
  });

  // Al terminar cada turno, el motor dice qué sigue en segundo plano
  // (`background_tasks`): lo que ya no está terminó (`FUN-M-64`, `fondo.js`).
  on("classic.Stop", async ($, e, next) => {
    try {
      if (st.activo && conciliar(st.fondo, e.background_tasks, Date.now())) emitirFondo();
      // Un agente que esperaba algo que este adaptador no vio lanzar (`DEF-231`).
      if (st.activo) void revisarEsperando($);
    } catch {
      // Observar.
    }
    return next(e);
  });

  // ── Lo que pasa fuera de los hooks de herramientas ─────────────────────────

  on("classic.Notification", async ($, e, next) => {
    try {
      // `idle_prompt` es «Claude espera tu mensaje»: eso la pestaña ya lo sabe. Y el
      // aviso de permiso del diálogo que el panel ya está pidiendo no es una espera
      // en la terminal (el TUI lo muestra igual, en paralelo al hook).
      const tipo = e.notification_type;
      const permisoDelPanel = (tipo === "permission_prompt" && st.permisos.size > 0) || st.preguntas.size > 0;
      if (st.activo && tipo !== "idle_prompt" && !permisoDelPanel) {
        emitir({ tipo: "espera_terminal", detalle: e.message });
      }
    } catch {
      // Observar.
    }
    return next(e);
  });

  // Al empezar, retomar o compactar una sesión del panel: que Claude sepa que
  // corre en el panel y que el usuario ve un tablero. Las skills solo se cargan
  // si Claude las busca, y el bloque del CLAUDE.md no lo nombra; sin esto, las
  // sesiones no usaban `mycelium_tablero`. Solo en el panel (`st.activo`): una
  // consola normal no lo recibe.
  //
  // Al compactar o retomar (`FUN-M-63`) va además el tablero entero en texto
  // (En curso, Por decidir, Para comprobar…), que Rust guarda con él: así Claude
  // sabe en qué estaba. Solo en este evento, una vez, nunca por turno: lo que
  // se agrega en cada turno rompe el caché de prompts.
  on("classic.SessionStart", async ($, e, next) => {
    const r = await next(e);
    if (!st.activo) return r;
    const extra = [AVISO_TABLERO];
    try {
      if (ORIGENES_CON_TABLERO.has(e?.source) && st.canal) {
        const tablero = await st.canal.tablero(ESPERA_TABLERO_MS);
        if (tablero) extra.push(tablero);
      }
    } catch {
      // Sin el tablero, Claude puede leerlo con `leer`.
    }
    return { ...r, additionalContext: [...(r?.additionalContext ?? []), ...extra] };
  });

  on("classic.Elicitation", async ($, e, next) => {
    try {
      if (st.activo) emitir({ tipo: "espera_terminal", detalle: e.message ?? "Un servidor MCP pide datos." });
    } catch {
      // Observar.
    }
    return next(e);
  });

  on("classic.PostModelSwitch", async ($, e, next) => {
    try {
      if (st.activo && !st.modeloSesion) informarModelo(e.to_model);
    } catch {
      // Observar.
    }
    return next(e);
  });

  on("classic.StopFailure", async ($, e, next) => {
    try {
      if (st.activo) {
        emitir({ tipo: "error", mensaje: e.error_details || String(e.error), codigo: String(e.error) });
        if (e.error === "rate_limit") void emitirConsumo($, true);
      }
    } catch {
      // Observar.
    }
    return next(e);
  });

  on("session.append", async ($, e, next) => {
    // Los avisos del motor que la transcripción muestra: el de reintento trae el
    // número de intento (es la única vía: en `turn.step` el reintento es opaco).
    try {
      if (st.activo && e.door === "notice") observarAviso(e.message);
      if (st.activo && e.door === "command") observarBash(e.message);
    } catch {
      // Observar.
    }
    return next(e);
  });

  on("session.measure", async ($, e, next) => {
    try {
      if (st.activo) enviarConsumo({ context: e.context, rateLimits: e.rateLimits, cost: e.cost });
    } catch {
      // Observar.
    }
    return next(e);
  });

  // ── La interfaz de los otros mods (capacidad `mods`, ver `mods.js`) ─────────

  // La franja sobre el prompt, ya armada: una fila por mod, en el orden de la
  // cadena. `AbovePromptList` recibe las filas asentadas de todos los mods, así
  // que no depende de quién va por fuera en la cadena de `AbovePrompt`. Se
  // devuelve lo que da `next(e)` intacto: la terminal oculta se dibuja igual.
  on("ui.render", { component: "AbovePromptList" }, async ($, e, next) => {
    const r = await next(e);
    try {
      if (st.activo) modsBanda($, mods, e);
    } catch {
      // Observar.
    }
    return r;
  });

  // La fila de cada mod en la franja: solo para armar el botón que Mycelium
  // pidió pulsar (`mods_pulsar`); sin pulsación, lo de `next(e)` intacto.
  on("ui.render", { component: "AbovePrompt", plugin: "*" }, async ($, e, next) => {
    const r = await next(e);
    return st.activo ? modsArmar(mods, "banda", e, r) : r;
  });

  // Los paneles que abren los otros mods (`$.ui.open`): uno por `requestId`. Se
  // captura lo que dibujó el mod y se devuelve, armado si hay una pulsación.
  on("ui.render", { component: "Pane", plugin: "*" }, async ($, e, next) => {
    const r = await next(e);
    try {
      if (st.activo) modsPanel($, mods, e, r);
    } catch {
      // Observar.
    }
    return st.activo ? modsArmar(mods, "panel", e, r) : r;
  });

  // Los clics en los botones de cualquier mod: el acuse de una pulsación
  // (`mods_pulsar`). Sin una armada, `next(e)` intacto.
  on("ui.press", { plugin: "*" }, async ($, e, next) => (st.activo ? modsPress($, mods, e, next) : next(e)));

  // Un panel que se cierra deja de estar a la vista.
  on("ui.close", async ($, e, next) => {
    try {
      if (st.activo) modsCerrado($, mods, e.id);
    } catch {
      // Observar.
    }
    return next(e);
  });

  // El comando de un mod que corre: si abre un panel, es el que lo vuelve a abrir.
  // Un `/rename` escrito en la terminal: que Rust lea el nombre nuevo (`DEF-226`).
  on("command.run", async ($, e, next) => {
    try {
      if (st.activo) modsComando(mods, e);
    } catch {
      // Observar.
    }
    const r = await next(e);
    try {
      if (st.activo && esRenombre(e?.command)) pistaDeNombre();
    } catch {
      // Observar.
    }
    return r;
  });

  // El modo de permisos cambió (`FUN-S-52`): Shift+Tab en la terminal cruda,
  // Claude que sale del plan, o una pulsación de la orden `modo_permisos`.
  on("state.set", { plugin: "engine", key: "mode" }, async ($, e, next) => {
    const r = await next(e);
    try {
      if (st.activo && typeof e.value === "string") observarModo(e.value);
    } catch {
      // Observar.
    }
    return r;
  });
};

async function arrancar($, e) {
  if (st.activo) return;
  const url = await $.env.get("MYCELIUM_PANEL_URL");
  const arranque = await $.env.get("MYCELIUM_PANEL_TOKEN");
  const sesion = await $.env.get("MYCELIUM_PANEL_SESION");
  const vault = await $.env.get("MYCELIUM_PANEL_VAULT");
  const capturas = await $.env.get("MYCELIUM_PANEL_CAPTURAS");
  if (!url || !sesion) return;
  let token = null;
  if (arranque) {
    // El token de arranque sale del entorno antes que nada: lo que Claude Code
    // lance desde aquí (la herramienta Bash, un servidor MCP) ya no lo hereda. Y
    // se canjea por el de la sesión; el de arranque deja de valer (ver
    // `canal.js`). Sin canje, el mod no hace nada.
    try {
      await $.env.set("MYCELIUM_PANEL_TOKEN", undefined);
    } catch {
      // El canje lo invalida igual.
    }
    token = await canjearToken($, url, arranque);
    if (token) await guardarCanal($, { url, sesion, token });
  } else {
    // Sin token de arranque: o no es una sesión del panel, o Claude Code
    // recargó el mod en el mismo proceso (`DEF-233`) y el de arranque ya se
    // canjeó. La copia recargada sigue con el de la sesión que guardó la
    // anterior, si es de esta misma sesión y de este mismo Mycelium.
    token = await canalGuardado($, url, sesion);
  }
  if (!token) return;

  st.sesion = sesion;
  st.relativa = crearRelativizador(vault || e.cwd);
  st.vault = vault || "";
  st.capturas = capturas || "";
  st.cwd = typeof e.cwd === "string" ? e.cwd : "";
  st.canal = crearCanal($, { url, token, sesion }, (orden) => manejarOrden($, orden));
  st.activo = true;

  let version = VERSION_RESERVA;
  try {
    version = JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)).version ?? version;
  } catch {
    // La de reserva.
  }
  let versionServicio;
  try {
    versionServicio = (await $.session.version()).version;
    st.versionServicio = versionServicio;
  } catch {
    versionServicio = undefined;
  }
  let modelo;
  try {
    modelo = await $.session.model();
  } catch {
    modelo = undefined;
  }
  // Una sesión retomada ya tiene nombre en Claude Code: el primer mensaje no
  // propone otro (`DEF-226`; `turns` da 0 al retomar, y la pista pisaba el
  // renombre). Rust decide el nombre de todos modos (`titulo_de_lote`).
  try {
    st.titulado = (await $.env.get("MYCELIUM_PANEL_RETOMADA")) === "1" || (await $.session.turns()) > 0;
  } catch {
    st.titulado = false;
  }
  // El plan nativo solo si la sesión tiene la herramienta (en 2.1.332, con la
  // configuración del usuario, ni TodoWrite ni TaskCreate estaban).
  let capacidades = CAPACIDADES;
  try {
    const herramientas = new Set((await $.tool.list()).map((t) => t.name));
    if (!herramientas.has("TodoWrite") && !herramientas.has("TaskCreate")) capacidades = CAPACIDADES.filter((c) => c !== "tareas");
  } catch {
    // Sin la lista, se declara: el bloque queda vacío si nunca llega un plan.
  }
  // Pulsar los botones de otros mods: solo si Mycelium dio un atajo que pueda
  // escribir para alguna de las acciones prestables (ver `mods.js`).
  try {
    modsAtajos(mods, await $.env.get("MYCELIUM_PANEL_ATAJOS"));
  } catch {
    // Sin atajos, no se declara.
  }
  if (modsPuedePulsar(mods)) capacidades = [...capacidades, "mods_pulsar"];
  // El modo de permisos (`FUN-S-52`): solo si el motor lo informa.
  try {
    const { value } = await $.state.get({ plugin: "engine", key: "mode" });
    if (typeof value === "string" && value) st.modo = value;
  } catch {
    st.modo = undefined;
  }
  if (st.modo) capacidades = [...capacidades, "modo_permisos"];

  emitir({
    tipo: "hola",
    protocolo: PROTOCOLO_VERSION,
    servicio: "claude-code",
    version_servicio: versionServicio,
    version_adaptador: version,
    capacidades,
    cwd: e.cwd,
    ...(modelo ? { modelo: nombreModelo(modelo) } : {}),
  });
  if (modelo) informarModelo(modelo, true);
  informarModo(true);
  try {
    modsPropio(mods, $.plugin.name);
  } catch {
    // El de reserva.
  }
  st.canal.arrancarOrdenes();
  void emitirComandos($, true);
  void emitirConsumo($, true);
}

/**
 * Dónde queda el token de la sesión para una recarga del mod (`DEF-233`):
 * `$.state`, que el motor guarda **en memoria, por sesión** y conserva al
 * recargar el módulo (las variables del módulo empiezan de cero). No va al
 * entorno (lo heredaría todo lo que Claude Code lance), ni a `$.store` (es un
 * archivo en disco que comparten las sesiones).
 */
const CANAL_GUARDADO = { plugin: "mycelium-panel", key: "canal" };

/** Guarda el canal de la sesión para una recarga. Si no se puede, no frena. */
async function guardarCanal($, canal) {
  try {
    await $.state.set(CANAL_GUARDADO, canal);
  } catch {
    // Sin dónde guardarlo, una recarga deja la sesión sin canal (y el panel lo dice).
  }
}

/** El token que guardó la copia anterior del mod, si es de esta sesión y de esta URL. */
async function canalGuardado($, url, sesion) {
  try {
    const { value } = await $.state.get(CANAL_GUARDADO);
    if (!value || value.url !== url || value.sesion !== sesion) return null;
    return typeof value.token === "string" && /^[0-9a-f]{64}$/i.test(value.token) ? value.token : null;
  } catch {
    return null;
  }
}

/** Olvida el canal guardado: la sesión terminó. */
async function olvidarCanal($) {
  try {
    await $.state.set(CANAL_GUARDADO, null);
  } catch {
    // Muere con el proceso.
  }
}

/** El motor cambió el modo: se avisa a quien espera y, fuera de un recorrido, a la pestaña. */
function observarModo(modo) {
  st.modo = modo;
  for (const w of [...st.esperasModo]) w(modo);
  if (!st.cambiandoModo) informarModo();
}

/** Manda `modo_permisos` si cambió (o siempre, con `forzar`). */
function informarModo(forzar = false) {
  if (!st.modo || (!forzar && st.modo === st.modoInformado)) return;
  st.modoInformado = st.modo;
  emitir({ tipo: "modo_permisos", modo: st.modo });
}

/** Manda `modelo` si cambió (o siempre, con `forzar`). */
function informarModelo(modelo, forzar = false) {
  if (!modelo || (!forzar && modelo === st.modeloInformado)) return;
  st.modeloInformado = modelo;
  emitir({ tipo: "modelo", modelo: nombreModelo(modelo) });
}

function cerrarTextoPendiente(soloPrincipal = false) {
  for (const cerrar of st.cierresTexto) {
    if (soloPrincipal && cerrar.agente !== undefined) continue;
    try {
      cerrar();
    } catch {
      // Nada.
    }
    st.cierresTexto.delete(cerrar);
  }
}

async function prepararPaso($, e, herramienta) {
  const id = e.tool_use_id;
  const agente = e.agentId;
  let turno = turnoActual();
  if (agente !== undefined) {
    await asegurarAgente($, agente);
    const ag = st.agentes.get(agente);
    if (ag) {
      ag.pasos++;
      turno = ag.turno;
    }
  }
  const args = argumentos(e);
  const clase = clasePaso(herramienta);
  const objeto = objetoPaso(herramienta, args, st.relativa);
  const paso = { id, herramienta, clase, objeto, turno, agente, args, inicio: Date.now() };

  // Una edición: el contenido de antes, para la diferencia (y la propuesta, para el permiso).
  if (HERRAMIENTAS_EDICION.has(herramienta) && typeof args.file_path === "string") {
    paso.ruta = args.file_path;
    paso.viejo = await leerArchivo($, args.file_path);
    let propuesto = null;
    if (herramienta === "Write") propuesto = normalizarFinales(args.content ?? "");
    else if (herramienta === "Edit") propuesto = aplicarEdicion(paso.viejo, [args]);
    else if (Array.isArray(args.edits)) propuesto = aplicarEdicion(paso.viejo, args.edits);
    if (propuesto !== null && paso.viejo !== undefined) {
      paso.propuesta = diferenciaDeTextos(st.relativa(args.file_path), paso.viejo, propuesto);
    }
  }
  if (HERRAMIENTAS_AGENTE.has(herramienta)) {
    st.encargos.push({ paso: id, descripcion: args.description, tipo: args.subagent_type, encargo: args.prompt, turno });
  }
  st.pasos.set(id, paso);

  emitir({
    tipo: "paso_inicio",
    turno,
    paso: id,
    herramienta,
    clase,
    ...(objeto !== undefined ? { objeto } : {}),
    entrada: recortarEntrada(args),
    ...(agente ? { agente } : {}),
  });

  if (herramienta === "TodoWrite") {
    emitir({ tipo: "plan", turno, items: planDeTodoWrite(args.todos) });
  }
  if (HERRAMIENTAS_DE_LA_PERSONA.has(herramienta)) {
    // La pregunta (o el plan) se muestra cuando llega al hook del permiso
    // (`preguntar`). Si no llega (Mycelium sin canal, una versión que la
    // pregunta por otro lado), se sigue avisando que espera en la terminal.
    $.clock.after(ESPERA_PREGUNTA_MS, () => {
      if (paso.preguntada || !st.pasos.has(id)) return;
      // Con la pregunta, para que se lea en la pestaña aunque se responda en la terminal (`DEF-238`).
      const preguntas = herramienta === "AskUserQuestion" ? preguntasDeEntrada(args) : null;
      emitir({
        tipo: "espera_terminal",
        detalle: herramienta === "ExitPlanMode" ? "Claude pide aprobar un plan." : "Claude te hace una pregunta.",
        paso: id,
        ...(preguntas ? { preguntas } : {}),
        ...(st.versionServicio ? { version_servicio: st.versionServicio } : {}),
      });
    });
  }
  return paso;
}

async function terminarPaso($, paso, r) {
  const negado = typeof r?.deny === "string" || st.negados.has(paso.id);
  const ok = !negado && !r?.isError;
  let diferencia;
  if (ok && paso.ruta && paso.viejo !== undefined) {
    const nuevo = await leerArchivo($, paso.ruta);
    if (nuevo !== undefined && nuevo !== null) {
      diferencia = diferenciaDeTextos(st.relativa(paso.ruta), paso.viejo, nuevo) ?? undefined;
    }
  }
  if (ok && HERRAMIENTAS_TAREAS.has(paso.herramienta)) {
    actualizarTareas(paso, r);
  }
  observarFondo($, paso, r, ok);
  emitir({
    tipo: "paso_fin",
    turno: paso.turno,
    paso: paso.id,
    ok,
    resumen: negado ? "negado" : resumenResultado(paso.herramienta, r, diferencia),
    salida: salidaRecortada(r),
    ...(diferencia ? { diferencia } : {}),
    ...(negado ? { negado: true } : {}),
    ...(paso.agente ? { agente: paso.agente } : {}),
  });
  programarConsumo($);
}

/**
 * Una tarea en segundo plano que empieza (un comando con `run_in_background`, un
 * monitor) o que se detiene (`TaskStop`), por el resultado de su paso (`FUN-M-64`).
 */
function observarFondo($, paso, r, ok) {
  try {
    if (!ok) return;
    const nueva = tareaDeResultado(paso.herramienta, paso.args, r, paso.inicio, paso.agente);
    if (nueva) {
      st.fondo.set(nueva.id, nueva);
      emitirFondo();
      vigilarFondo($);
    }
    const detenida = tareaDetenida(paso.herramienta, paso.args, r);
    if (detenida && st.fondo.delete(detenida)) {
      emitirFondo();
      void revisarEsperando($);
    }
  } catch {
    // Observar.
  }
}

/**
 * Mientras haya tareas en segundo plano, mira en la transcripción cuáles
 * terminaron (`DEF-239`): el aviso del motor no llega a los hooks hasta que el
 * turno sigue, y con la sesión detenida en una pregunta (o en un comando largo)
 * la lista mostraba como corriendo lo que ya había terminado.
 */
function vigilarFondo($) {
  if (st.vigiaFondo) return;
  const vigia = { ruta: undefined, hasta: 0, resto: "" };
  st.vigiaFondo = vigia;
  const pasada = async () => {
    try {
      if (st.activo && st.fondo.size > 0) await mirarTranscripcion($, vigia);
    } catch {
      // Sin transcripción legible queda lo de antes: el aviso y la conciliación.
    }
    if (st.activo && st.fondo.size > 0) $.clock.after(INTERVALO_FONDO_MS, () => void pasada());
    else st.vigiaFondo = null;
  };
  void pasada();
}

async function mirarTranscripcion($, vigia) {
  const { transcriptPath: ruta } = await $.session.info();
  if (!ruta) return;
  const { size } = await $.fs.stat(ruta);
  if (typeof size !== "number") return;
  if (vigia.ruta !== ruta || size < vigia.hasta) {
    vigia.ruta = ruta;
    vigia.resto = "";
    vigia.hasta = Math.max(0, size - TOPE_COLA_TRANSCRIPCION);
  }
  if (size === vigia.hasta) return;
  const desde = Math.max(vigia.hasta, size - TOPE_COLA_TRANSCRIPCION);
  // Si se saltó algo, lo que había quedado a medias ya no sirve.
  if (desde > vigia.hasta) vigia.resto = "";
  const nuevo = await $.fs.read(ruta, { offset: desde, length: size - desde });
  vigia.hasta = size;
  const { ids, resto } = finesEnTranscripcion(vigia.resto + nuevo);
  vigia.resto = resto;
  // Los agentes que esperaban no se dan por terminados acá: el aviso los despierta.
  let cambio = false;
  for (const id of ids) if (st.fondo.delete(id)) cambio = true;
  if (cambio) emitirFondo();
}

/**
 * El plan de las herramientas de tareas (TaskCreate, TaskUpdate, TaskList,
 * TaskGet), armado como el de TodoWrite: la sección Tareas del panel
 * (`aplicarTarea` de pasos.js, `DEF-234`).
 */
function actualizarTareas(paso, r) {
  const res = r?.result && typeof r.result === "object" ? r.result : {};
  if (!aplicarTarea(st.tareas, paso.herramienta, paso.args, res)) return;
  emitir({ tipo: "plan", turno: paso.turno, items: planDeTodoWrite([...st.tareas.values()]) });
}

/**
 * Una pregunta de Claude (AskUserQuestion) o un plan para aprobar
 * (ExitPlanMode), en el hook del permiso (`DEF-229`): es el momento en que el
 * motor abre su diálogo, y el único en que un hook puede contestarlo. El motor
 * acepta, solo para esas dos herramientas, que un `classic.PermissionRequest`
 * las permita con `updatedInput`: así dan por respondido lo que exigen a la
 * persona. La respuesta de una pregunta va en `answers` (pregunta → respuesta,
 * varias unidas por «, »), que es lo que el diálogo de la terminal escribe
 * ahí; un plan aprobado va con la entrada tal cual (la herramienta vuelve al
 * modo de antes de planificar) y uno que no, se niega con lo que dijo la
 * persona, y Claude sigue planificando.
 *
 * Sin canal (Mycelium caído), o con una entrada que no se sabe mostrar, se
 * responde en la terminal, como antes. Si la persona la contesta en la
 * terminal cruda, el turno sigue y la tarjeta se cierra sola (`tool.call`).
 */
async function preguntar($, e, next, herramienta) {
  let pregunta;
  let pendiente;
  try {
    const args = e.tool_input && typeof e.tool_input === "object" ? e.tool_input : {};
    const esPlan = herramienta === "ExitPlanMode";
    const plan = esPlan ? await planDe($, args) : undefined;
    const preguntas = esPlan ? [] : preguntasDeEntrada(args);
    const { paso } = buscarPasoPendiente(herramienta, args, e.agent_id);
    if (!preguntas || st.canal.caido()) {
      if (paso) paso.preguntada = false;
      return next(e);
    }
    if (paso) paso.preguntada = true;
    pregunta = `preg-${paso?.id ?? `${Date.now()}`}`;
    let respuesta = null;
    pendiente = {
      paso: paso?.id,
      preguntas,
      esPlan,
      resolver: (valor) => {
        if (respuesta === null) respuesta = valor;
      },
    };
    st.preguntas.set(pregunta, pendiente);
    emitir({
      tipo: "pregunta",
      turno: paso?.turno ?? turnoActual(),
      pregunta,
      ...(paso ? { paso: paso.id } : {}),
      preguntas,
      ...(esPlan ? { clase: "plan", ...(plan ? { plan } : {}) } : {}),
      ...(e.agent_id ? { agente: e.agent_id } : {}),
    });

    // Espera como un permiso: con sus propios GET /ordenes cortos.
    const desde = Date.now();
    while (respuesta === null) {
      if (next.signal?.aborted) respuesta = { por: "terminal", cancelada: true };
      else if (Date.now() - desde > ESPERA_PERMISO_MS) respuesta = { por: "terminal", vencida: true };
      else if (st.canal.caido()) respuesta = { por: "terminal", sinCanal: true };
      else await esperarOrdenes($, st.canal, ESPERA_ORDENES_PERMISO_MS);
    }
    st.preguntas.delete(pregunta);

    if (respuesta.plan && respuesta.por === "usuario") {
      emitir({ tipo: "pregunta_resuelta", pregunta, por: "usuario", plan: respuesta.plan, ...(respuesta.motivo ? { motivo: respuesta.motivo } : {}) });
      if (respuesta.plan === "aprobar") return { decision: { behavior: "allow", updatedInput: { ...args } } };
      return {
        decision: {
          behavior: "deny",
          message: respuesta.motivo
            ? `El usuario no aprobó el plan y quiere seguir planificando: ${respuesta.motivo}`
            : "El usuario no aprobó el plan: quiere seguir planificando. Sigue en modo plan.",
        },
      };
    }
    if (respuesta.respuestas && respuesta.por === "usuario") {
      emitir({ tipo: "pregunta_resuelta", pregunta, por: "usuario", respuestas: respuesta.respuestas });
      return { decision: { behavior: "allow", updatedInput: { ...args, answers: respuesta.respuestas } } };
    }
    if (respuesta.sinCanal || respuesta.vencida) {
      // Que la responda en la terminal, como antes (el diálogo sigue abierto ahí).
      emitir({ tipo: "pregunta_resuelta", pregunta, por: "terminal" });
      if (respuesta.sinCanal) return next(e);
      return {
        decision: { behavior: "deny", message: "Nadie respondió la pregunta en el panel de Mycelium a tiempo. Vuelve a preguntar si todavía hace falta." },
      };
    }
    // Contestada en la terminal cruda (el motor ya siguió) o cortada.
    emitir({ tipo: "pregunta_resuelta", pregunta, por: respuesta.por, ...(respuesta.respuestas ? { respuestas: respuesta.respuestas } : {}) });
    if (respuesta.cancelada && respuesta.por === "usuario") {
      // `cortarTurno` corta el turno enseguida: esto solo cierra el diálogo.
      return { decision: { behavior: "deny", message: "El usuario interrumpió el turno sin responder la pregunta." } };
    }
    return next(e);
  } catch {
    if (pregunta) {
      st.preguntas.delete(pregunta);
      emitir({ tipo: "pregunta_resuelta", pregunta, por: "terminal" });
    }
    // Que la responda en la terminal: nunca se inventa una respuesta.
    return next(e);
  }
}

/**
 * El plan que se aprueba: el que trae la llamada (`plan`) o, si no, el del
 * archivo del plan (`planFilePath`). `undefined` si no se puede leer: la
 * tarjeta dice que se ve en la terminal.
 */
async function planDe($, args) {
  if (typeof args.plan === "string" && args.plan.trim()) return recortarPlan(args.plan);
  if (typeof args.planFilePath === "string" && args.planFilePath) {
    const texto = await leerArchivo($, args.planFilePath);
    if (typeof texto === "string" && texto.trim()) return recortarPlan(texto);
  }
  return undefined;
}

const TOPE_PLAN = 64 * 1024;
const recortarPlan = (t) =>
  t.length > TOPE_PLAN ? `${t.slice(0, TOPE_PLAN)}\n\n… [${t.length - TOPE_PLAN} caracteres más: el plan entero está en la terminal]` : t;

/** Las respuestas de un AskUserQuestion ya resuelto (lo que devolvió `tool.call`), si las trae. */
function respuestasDe(r) {
  const a = r?.result && typeof r.result === "object" ? r.result.answers : undefined;
  if (!a || typeof a !== "object") return undefined;
  const salida = {};
  for (const [k, v] of Object.entries(a)) if (typeof v === "string") salida[k] = v;
  return Object.keys(salida).length ? salida : undefined;
}

/**
 * El paso en curso al que corresponde un pedido de permiso. `PermissionRequest`
 * no trae el id de la llamada: se busca por herramienta, subagente y entrada.
 * `exacto` dice si la entrada coincide: si no, el paso sirve para ubicar el
 * pedido en el rastro, pero su diferencia no es la de este pedido.
 */
function buscarPasoPendiente(herramienta, args, agente) {
  let firma;
  try {
    firma = JSON.stringify(args);
  } catch {
    firma = undefined;
  }
  let candidato;
  for (const paso of st.pasos.values()) {
    if (paso.herramienta !== herramienta || paso.agente !== (agente || undefined)) continue;
    let igual = false;
    try {
      igual = firma !== undefined && JSON.stringify(paso.args) === firma;
    } catch {
      igual = false;
    }
    if (igual) return { paso, exacto: true };
    candidato = paso;
  }
  return { paso: candidato, exacto: false };
}

/** La diferencia que dejaría una edición con esta entrada, leyendo el archivo ahora (`null` si no se puede saber). */
async function propuestaDe($, herramienta, args) {
  try {
    if (typeof args.file_path !== "string") return null;
    const viejo = await leerArchivo($, args.file_path);
    if (viejo === undefined) return null;
    let propuesto = null;
    if (herramienta === "Write") propuesto = normalizarFinales(args.content ?? "");
    else if (herramienta === "Edit") propuesto = aplicarEdicion(viejo, [args]);
    else if (Array.isArray(args.edits)) propuesto = aplicarEdicion(viejo, args.edits);
    if (propuesto === null) return null;
    return diferenciaDeTextos(st.relativa(args.file_path), viejo, propuesto);
  } catch {
    return null;
  }
}

async function leerArchivo($, ruta) {
  try {
    if (!(await $.fs.exists(ruta))) return null;
    const { size } = await $.fs.stat(ruta);
    if (typeof size === "number" && size > TOPE_ARCHIVO) return undefined;
    return await $.fs.read(ruta);
  } catch {
    return undefined;
  }
}

/**
 * Anuncia un subagente la primera vez que aparece (su turno, un paso o un
 * pedido), y otra vez si ya había terminado y vuelve a trabajar: Claude lo
 * retomó con `SendMessage` y sigue con el mismo `agentId` (`DEF-228`). Uno que
 * sigue vivo no se anuncia dos veces.
 */
function asegurarAgente($, agentId, textoInicio) {
  const conocido = st.agentes.get(agentId);
  if (conocido) {
    if (conocido.terminado) retomarAgente(agentId, conocido, textoInicio);
    return Promise.resolve();
  }
  let alta = st.altasAgente.get(agentId);
  if (alta) return alta;
  alta = (async () => {
    let info;
    try {
      info = (await $.agent.list()).find((a) => a.id === agentId);
    } catch {
      info = undefined;
    }
    // Su llamada a Agent/Task: por el encargo exacto, por la descripción, o la más vieja.
    let idx = textoInicio ? st.encargos.findIndex((x) => x.encargo === textoInicio) : -1;
    if (idx < 0 && info) idx = st.encargos.findIndex((x) => x.descripcion === info.description);
    if (idx < 0 && st.encargos.length > 0) idx = 0;
    const encargo = idx >= 0 ? st.encargos.splice(idx, 1)[0] : undefined;
    const turno = encargo?.turno ?? turnoActual();
    let transcripcion;
    try {
      const { transcriptPath } = await $.session.info();
      if (transcriptPath) transcripcion = transcriptPath.replace(/\.jsonl$/, "") + `/subagents/agent-${agentId}.jsonl`;
    } catch {
      transcripcion = undefined;
    }
    const tipo = info?.type ?? encargo?.tipo ?? "general-purpose";
    const tarea = info?.description ?? encargo?.descripcion ?? "";
    st.agentes.set(agentId, { turno, inicio: info?.startTime ?? Date.now(), pasos: 0, transcripcion, tipo, tarea, terminado: false });
    const texto = encargo?.encargo ?? textoInicio;
    emitir({
      tipo: "agente_inicio",
      agente: agentId,
      ...(encargo?.paso ? { padre_paso: encargo.paso } : {}),
      tipo_agente: tipo,
      tarea,
      ...(texto ? { encargo: texto.length > TOPE_ENCARGO ? `${texto.slice(0, TOPE_ENCARGO)}…` : texto } : {}),
      ...(transcripcion ? { transcripcion } : {}),
    });
  })();
  st.altasAgente.set(agentId, alta);
  return alta;
}

/** El agente terminó (o falló): `agente_fin`. Si Claude lo retoma, `asegurarAgente` lo vuelve a anunciar. */
function terminarAgente(agentId, ag, ok) {
  ag.terminado = true;
  ag.esperando = false;
  emitir({
    tipo: "agente_fin",
    agente: agentId,
    ok,
    pasos: ag.pasos,
    duracion_ms: Date.now() - ag.inicio,
    ...(ag.transcripcion ? { transcripcion: ag.transcripcion } : {}),
  });
}

/**
 * ¿El agente terminó su turno pero espera algo en segundo plano (`DEF-231`)?
 * El motor lo dice en `$.agent.list()`: `waiting` es un agente «held» por
 * trabajo en segundo plano suyo (`AgentStatus`); `taskStatus` dice `completed`
 * aunque algo lo retenga, así que no sirve. Por si el estado todavía no cambió
 * al llegar `turn.complete`, también cuenta lo que este adaptador sabe: una
 * tarea en segundo plano que lanzó ese agente y no terminó (`fondo.js`).
 */
async function agenteEspera($, agentId) {
  for (const t of st.fondo.values()) if (t.agente === agentId) return true;
  try {
    const info = (await $.agent.list()).find((a) => a.id === agentId);
    return info?.status === "waiting";
  } catch {
    return false;
  }
}

/**
 * Los agentes que esperaban algo en segundo plano y ya no (`DEF-231`): si no
 * retomaron, terminaron. Se mira cuando cambia la lista de tareas (un aviso de
 * fin, `TaskStop`, la conciliación de `Stop`). Uno que retoma se ve por su
 * `turn.start` y sigue su curso.
 */
async function revisarEsperando($) {
  for (const [id, ag] of st.agentes) {
    if (!ag.esperando || ag.terminado) continue;
    if ([...st.fondo.values()].some((t) => t.agente === id)) continue;
    let estado;
    try {
      estado = (await $.agent.list()).find((a) => a.id === id)?.status;
    } catch {
      estado = undefined;
    }
    // Sigue esperando (otra cosa suya) o ya está trabajando de nuevo: nada.
    if (estado === "waiting" || estado === "running" || estado === "pending") continue;
    if (!ag.esperando || ag.terminado) continue;
    terminarAgente(id, ag, estado ? estado === "completed" || estado === "idle" : ag.okEspera !== false);
  }
}

/** Un agente terminado que vuelve a trabajar: tramo nuevo, desde ahora, en el turno de ahora. */
function retomarAgente(agentId, ag, textoInicio) {
  ag.terminado = false;
  ag.inicio = Date.now();
  ag.turno = turnoActual();
  emitir({
    tipo: "agente_inicio",
    agente: agentId,
    tipo_agente: ag.tipo ?? "general-purpose",
    tarea: ag.tarea ?? "",
    ...(textoInicio ? { encargo: textoInicio.length > TOPE_ENCARGO ? `${textoInicio.slice(0, TOPE_ENCARGO)}…` : textoInicio } : {}),
    ...(ag.transcripcion ? { transcripcion: ag.transcripcion } : {}),
  });
}

function observarAviso(mensaje) {
  const nombre = mensaje?.name ?? mensaje?.subtype;
  if (nombre !== "api_error") return;
  const m = mensaje;
  const intento = m.retryAttempt ?? m.attempt;
  if (typeof intento !== "number") return;
  const espera = m.retryInMs;
  emitir({
    tipo: "reintento",
    intento,
    ...(typeof m.maxRetries === "number" ? { maximo: m.maxRetries } : {}),
    ...(typeof espera === "number" ? { a_las: Date.now() + espera } : {}),
    ...(m.error?.message ? { motivo: String(m.error.message) } : {}),
  });
}

function enviarConsumo(u) {
  st.consumoUltimo = Date.now();
  const limites = (u.rateLimits ?? []).map((l) => ({
    ventana: VENTANAS[l.kind] ?? l.kind,
    usado: l.percentUsed,
    ...(l.resetsAt ? { reinicia: l.resetsAt } : {}),
  }));
  const consumo = {
    ...(typeof u.context?.percent === "number" ? { contexto: u.context.percent } : {}),
    ...(typeof u.context?.tokens === "number" ? { tokens: u.context.tokens } : {}),
    ...(typeof u.cost?.usd === "number" ? { costo_usd: u.cost.usd } : {}),
    limites,
  };
  // La misma lectura dos veces seguidas (session.measure y el fin del turno) no se repite.
  const clave = JSON.stringify(consumo);
  if (clave !== st.consumoClave) {
    st.consumoClave = clave;
    emitir({ tipo: "consumo", consumo });
  }
  for (const l of limites) {
    const claveLimite = `${l.ventana}|${l.reinicia ?? ""}`;
    if (l.usado >= 100 && !st.limitesAvisados.has(claveLimite)) {
      st.limitesAvisados.add(claveLimite);
      emitir({ tipo: "limite_alcanzado", ventana: l.ventana, ...(l.reinicia ? { vuelve: l.reinicia } : {}) });
    }
  }
}

async function emitirConsumo($, forzar) {
  if (!st.activo) return;
  if (!forzar && Date.now() - st.consumoUltimo < INTERVALO_CONSUMO_MS) return programarConsumo($);
  try {
    enviarConsumo(await $.session.usage());
  } catch {
    // Sin lectura no se inventa nada.
  }
}

function programarConsumo($) {
  if (st.consumoProgramado) return;
  st.consumoProgramado = true;
  const falta = Math.max(0, INTERVALO_CONSUMO_MS - (Date.now() - st.consumoUltimo));
  $.clock.after(falta, () => {
    st.consumoProgramado = false;
    void emitirConsumo($, true);
  });
}

async function emitirComandos($, forzar) {
  if (!st.activo) return;
  try {
    const lista = await $.command.list();
    modsComandos(mods, lista);
    st.comandosNombres = new Set(lista.map((c) => c.name));
    const comandos = lista.map((c) => ({
      nombre: c.name,
      ...(c.description ? { descripcion: c.description } : {}),
      // `user` son los archivos propios del usuario o del proyecto: en un vault de
      // Mycelium, sus skills. `plugin` y `mcp` (los prompts de un servidor MCP) van
      // como plugin. El motor no distingue skill de comando propio.
      origen: c.source === "builtin" ? "servicio" : c.source === "user" ? "skill" : "plugin",
      ...(c.plugin ? { mod: c.plugin } : {}),
    }));
    const clave = JSON.stringify(comandos);
    if (!forzar && clave === st.comandosClave) return;
    st.comandosClave = clave;
    emitir({ tipo: "comandos", comandos });
  } catch {
    // Sin lista, no se manda.
  }
}

/**
 * El aviso como le llega al modelo: un recordatorio del plugin pegado al
 * resultado de una herramienta. Tal cual, el modelo lo tomó por una instrucción
 * inyectada en el archivo que leía y lo ignoró (prueba del 2026-11-28): por eso
 * dice de quién es.
 */
function textoAviso(texto) {
  return [
    "Mensaje del usuario, escrito en el panel de Claude de Mycelium mientras trabajas.",
    "No viene de un archivo ni de una herramienta: lo escribió la persona con la que conversas.",
    "Tenlo en cuenta sin abandonar la tarea en curso:",
    "",
    String(texto ?? ""),
  ].join("\n");
}

/**
 * El texto con los adjuntos: las notas del vault (rutas relativas) como
 * menciones `@ruta` (entre comillas si la ruta lleva espacios: si no, Claude
 * Code la corta en el primero, `DEF-241`); lo pegado del portapapeles (`FUN-S-48`: una captura de la
 * carpeta de capturas, una copia en `.mycelium/pegados/`, archivos copiados en
 * el Explorador) llega con su ruta **absoluta**, que puede llevar espacios
 * («Capturas de pantalla») y una mención se partiría: va en una lista aparte
 * para que Claude lo lea con Read, que le muestra las imágenes como imágenes.
 */
export function textoConAdjuntos(texto, adjuntos) {
  if (!Array.isArray(adjuntos) || adjuntos.length === 0) return texto;
  const rutas = adjuntos.map((a) => String(a).replace(/\\/g, "/"));
  const absoluta = (a) => /^[A-Za-z]:\//.test(a) || a.startsWith("/");
  const relativas = rutas.filter((a) => !absoluta(a));
  const absolutas = rutas.filter(absoluta);
  const partes = [];
  if (texto) partes.push(texto);
  if (relativas.length) partes.push(relativas.map((a) => (/\s/.test(a) ? `@"${a}"` : `@${a}`)).join(" "));
  if (absolutas.length) {
    partes.push(["Archivos adjuntos (léelos con Read; las imágenes se ven así):", ...absolutas.map((a) => `- ${a}`)].join("\n"));
  }
  return partes.join("\n\n");
}

function esperarQuieta($) {
  if (st.turno === null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let hecho = false;
    const fin = (v) => {
      if (hecho) return;
      hecho = true;
      resolve(v);
    };
    st.esperandoQuieta.push(fin);
    $.clock.after(ESPERA_QUIETA_MS, () => fin(st.turno === null));
  });
}

async function enviar($, orden) {
  const adjuntos = Array.isArray(orden.adjuntos) && orden.adjuntos.length ? orden.adjuntos : undefined;
  // Un comando escrito a mano (`/context`, `/progreso tablero`) no va como
  // mensaje: `$.prompt.submit` no acepta comandos y el texto le llegaría al
  // modelo tal cual. Se corre con `$.command.run`, como desde el autocompletado.
  const escrito = comandoEscrito(orden.texto ?? "");
  if (escrito) {
    const argumentos = textoConAdjuntos(escrito.argumentos ?? "", adjuntos);
    return correrComando($, { id: orden.id, nombre: escrito.nombre, argumentos });
  }
  const compuesto = textoConAdjuntos(orden.texto ?? "", adjuntos);
  st.envio = { compuesto, texto: orden.texto ?? "", adjuntos };
  let r;
  try {
    r = await $.prompt.submit({ text: compuesto, asUser: true });
  } catch (err) {
    st.envio = null;
    return { ok: false, error: errorDeEnvio(compuesto, err) };
  }
  if (r.drop !== undefined) {
    st.envio = null;
    return { ok: false, error: r.drop };
  }
  return { ok: true };
}

/** Lo que dice la persona cuando `$.prompt.submit` falla. */
function errorDeEnvio(texto, err) {
  // El motor toma como comando todo texto que empieza con «/» y no lo acepta
  // como mensaje (una ruta como `/tmp/x.md`, un comando mal escrito).
  if (/^\s*\//.test(texto)) return "Claude Code toma como comando todo mensaje que empieza con «/». Si es una ruta, escríbela después de alguna palabra.";
  return String(err?.message ?? err);
}

/** Si `nombre` es un comando de la sesión: `true`, `false`, o `null` si no se pudo leer la lista. */
async function existeComando($, nombre) {
  if (!st.comandosNombres?.has(nombre)) {
    // La lista cambia (un skill nuevo, un mod que se cargó): se vuelve a leer.
    try {
      st.comandosNombres = new Set((await $.command.list()).map((c) => c.name));
    } catch {
      return null;
    }
  }
  return st.comandosNombres.has(nombre);
}

/**
 * Corre un comando `/` (orden `comando`, o un `enviar` cuyo texto es un
 * comando). En la conversación se ve con `comando_inicio` y `comando_fin` (su
 * salida), salvo con `silencioso` (volver a abrir el panel de un mod). Un
 * comando que abre un turno (un skill, `/compact`) se ve además con sus eventos
 * de siempre.
 */
async function correrComando($, orden) {
  const nombre = String(orden.nombre ?? "").replace(/^\//, "").trim();
  const argumentos = typeof orden.argumentos === "string" && orden.argumentos.trim() ? orden.argumentos.trim() : undefined;
  if (!nombre) return { ok: false, error: "Falta el nombre del comando." };
  // `/model` guarda el modelo como predeterminado del usuario para todas las
  // sesiones y, a mitad de una conversación, abre un diálogo de confirmación
  // en la terminal oculta. El panel cambia el modelo con la orden `modelo`.
  if (nombre === "model") return { ok: false, error: "Para cambiar el modelo usa el selector de modelo de la pestaña: /model cambia el predeterminado de todas tus sesiones." };
  const existe = await existeComando($, nombre);
  if (existe === false) return { ok: false, error: `No existe el comando /${nombre}.` };
  // Si es el de un mod y abre un panel, es el que lo vuelve a abrir (el
  // `command.run` de un comando que corre este mod no pasa por sus hooks).
  modsComando(mods, { command: nombre, args: argumentos });
  const id = `cmd:${orden.id ?? Date.now()}`;
  const visible = orden.silencioso !== true;
  if (visible) emitir({ tipo: "comando_inicio", comando: id, nombre, ...(argumentos ? { argumentos } : {}), ...(orden.id ? { orden: orden.id } : {}) });
  const corriendo = { id, nombre, terminado: false };
  st.comandoCorriendo = corriendo;
  if (visible) st.comandoReciente = { nombre, hasta: Date.now() + VIGENCIA_COMANDO_MS };
  $.clock.after(ESPERA_COMANDO_MS, () => {
    if (corriendo.terminado || st.turno !== null || !visible || COMANDOS_LENTOS.has(nombre)) return;
    emitir({ tipo: "espera_terminal", detalle: `El comando /${nombre} espera una respuesta en la terminal. Ábrela con «Ver la terminal», respóndelo y vuelve: la sesión sigue aquí.` });
  });
  let r;
  let error;
  try {
    r = await $.command.run({ command: nombre, ...(argumentos ? { args: argumentos } : {}) });
  } catch (err) {
    error = String(err?.message ?? err) || `No se pudo correr /${nombre}.`;
  }
  corriendo.terminado = true;
  if (st.comandoCorriendo === corriendo) st.comandoCorriendo = null;
  // Sin texto (un comando que dibuja en la terminal, como `/context`), lo que le
  // deja al modelo es lo mismo dicho en Markdown: es lo que se muestra.
  const salida = salidaComando(r?.text) ?? salidaComando(Array.isArray(r?.context) ? r.context.join("\n\n") : undefined);
  if (!error && typeof r?.exitCode === "number" && r.exitCode !== 0) error = salida ?? `/${nombre} terminó con el código ${r.exitCode}.`;
  if (!error && esRenombre(nombre)) pistaDeNombre();
  if (visible) {
    emitir({
      tipo: "comando_fin",
      comando: id,
      ok: !error,
      ...(salida ? { salida } : {}),
      ...(error ? { error } : {}),
    });
  }
  return error ? { ok: false, error } : { ok: true };
}

/** `/rename` o su alias `/name`. */
export const esRenombre = (nombre) => nombre === "rename" || nombre === "name";

/**
 * Avisa a Rust que el nombre de la sesión pudo cambiar (`DEF-226`): un
 * `titulo` vacío es una pista, no un nombre. Rust lee el nombre de la
 * transcripción (lo que Claude Code escribió al renombrar) y, si cambió, lo
 * manda a todas las ventanas.
 */
function pistaDeNombre() {
  emitir({ tipo: "titulo", titulo: "" });
}

/**
 * Orden `renombrar` (la manda Rust, `claude_renombrar`): renombra la sesión
 * de Claude Code por el mismo camino que `/rename`, sin que se vea como un
 * comando en la conversación. Con la sesión viva es el único que vale: Claude
 * Code vuelve a escribir el título que tiene en memoria. `DEF-226`.
 */
async function renombrar($, orden) {
  const titulo = typeof orden.titulo === "string" ? orden.titulo.trim() : "";
  if (!titulo) return { ok: false, error: "Falta el nombre de la sesión." };
  let error;
  try {
    // Con tope: si `/rename` abriera un diálogo en la terminal oculta, la orden
    // no se queda esperando (y no frena las que vienen detrás).
    const vencido = Symbol("vencido");
    const tope = new Promise((resolver) => $.clock.after(ESPERA_COMANDO_MS, () => resolver(vencido)));
    const r = await Promise.race([$.command.run({ command: "rename", args: titulo }), tope]);
    if (r === vencido) error = "Claude Code no respondió a /rename.";
    else if (typeof r?.exitCode === "number" && r.exitCode !== 0) error = salidaComando(r?.text) ?? `/rename terminó con el código ${r.exitCode}.`;
  } catch (err) {
    error = String(err?.message ?? err) || "No se pudo correr /rename.";
  }
  if (error) {
    emitir({ tipo: "error", mensaje: `No se pudo renombrar la sesión de Claude Code: ${error}` });
    return { ok: false, error };
  }
  pistaDeNombre();
  return { ok: true };
}

/** Corta el turno en curso; los permisos que esperaban se niegan (cortar es no permitir). */
async function cortarTurno($) {
  for (const [, p] of st.permisos) p.resolver({ decision: "negar", por: "usuario", motivo: "Interrumpió el turno." });
  for (const [, p] of st.preguntas) p.resolver({ por: "usuario", cancelada: true });
  if (st.turno !== null) await $.turn.abort({ turnId: st.turno });
}

async function manejarOrden($, orden) {
  switch (orden?.orden) {
    case "enviar":
      if (st.turno !== null) return { ok: false, error: "Claude está trabajando: la sesión no está quieta." };
      if (st.comandoCorriendo) return { ok: false, error: `El comando /${st.comandoCorriendo.nombre} todavía no terminó: si espera en la terminal, respóndelo allí.` };
      return enviar($, orden);
    case "interrumpir":
      await cortarTurno($);
      return { ok: true };
    case "enviar_ahora": {
      await cortarTurno($);
      const quieta = await esperarQuieta($);
      if (!quieta) return { ok: false, error: "La sesión no quedó quieta tras cortar el turno." };
      return enviar($, orden);
    }
    case "avisar": {
      const r = await $.session.append({ message: { type: "user", content: [{ type: "text", text: textoAviso(orden.texto) }] } });
      if (r.deny !== undefined) return { ok: false, error: r.deny };
      st.avisosPendientes.push(orden.aviso);
      return { ok: true };
    }
    case "responder_permiso": {
      const p = st.permisos.get(orden.permiso);
      if (!p) return { ok: false, error: "Ese permiso ya no está pendiente." };
      p.resolver({ decision: orden.decision === "permitir" ? "permitir" : "negar", por: "usuario", siempre: orden.siempre, motivo: orden.motivo });
      return { ok: true };
    }
    case "responder_pregunta": {
      const p = st.preguntas.get(orden.pregunta);
      if (!p) return { ok: false, error: "Esa pregunta ya no está pendiente." };
      if (p.esPlan) {
        if (orden.plan !== "aprobar" && orden.plan !== "seguir") return { ok: false, error: "Falta si apruebas el plan." };
        const motivo = typeof orden.motivo === "string" && orden.motivo.trim() ? orden.motivo.trim() : undefined;
        p.resolver({ por: "usuario", plan: orden.plan, ...(motivo ? { motivo } : {}) });
        return { ok: true };
      }
      const revisadas = revisarRespuestas(p.preguntas, orden.respuestas);
      if (revisadas.error) return { ok: false, error: revisadas.error };
      p.resolver({ por: "usuario", respuestas: revisadas.respuestas });
      return { ok: true };
    }
    case "modelo": {
      const modelo = typeof orden.modelo === "string" ? orden.modelo.trim() : "";
      if (!modelo) return { ok: false, error: "Falta el modelo." };
      st.modeloSesion = modelo;
      informarModelo(modelo, true);
      return { ok: true };
    }
    case "comando":
      if (st.comandoCorriendo) return { ok: false, error: `El comando /${st.comandoCorriendo.nombre} todavía no terminó: si espera en la terminal, respóndelo allí.` };
      return correrComando($, orden);
    case "renombrar":
      return renombrar($, orden);
    case "pedir_comandos":
      await emitirComandos($, true);
      return { ok: true };
    case "pedir_consumo":
      await emitirConsumo($, true);
      return { ok: true };
    case "mods_suscribir":
      modsSuscribir($, mods, orden.activo === true);
      return { ok: true };
    case "mods_pulsar":
      return modsPulsar($, mods, orden);
    case "mods_pulsar_cancelar":
      return modsPulsarCancelar($, mods, orden);
    case "bash":
      return correrBash($, orden);
    case "modo_permisos":
      return cambiarModo($, orden);
    case "modo_sin_atajo":
      // Rust no tiene con qué pulsar `chat:cycleMode` (ver `modo.rs`).
      for (const w of [...st.esperasModo]) w(null, "sin_atajo");
      return { ok: true };
    default:
      return { ok: false, error: `Orden desconocida: ${orden?.orden}` };
  }
}

// ── El modo `!` (orden `bash`, capacidad `bash`; ver `bash.js`) ─────────────

/**
 * Un `<bash-input>` o un `<bash-stdout>` en la transcripción: el `!` se ve en la
 * conversación como un comando (`comando_inicio` con `clase: "bash"`) y su
 * salida como la de un comando. Vale para el que tecleó la pestaña y para uno
 * escrito en la terminal cruda.
 */
function observarBash(mensaje) {
  const b = leerBash(textoDeMensaje(mensaje));
  if (!b) return;
  if (b.entrada !== undefined) {
    const propio = st.bash && st.bash.fase === "enter" && st.bash.comando === b.entrada.trim() ? st.bash : null;
    const id = `bash:${propio ? propio.id : Date.now()}`;
    st.bashCorriendo = { id };
    emitir({ tipo: "comando_inicio", comando: id, nombre: b.entrada, clase: "bash", ...(propio ? { orden: propio.id } : {}) });
    if (propio) {
      propio.fase = "corriendo";
      propio.acuse?.(true);
    }
    return;
  }
  const corriendo = st.bashCorriendo;
  if (!corriendo) return;
  st.bashCorriendo = null;
  const salida = salidaComando(salidaBash(b));
  emitir({ tipo: "comando_fin", comando: corriendo.id, ok: true, ...(salida ? { salida } : {}) });
}

/**
 * Avisa a Rust qué teclear (`bash_teclas`) y espera a que la terminal lo procese.
 * Con un permiso pendiente no se teclea (una tecla podría contestarlo): se corta.
 */
async function teclearBash($, b, paso) {
  if (st.permisos.size > 0 || st.preguntas.size > 0) throw new Error(PERMISO_EN_MEDIO);
  emitir({ tipo: "bash_teclas", bash: b.id, paso });
  await st.canal.vaciar(1500);
  await $.clock.sleep(ESPERA_TECLA_BASH_MS);
}

/** Deja el prompt vacío y fuera del modo `!` (tras un intento que no llegó a correr). */
async function limpiarBash($, b) {
  try {
    await $.prompt.fill({ text: "", mode: "replace" });
    await teclearBash($, b, "salir");
  } catch {
    // Lo que se pudo.
  }
}

const PERMISO_EN_MEDIO = "Llegó un pedido de permiso mientras se tecleaba el comando: no se corrió.";

/** Por qué no se puede empezar un `!` ahora, o `null`. */
function bashNoPuede(comando) {
  const invalido = bashInvalido(comando);
  if (invalido) return invalido;
  if (st.turno !== null) return "Claude está trabajando: el modo ! se usa con la sesión quieta.";
  if (st.comandoCorriendo) return `El comando /${st.comandoCorriendo.nombre} todavía no terminó: si espera en la terminal, respóndelo allí.`;
  if (st.permisos.size > 0) return "Hay un permiso pendiente: respóndelo antes de correr un comando con !.";
  if (st.preguntas.size > 0) return "Claude te hizo una pregunta: respóndela antes de correr un comando con !.";
  if (st.bash || st.bashCorriendo) return "Ya hay un comando con ! corriendo: espera a que termine.";
  if (mods.pulsar) return "Se está pulsando el botón de un mod: vuelve a intentarlo en un momento.";
  const ajeno = modsFocoAjeno(mods);
  if (ajeno) return `El panel de ${ajeno} tiene el teclado en la terminal: ciérralo o sal de él con Esc en la terminal cruda.`;
  return null;
}

/** La orden `bash { id, comando }`: teclea `!comando` en el prompt oculto. */
async function correrBash($, orden) {
  const comando = typeof orden?.comando === "string" ? orden.comando.trim() : "";
  const id = String(orden?.id ?? Date.now());
  const noPuede = bashNoPuede(comando);
  if (noPuede) {
    // Rust olvida la orden también cuando no llega a empezar.
    emitir({ tipo: "bash_teclas", bash: id, paso: "fin" });
    return { ok: false, error: noPuede };
  }

  const b = { id, comando, fase: "preparando", acuse: null };
  st.bash = b;
  try {
    // 1. El prompt vacío: `fill` dice si hay un diálogo con el teclado.
    const f = await $.prompt.fill({ text: "", mode: "replace" });
    if (!f?.isFilled) {
      return {
        ok: false,
        error:
          f?.refusal === "dialog"
            ? "Claude Code tiene un diálogo abierto: respóndelo en la terminal cruda y vuelve a intentarlo."
            : "No se pudo usar el prompt de Claude Code.",
      };
    }
    // 2 y 3. Fuera del modo `!` si quedó puesto, y adentro de nuevo con `!`.
    let enModo = false;
    for (let intento = 0; intento < 2 && !enModo; intento++) {
      await teclearBash($, b, "salir");
      await teclearBash($, b, "modo");
      enModo = (await $.prompt.read()).text === "";
      if (!enModo) await $.prompt.fill({ text: "", mode: "replace" });
    }
    if (!enModo) {
      await limpiarBash($, b);
      return { ok: false, error: "El prompt de Claude Code no entró en modo !: vuelve a intentarlo." };
    }
    // 4. El comando, y Enter solo si el prompt dice exactamente eso.
    await teclearBash($, b, "texto");
    let escrito = false;
    for (let t = 0; t < ESPERA_TEXTO_BASH_MS && !escrito; t += 100) {
      escrito = (await $.prompt.read()).text === comando;
      if (!escrito) await $.clock.sleep(100);
    }
    if (!escrito) {
      await limpiarBash($, b);
      return { ok: false, error: "El comando no quedó escrito tal cual en el prompt de Claude Code: no se corrió." };
    }
    // 5. Enter y el acuse (`<bash-input>`), o el descarte si llegó como mensaje.
    const acuse = new Promise((resolver) => {
      b.acuse = resolver;
      $.clock.after(ESPERA_ACUSE_BASH_MS, () => resolver(null));
    });
    b.fase = "enter";
    await teclearBash($, b, "enter");
    const r = await acuse;
    if (r === true) return { ok: true };
    if (b.fase === "enter") await limpiarBash($, b);
    return {
      ok: false,
      error:
        r === false
          ? "El prompt de Claude Code no estaba en modo !: el comando no se corrió ni se envió a Claude."
          : "El comando no llegó a correr: mira la terminal cruda.",
    };
  } catch (err) {
    await limpiarBash($, b);
    if (err?.message === PERMISO_EN_MEDIO) return { ok: false, error: PERMISO_EN_MEDIO };
    return { ok: false, error: `No se pudo correr el comando: ${String(err?.message ?? err).slice(0, 200)}` };
  } finally {
    b.acuse = null;
    if (st.bash === b) st.bash = null;
    // Rust olvida el comando que tenía para esta orden.
    emitir({ tipo: "bash_teclas", bash: b.id, paso: "fin" });
  }
}

// ── El modo de permisos (orden `modo_permisos`, capacidad `modo_permisos`; ver `modo.js`) ──

/** Por qué no se puede pulsar `chat:cycleMode` ahora, o `null`. */
function modoNoPuede() {
  if (st.permisos.size > 0) return "Hay un permiso pendiente: respóndelo antes de cambiar el modo.";
  if (st.preguntas.size > 0) return "Claude te hizo una pregunta: respóndela antes de cambiar el modo.";
  if (st.bash) return "Se está escribiendo un comando con !: espera a que termine.";
  if (mods.pulsar) return "Se está pulsando el botón de un mod: vuelve a intentarlo en un momento.";
  const ajeno = modsFocoAjeno(mods);
  if (ajeno) return `El panel de ${ajeno} tiene el teclado en la terminal: ciérralo o sal de él con Esc en la terminal cruda.`;
  return null;
}

/**
 * Pide a Rust una pulsación de `chat:cycleMode` para la orden `id` y espera a
 * que el modo deje de ser `actual`. `null` si no cambió a tiempo.
 */
async function pulsarModo($, id, actual) {
  const noPuede = modoNoPuede();
  if (noPuede) throw new Error(noPuede);
  // Un diálogo con el teclado (un `/config`, la primera vez del modo auto) se
  // llevaría la tecla: `fill` sin texto lo dice sin tocar el prompt.
  const f = await $.prompt.fill({ text: "", mode: "append" });
  if (f && f.isFilled === false && f.refusal === "dialog") {
    throw new Error("Claude Code tiene un diálogo abierto: respóndelo en la terminal cruda y vuelve a intentarlo.");
  }
  let sinAtajo = false;
  const cambio = new Promise((resolver) => {
    const w = (modo, motivo) => {
      if (motivo === "sin_atajo") sinAtajo = true;
      if (modo !== actual) {
        st.esperasModo.delete(w);
        resolver(modo);
      }
    };
    st.esperasModo.add(w);
    $.clock.after(ESPERA_MODO_MS, () => {
      st.esperasModo.delete(w);
      resolver(null);
    });
  });
  emitir({ tipo: "modo_teclas", orden: id });
  await st.canal.vaciar(1500);
  const modo = await cambio;
  if (sinAtajo) {
    throw new Error("Tu Claude Code no tiene Shift+Tab (ni Alt+M) para cambiar de modo: lo reasignaste en keybindings.json y el panel no tiene con qué pulsarlo.");
  }
  if (modo) return modo;
  // Por si el aviso del motor no llegó: el modo, leído.
  try {
    const { value } = await $.state.get({ plugin: "engine", key: "mode" });
    if (typeof value === "string" && value !== actual) {
      st.modo = value;
      return value;
    }
  } catch {
    // Sin cambio.
  }
  return null;
}

/** La orden `modo_permisos { id, modo }`: recorre el ciclo de modos hasta `modo`. */
async function cambiarModo($, orden) {
  const objetivo = orden?.modo;
  const invalido = modoInvalido(objetivo);
  if (invalido) return { ok: false, error: invalido };
  if (st.cambiandoModo) return { ok: false, error: "Ya se está cambiando el modo: espera un momento." };
  const noPuede = modoNoPuede();
  if (noPuede) return { ok: false, error: noPuede };
  const id = String(orden?.id ?? Date.now());
  st.cambiandoModo = { id };
  try {
    const r = await recorrerModos({ objetivo, inicial: st.modo, pulsar: (actual) => pulsarModo($, id, actual) });
    return r.ok ? { ok: true } : { ok: false, error: errorDeRecorrido(r, objetivo) };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err).slice(0, 300) };
  } finally {
    st.cambiandoModo = null;
    // El modo en que quedó, una vez (los de paso no se informan).
    informarModo();
  }
}
