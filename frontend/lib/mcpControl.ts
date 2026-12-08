/**
 * El MCP de control en el frontend (`FUN-L-09`, Parte 1; spec en
 * `docs/features/mcp-control.md`). Solo desktop.
 *
 * Tres cosas:
 *
 * 1. **El interruptor**: encender o apagar el canal de ESTA ventana
 *    (`mcp_control_encender` / `mcp_control_apagar`, `src-tauri/src/control.rs`)
 *    y mantener el `.mcp.json` del vault, donde Claude Code encuentra el
 *    servidor.
 * 2. **La escucha**: Rust pasa cada pedido del servidor como evento
 *    `mcp-pedido` a esta ventana; acá se atiende y se contesta con
 *    `mcp_responder`. Si no se contesta en 10 s, Rust responde `OCUPADA`.
 * 3. **Las operaciones**: `estado` y `abrir`, sobre los stores que ya existen
 *    (`tabsStore`, `vaultStore`, `syncStore`). La lógica pura —resolver el
 *    objetivo, el salto, las candidatas— está en `lib/mcpControlLogica.ts`.
 *    Desde la Parte 2, las del calendario (`lib/mcpCalendario.ts`).
 * 4. **El registro de actividad** (Parte 2): cada operación —salvo `estado`—
 *    queda en `.mycelium/actividad.jsonl` con su efecto, lo que falló y cómo
 *    deshacerla (`stores/actividadIaStore.ts`, panel del rail).
 * 5. **Archivos y confirmaciones** (Parte 3): renombrar, mover, borrar y la
 *    papelera (`lib/mcpArchivos.ts`), y el permiso del usuario cuando el alcance
 *    es grande (abajo, «Confirmaciones»).
 * 6. **El diccionario del vault** (Parte 4): listar, agregar y quitar palabras
 *    por el mismo camino que el corrector (`lib/mcpDiccionario.ts`).
 * 7. **Consultar el índice** (`FUN-M-45`): buscar, los enlaces de una nota y
 *    evaluar una vista `.base`, de solo lectura (`lib/mcpIndice.ts`).
 * 8. **La salud del vault** (`FUN-L-30`): el informe y el chequeo de cierre de
 *    una nota, de solo lectura (`lib/mcpSalud.ts`).
 * 9. **Las sesiones** (`FUN-L-31`): cada pedido trae la sesión que lo hizo
 *    (`pedido.sesion`); Rust avisa cuáles están conectadas (`mcp-sesiones`).
 *    La tarea y las reservas (`lib/mcpSesiones.ts`), y el registro de
 *    actividad anota de qué sesión es cada entrada.
 * 10. **Los diagnósticos del editor** (`FUN-M-44`): lo marcado en las notas
 *     abiertas, de solo lectura (`lib/mcpSalud.ts`).
 * 11. **Elegir el panel y dividir** (`FUN-M-59`): `abrir` en un panel pedido y
 *     `dividir`, con las mismas acciones de `tabsStore` que usa el usuario.
 *     En otro panel que el del foco, lo abierto queda a la vista sin mover el
 *     foco (`DEF-188`); cada panel informa su posición y `panel` la acepta en
 *     vez del número (`FUN-S-44`, `lib/posicionPaneles.ts`).
 * 12. **Las bandejas** (`FUN-S-40`): leer la del vault y la personal, y quitar
 *     entradas por el camino de la app (`lib/mcpBandeja.ts`).
 * 13. **El tablero del panel de Claude** (`FUN-XL-06`): `mycelium_tablero`,
 *     la memoria de trabajo de la sesión que llama (`lib/mcpTablero.ts`).
 */
import { invoke } from "@tauri-apps/api/core";
import { seRegistra, type Atendido, type Objetivo, type Resultado } from "@/lib/actividadIa";
import { confirmarIa, retirarConfirmacion } from "@/lib/confirmar";
import * as archivos from "@/lib/mcpArchivos";
import { bandeja, FalloBandeja } from "@/lib/mcpBandeja";
import { tablero, FalloTablero } from "@/lib/mcpTablero";
import { FalloArchivos, mensajeRechazo, type Atendible } from "@/lib/mcpArchivos";
import * as calendario from "@/lib/mcpCalendario";
import { FalloCalendario } from "@/lib/mcpCalendario";
import { diccionario, FalloDiccionario } from "@/lib/mcpDiccionario";
import * as indice from "@/lib/mcpIndice";
import { FalloIndice } from "@/lib/mcpIndice";
import * as saludIa from "@/lib/mcpSalud";
import * as sesionesIa from "@/lib/mcpSesiones";
import { FalloSesiones } from "@/lib/mcpSesiones";
import { useSesionesIaStore } from "@/stores/sesionesIaStore";
import { setPendingMatch } from "@/lib/editor/pendingMatch";
// La versión y el hook, de sus módulos chicos: `framework.ts` y
// `skillsGeneradas.ts` suman ~390 KB que el workspace cargaba de entrada solo
// por estas tres constantes (`FUN-M-58`, C-H4).
import { FRAMEWORK_IA_VERSION } from "@/lib/ia/versionFramework";
import { ARCHIVO_SETTINGS, RUTA_HOOK, fusionarSettings, quitarDeSettings, scriptLibre } from "@/lib/ia/hookMvRm";
import { ARCHIVO_MCP_JSON, fusionarMcpJson, quitarDeMcpJson } from "@/lib/ia/mcpJson";
import { HOOK_MV_RM, MARCADOR_VERSION_IA } from "@/lib/ia/hookMvRmGenerado";
import { instruccionesParaIa } from "@/lib/ia/instruccionesInstaladas";
import { useInstruccionesIaStore } from "@/stores/instruccionesIaStore";
import { mismaRuta, resolverObjetivo, resolverSalto, tipoParaIa, type IrA } from "@/lib/mcpControlLogica";
import { tabIdDeArchivo, rutaDeTabArchivo } from "@/lib/otrosArchivos";
import {
  CALENDAR_TAB_ID,
  GRAPH_TAB_ID,
  seDuplicaAlDividir,
  tipoDePestana,
  tituloDePestana,
} from "@/lib/pestanas";
import { nombreDeVault } from "@/lib/vaultMode";
import { panelesEnPosicion, ubicarPaneles } from "@/lib/posicionPaneles";
import { usePanelLayoutStore } from "@/stores/panelLayoutStore";
import { useConfigLocalStore } from "@/stores/configLocalStore";
import { usePrefsVaultStore } from "@/stores/prefsVaultStore";
import { useSyncStore } from "@/stores/syncStore";
import { useActividadIaStore } from "@/stores/actividadIaStore";
import { allLeaves, findLeaf, useTabsStore, type LeafPane, type SplitEdge } from "@/stores/tabsStore";
import { useTerminalStore } from "@/stores/terminalStore";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import { nombreDePestana } from "@/lib/claude/estado";
import { esBorrador } from "@/lib/claude/pestana";
import { ETIQUETA_ETAPA, useVaultSessionStore } from "@/stores/vaultSessionStore";
import { useVaultStore } from "@/stores/vaultStore";

// ── El protocolo con Rust ───────────────────────────────────────────────────

/** Un pedido tal como lo emite `control.rs`. */
type Pedido = {
  id: string;
  op: string;
  args: Record<string, unknown>;
  vault: string;
  /** La sesión que lo pidió (`FUN-L-31`), tal como la mandó su servidor; `null` en uno viejo. */
  sesion?: unknown;
};

/** Error tipificado (spec § 3.1). */
type ErrorMcp = { codigo: string; mensaje: string; datos: unknown };

/** Lo que se le devuelve a Rust: `control.rs::armar_respuesta` le pone el id. */
type Respuesta = { ok: true; resultado: unknown } | { ok: false; error: ErrorMcp };

class FalloMcp extends Error {
  constructor(
    readonly codigo: string,
    mensaje: string,
    readonly datos: unknown = null,
  ) {
    super(mensaje);
  }
}

const fallo = (codigo: string, mensaje: string, datos: unknown = null) => new FalloMcp(codigo, mensaje, datos);

// ── Navegación ──────────────────────────────────────────────────────────────

/**
 * Cómo pone el workspace la URL en la nota activa (`router.replace`). La URL
 * es la fuente de navegación de la app (HU-20): abrir con foco sin tocarla
 * dejaría la pestaña activa desincronizada de lo que una recarga reabriría. La
 * registra `WorkspaceShell` al montarse; sin ella no hay workspace en pantalla.
 */
let navegar: ((notaId: string) => void) | null = null;

/** El nombre de una pestaña de Claude para la IA (`FUN-XL-06`): «Claude · <título>», como en la barra. */
function tituloClaudeMcp(sesion: string): string {
  if (esBorrador(sesion)) return nombreDePestana("Nueva sesión");
  return nombreDePestana(usePanelClaude.getState().sesiones[sesion]?.titulo ?? "Nueva sesión");
}

export function registrarNavegadorMcp(fn: ((notaId: string) => void) | null): void {
  navegar = fn;
}

// ── La escucha ──────────────────────────────────────────────────────────────

let escuchando: Promise<() => void> | null = null;

/**
 * Si el canal de ESTA ventana está abierto: lo pone `abrirCanal` cuando Rust
 * lo abrió y lo quita `cerrarCanal` antes de cerrarlo. Un pedido que llega con
 * el canal cerrado no se atiende.
 */
let canalAbierto = false;

/**
 * Instala, una vez por webview, el oyente de `mcp-pedido`. Escucha solo los
 * eventos dirigidos a ESTA ventana (Rust los emite con `emit_to` a su
 * etiqueta) y además comprueba el vault: con varias ventanas abiertas, cada
 * una atiende únicamente lo suyo (`FUN-L-16`). Se quita al cerrar el canal
 * (`soltarEscucha`).
 *
 * Que el evento venga de Rust lo garantiza la capability de la ventana: las
 * webviews pueden escuchar eventos pero no emitirlos (`capabilities/default.json`).
 */
function asegurarEscucha(): Promise<() => void> {
  escuchando ??= (async () => {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const ventana = getCurrentWebviewWindow();
    const dejarPedidos = await ventana.listen<Pedido>("mcp-pedido", (evento) => {
      void contestar(evento.payload);
    });
    // Las sesiones conectadas (`FUN-L-31`): la lista entera cada vez que cambia.
    const dejarSesiones = await ventana
      .listen<{ sesiones: unknown[] }>("mcp-sesiones", (evento) => {
        if (!controlVigente()) return;
        useSesionesIaStore.getState().fijarConectadas(evento.payload?.sesiones ?? []);
      })
      .catch((e) => {
        dejarPedidos();
        throw e;
      });
    return () => {
      dejarPedidos();
      dejarSesiones();
    };
  })().catch((e) => {
    escuchando = null;
    throw e;
  });
  return escuchando;
}

/** Quita los oyentes de `asegurarEscucha`, si estaban. */
async function soltarEscucha(): Promise<void> {
  const pendiente = escuchando;
  escuchando = null;
  if (pendiente === null) return;
  try {
    (await pendiente)();
  } catch {
    // Si no se llegó a instalar, no hay nada que quitar.
  }
}

/**
 * Si esta ventana puede atender al MCP ahora: el canal abierto y la decisión
 * de esta máquina (`DEF-169`, `configLocalStore`) encendida para el vault
 * abierto. Defensa en profundidad: Rust ya no le entrega pedidos a un canal
 * cerrado, pero el oyente no confía solo en eso.
 */
function controlVigente(): boolean {
  if (!canalAbierto) return false;
  const local = useConfigLocalStore.getState();
  const sesion = useVaultSessionStore.getState();
  const propia = sesion.rutaActual ?? sesion.rutaAbriendo;
  return local.config.controlIa && local.ruta !== null && propia !== null && mismaRuta(local.ruta, propia);
}

async function contestar(pedido: Pedido): Promise<void> {
  if (!controlVigente()) return;
  const sesion = useVaultSessionStore.getState();
  const propia = sesion.rutaActual ?? sesion.rutaAbriendo;
  if (propia === null || !mismaRuta(pedido.vault, propia)) return;
  const actividad = useActividadIaStore.getState();
  actividad.pedidoRecibido();
  // Quién lo pidió (`FUN-L-31`): la sesión queda registrada con su actividad.
  const sesionId = useSesionesIaStore.getState().alPedido(pedido.sesion);
  let respuesta: Respuesta;
  let atendido: Atendido | null = null;
  try {
    atendido = await atender(pedido, sesionId);
    respuesta = { ok: true, resultado: atendido.resultado };
  } catch (e) {
    respuesta =
      e instanceof FalloMcp ||
      e instanceof FalloCalendario ||
      e instanceof FalloArchivos ||
      e instanceof FalloDiccionario ||
      e instanceof FalloIndice ||
      e instanceof FalloSesiones ||
      e instanceof FalloBandeja ||
      e instanceof FalloTablero
        ? { ok: false, error: { codigo: e.codigo, mensaje: e.message, datos: e.datos } }
        : { ok: false, error: { codigo: "INVALIDO", mensaje: `Falló en Mycelium: ${String(e)}`, datos: null } };
  }
  if (!atendido?.sinRegistro) registrar(pedido.op, respuesta, atendido, sesionId);
  await invoke("mcp_responder", { id: pedido.id, respuesta }).catch((e) =>
    console.warn("[mcp] no se pudo contestar el pedido", pedido.op, e),
  );
}

/** Deja la operación en el registro de actividad (spec § 2.3), si es de las que se registran. */
function registrar(op: string, respuesta: Respuesta, atendido: Atendido | null, sesionId: string | null): void {
  const resultado: Resultado = respuesta.ok ? "hecho" : respuesta.error.codigo === "RECHAZADO" ? "rechazado" : "fallo";
  if (!seRegistra(op, resultado)) return;
  // De qué sesión es, con la tarea que tenía (`FUN-L-31`): el panel agrupa por eso.
  const tarea = sesionId ? useSesionesIaStore.getState().sesiones[sesionId]?.tarea : null;
  const deSesion = sesionId ? { sesion: sesionId, ...(tarea ? { tarea } : {}) } : {};
  try {
    if (respuesta.ok) {
      const a = atendido?.actividad;
      useActividadIaStore.getState().registrar({
        op,
        resultado,
        efecto: a?.efecto ?? "Hecho.",
        ...(a?.objetivo ? { objetivo: a.objetivo } : {}),
        ...(a?.deshacer ? { deshacer: a.deshacer } : {}),
        ...deSesion,
      });
    } else {
      useActividadIaStore.getState().registrar({
        op,
        resultado,
        efecto: respuesta.error.mensaje,
        codigo: respuesta.error.codigo,
        ...deSesion,
      });
    }
  } catch (e) {
    // El registro nunca impide contestar.
    console.warn("[mcp] no se pudo registrar la actividad", op, e);
  }
}

/** El vault no está listo para operar: se está abriendo, o el workspace no está montado. */
function comprobarListo(): void {
  const sesion = useVaultSessionStore.getState();
  if (sesion.abriendo) {
    throw fallo("OCUPADA", "Mycelium está abriendo el vault.", {
      etapa: sesion.etapa ? ETIQUETA_ETAPA[sesion.etapa] : "abriendo",
      reintentar_en_ms: 1500,
    });
  }
  if (navegar === null || useVaultStore.getState().vaultId === null) {
    throw fallo("OCUPADA", "La ventana de Mycelium todavía está cargando el vault.", {
      etapa: "cargando el árbol del vault",
      reintentar_en_ms: 1000,
    });
  }
}

async function atender(pedido: Pedido, sesionId: string | null): Promise<Atendido> {
  comprobarListo();
  const args = pedido.args ?? {};
  switch (pedido.op) {
    case "estado":
      return { resultado: estado(sesionId) };
    case "sesion":
      return sesionesIa.sesion(args, sesionId);
    case "reservar":
      return sesionesIa.reservar(args, sesionId);
    case "abrir":
      return abrir(args);
    case "dividir":
      return dividir(args);
    case "recordatorios":
      return calendario.recordatorios(args);
    case "recordatorio_crear":
      return calendario.crear(args);
    case "recordatorio_editar":
      return calendario.editar(args);
    case "recordatorio_completar":
      return calendario.completar(args);
    case "recordatorio_borrar":
      return calendario.borrar(args);
    case "renombrar":
      return conPermiso(pedido.op, await archivos.renombrar(args), sesionId);
    case "mover":
      return conPermiso(pedido.op, await archivos.mover(args), sesionId);
    case "borrar":
      return conPermiso(pedido.op, await archivos.borrar(args), sesionId);
    case "papelera":
      return conPermiso(pedido.op, await archivos.papelera(args), sesionId);
    case "diccionario":
      return diccionario(args);
    case "bandeja":
      // Quitar es reversible (Deshacer): no pregunta, pero pasa por el mismo
      // circuito que las demás escrituras.
      return conPermiso(pedido.op, await bandeja(args), sesionId);
    case "tablero":
      // La sesión del panel la dice la conexión (sus datos de sesión), no los argumentos.
      return tablero(args, sesionId ? (useSesionesIaStore.getState().sesiones[sesionId]?.panel ?? null) : null);
    case "buscar":
      return indice.buscar(args);
    case "enlaces":
      return indice.enlaces(args);
    case "base":
      return indice.base(args);
    case "salud":
      return saludIa.salud(args);
    case "validar_nota":
      return saludIa.validarNota(args);
    case "diagnosticos":
      return saludIa.diagnosticos(args);
    case "confirmacion":
      return consultarConfirmacion(args, false);
    case "confirmacion_retirar":
      return consultarConfirmacion(args, true);
    default:
      throw fallo("INVALIDO", `Operación desconocida: ${pedido.op}.`);
  }
}

// ── Confirmaciones (Parte 3) ────────────────────────────────────────────────
//
// Una operación de alcance grande (renombrar o mover reescribiendo enlaces en
// más de 5 notas, borrar una carpeta) le pide permiso al usuario. Eso tarda lo
// que tarde una persona, y el canal tiene un plazo de 10 s por pedido (si no,
// `OCUPADA`). Así que la operación **no espera** dentro del pedido:
//
// 1. Contesta enseguida `{ esperando_confirmacion: { id, pregunta } }`, con la
//    pregunta ya en pantalla (en la cola de `confirmarStore`, detrás de las del
//    usuario).
// 2. El servidor pregunta por el resultado con `confirmacion({id})` cada medio
//    segundo; cada consulta contesta al instante —«sigue esperando» o el
//    resultado final, una sola vez—. Para el agente es una sola llamada.
// 3. Si el usuario no contesta en el plazo del servidor (2 min), éste pide
//    `confirmacion_retirar({id})`: la pregunta se saca de la pantalla y cuenta
//    como un «no» (`RECHAZADO`, «no contestó»). Ante la duda, no se hace.
//
// La operación confirmada se registra en la actividad **cuando el usuario
// contesta** (hecha, fallida o rechazada), no al preguntar.

type Confirmacion = {
  op: string;
  preguntaId: number;
  /** El servidor se cansó de esperar y la retiró: el «no» es por silencio. */
  retirada: boolean;
  respuesta: Respuesta | null;
  /** Se cumple cuando hay respuesta (también si se retiró). */
  fin: Promise<void>;
};

const confirmaciones = new Map<string, Confirmacion>();
let siguienteConfirmacion = 1;

/** Si la operación pide permiso, lo pide y contesta «esperando»; si no, pasa tal cual. */
function conPermiso(op: string, r: Atendible, sesionId: string | null): Atendido {
  if (!("confirmar" in r)) return r;
  const { mensaje, boton, pedido, ejecutar } = r.confirmar;
  const pregunta = confirmarIa(mensaje, boton);
  if (pregunta === null) {
    // Sin interfaz montada no se puede preguntar: ante la duda, no se hace.
    throw fallo("RECHAZADO", `No hay una ventana de Mycelium a la vista para preguntarle al usuario: no se hizo nada (${pedido}).`);
  }
  const id = `c${Date.now().toString(36)}-${siguienteConfirmacion++}`;
  let terminar: () => void = () => {};
  const c: Confirmacion = { op, preguntaId: pregunta.id, retirada: false, respuesta: null, fin: new Promise((r) => (terminar = r)) };
  confirmaciones.set(id, c);
  void pregunta.respuesta.then(async (acepto) => {
    let atendido: Atendido | null = null;
    let respuesta: Respuesta;
    if (!acepto) {
      respuesta = { ok: false, error: { codigo: "RECHAZADO", mensaje: mensajeRechazo(pedido, c.retirada), datos: null } };
    } else {
      try {
        atendido = await ejecutar();
        respuesta = { ok: true, resultado: atendido.resultado };
      } catch (e) {
        respuesta = {
          ok: false,
          error:
            e instanceof FalloArchivos || e instanceof FalloMcp
              ? { codigo: e.codigo, mensaje: e.message, datos: e.datos }
              : { codigo: "INVALIDO", mensaje: `Falló en Mycelium: ${String(e)}`, datos: null },
        };
      }
    }
    c.respuesta = respuesta;
    registrar(op, respuesta, atendido, sesionId);
    terminar();
  });
  return {
    resultado: { esperando_confirmacion: { id, pregunta: mensaje } },
    sinRegistro: true,
  };
}

/**
 * `confirmacion({id})`: cómo va una pregunta. Esperando → lo mismo de antes;
 * contestada → el resultado de la operación (o su error), una sola vez. Con
 * `retirar`, primero la saca de la pantalla y espera a que se resuelva.
 */
async function consultarConfirmacion(args: Record<string, unknown>, retirar: boolean): Promise<Atendido> {
  const id = typeof args.id === "string" ? args.id : "";
  const c = confirmaciones.get(id);
  if (!c) throw fallo("NO_ENCONTRADO", `No hay ninguna confirmación pendiente «${id}» (ya se contestó o la ventana se recargó).`);
  if (retirar && c.respuesta === null) {
    c.retirada = true;
    retirarConfirmacion(c.preguntaId);
    await c.fin;
  }
  if (c.respuesta === null) {
    return { resultado: { esperando_confirmacion: { id } }, sinRegistro: true };
  }
  confirmaciones.delete(id);
  if (!c.respuesta.ok) throw fallo(c.respuesta.error.codigo, c.respuesta.error.mensaje, c.respuesta.error.datos);
  return { resultado: c.respuesta.resultado, sinRegistro: true };
}

// ── estado ──────────────────────────────────────────────────────────────────

type PestanaIa = { titulo: string; ruta: string | null; tipo: string; activa: boolean; sin_guardar: boolean };
/** `posicion`: dónde está en la pantalla, en palabras (`FUN-S-44`, `lib/posicionPaneles.ts`). */
type PanelIa = { panel: number; posicion: string; activo: boolean; pestanas: PestanaIa[] };

/** Estados del editor que significan «hay algo que no está en disco». */
const SIN_GUARDAR = new Set(["local", "syncing", "error"]);

/** Las pestañas por panel, en el orden en que se ven (izquierda→derecha, arriba→abajo). */
function paneles(): PanelIa[] {
  const { root, activePaneId } = useTabsStore.getState();
  const { notas } = useVaultStore.getState();
  const sesiones = useTerminalStore.getState().sesiones;
  const sync = useSyncStore.getState().byNota;
  const ubicados = ubicarPaneles(root);
  return allLeaves(root).map((hoja, i) => ({
    panel: i + 1,
    posicion: ubicados[i]?.posicion ?? "",
    activo: hoja.id === activePaneId,
    // La Bandeja personal (`FUN-L-33`) no existe para la IA del vault: no es
    // parte de él (decisión del usuario, 2026-11-05). Su pestaña no se informa.
    pestanas: hoja.tabs.filter((t) => tipoDePestana(t.notaId) !== "bandeja").map((t) => {
      const clase = tipoDePestana(t.notaId);
      const nota = clase === "nota" ? notas.find((n) => n.id === t.notaId) : undefined;
      return {
        titulo: tituloDePestana(t.notaId, notas, sesiones, tituloClaudeMcp),
        ruta: clase === "nota" ? t.notaId : clase === "archivo" ? rutaDeTabArchivo(t.notaId) : null,
        tipo: clase === "nota" ? tipoParaIa(nota?.tipo ?? "markdown") : clase === "enlaces" ? "referencias" : clase,
        activa: t.id === hoja.activeTabId,
        sin_guardar: clase === "nota" && SIN_GUARDAR.has(sync[t.notaId] ?? ""),
      };
    }),
  }));
}

function estado(sesionId: string | null) {
  const ruta = useVaultSessionStore.getState().rutaActual ?? "";
  return {
    vault: { ruta, nombre: nombreDeVault(ruta) },
    etapa: "lista",
    paneles: paneles(),
    // Las otras sesiones, sus reservas y lo cambiado recién (`FUN-L-31`).
    coordinacion: sesionesIa.coordinacionPara(sesionId),
    // Si las instrucciones de IA del vault son de otra versión que las de la
    // app (`FUN-S-45`); `null` sin instrucciones. Lo redacta el servidor.
    instrucciones: instruccionesParaIa(useInstruccionesIaStore.getState().estado),
  };
}

// ── abrir ───────────────────────────────────────────────────────────────────

type Destino = { id: string; titulo: string; ruta: string | null; tipo: string; markdown: boolean };

/** El objetivo → la pestaña que hay que abrir, o el error que lo explica. */
function destinoDe(objetivo: string): { destino: Destino; ancla: string | null } {
  const { notas, carpetas, otros } = useVaultStore.getState();
  const r = resolverObjetivo(objetivo, notas, carpetas, otros);
  switch (r.tipo) {
    case "grafo":
      return { destino: { id: GRAPH_TAB_ID, titulo: "Grafo de conexiones", ruta: null, tipo: "grafo", markdown: false }, ancla: null };
    case "calendario":
      return { destino: { id: CALENDAR_TAB_ID, titulo: "Calendario", ruta: null, tipo: "calendario", markdown: false }, ancla: null };
    case "nota":
      return {
        destino: { id: r.nota.id, titulo: r.nota.titulo, ruta: r.nota.id, tipo: tipoParaIa(r.nota.tipo), markdown: r.nota.tipo === "markdown" },
        ancla: r.ancla,
      };
    case "archivo":
      return {
        destino: { id: tabIdDeArchivo(r.ruta), titulo: r.ruta.slice(r.ruta.lastIndexOf("/") + 1), ruta: r.ruta, tipo: "archivo", markdown: false },
        ancla: null,
      };
    case "ambiguo":
      throw fallo("AMBIGUO", `Hay ${r.rutas.length} notas que responden a «${objetivo}».`, { rutas: r.rutas });
    case "no-encontrado":
      throw fallo("NO_ENCONTRADO", `No hay ninguna nota ni archivo «${objetivo}» en el vault.`, { candidatas: r.candidatas });
  }
}

/** El `ir_a` que mandó el servidor (ya validado allá), o `null`. */
function irADe(args: Record<string, unknown>, ancla: string | null): IrA | null {
  const v = args.ir_a as Record<string, unknown> | null | undefined;
  if (v && typeof v === "object") {
    if (typeof v.encabezado === "string") return { encabezado: v.encabezado };
    if (typeof v.linea === "number") return { linea: v.linea };
    if (typeof v.texto === "string") return { texto: v.texto };
  }
  return ancla ? { encabezado: ancla } : null;
}

/**
 * El panel y la pestaña donde está abierto `id`; prefiere el panel activo. Con
 * `soloEn`, busca únicamente en ese panel (`FUN-M-59`).
 */
function dondeEsta(id: string, soloEn?: string): { panel: number; hojaId: string; tabId: string; visible: boolean } | null {
  const { root, activePaneId } = useTabsStore.getState();
  const hojas = allLeaves(root);
  const orden = [...hojas]
    .filter((h) => soloEn === undefined || h.id === soloEn)
    .sort((a, b) => Number(b.id === activePaneId) - Number(a.id === activePaneId));
  for (const h of orden) {
    const t = h.tabs.find((x) => x.notaId === id);
    if (t) return { panel: hojas.indexOf(h) + 1, hojaId: h.id, tabId: t.id, visible: h.activeTabId === t.id };
  }
  return null;
}

/** Muestra la nota en el explorador: abre el panel y despliega sus carpetas. */
function revelar(notaId: string): boolean {
  const { notas, carpetas } = useVaultStore.getState();
  const nota = notas.find((n) => n.id === notaId);
  if (!nota) return false;
  const expandir: Record<string, boolean> = {};
  const vistas = new Set<string>();
  for (let id = nota.carpetaId; id && !vistas.has(id); ) {
    vistas.add(id);
    expandir[id] = true;
    id = carpetas.find((c) => c.id === id)?.padreId ?? null;
  }
  useVaultStore.setState((s) => ({ expanded: { ...s.expanded, ...expandir } }));
  const layout = usePanelLayoutStore.getState();
  if (layout.activeSection !== "explorer") layout.toggleSection("explorer");
  return true;
}

/**
 * El panel que pidió el agente (`FUN-M-59`): la hoja con ese número —el mismo
 * orden que informa `paneles()`— o en esa posición («derecha», «arriba a la
 * izquierda», `FUN-S-44`); `null` si no pidió ninguno. Una posición que
 * responde a varios paneles es `AMBIGUO` con esos candidatos; un número o una
 * posición sin panel, `PANEL_INEXISTENTE` con la lista. Nunca crea uno.
 */
function hojaPedida(args: Record<string, unknown>): LeafPane | null {
  const n = args.panel;
  if (n === undefined || n === null) return null;
  const root = useTabsStore.getState().root;
  const hojas = allLeaves(root);
  if (typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= hojas.length) return hojas[n - 1];
  const ubicados = ubicarPaneles(root);
  const hay =
    hojas.length === 1
      ? "hay un solo panel, el 1"
      : `hay ${hojas.length} paneles: ${ubicados.map((u, i) => `el ${i + 1} (${u.posicion})`).join(", ")}`;
  const otro = "Para tener otro, divide la pantalla con mycelium_dividir.";
  if (typeof n === "string") {
    const indices = panelesEnPosicion(n, ubicados);
    if (indices && indices.length === 1) return hojas[indices[0]];
    if (indices && indices.length > 1) {
      const lista = paneles();
      throw fallo(
        "AMBIGUO",
        `Hay ${indices.length} paneles que responden a «${n}»: ` +
          `${indices.map((i) => `el ${i + 1} (${ubicados[i].posicion})`).join(", ")}. ` +
          "Repite con su número o con una posición más precisa.",
        { paneles: indices.map((i) => lista[i]) },
      );
    }
    throw fallo(
      "PANEL_INEXISTENTE",
      indices === null
        ? `«${n}» no es un número ni una posición de panel (como «derecha» o «arriba a la izquierda»): ${hay}.`
        : `No hay ningún panel «${n}»: ${hay}. ${otro}`,
      { paneles: paneles() },
    );
  }
  throw fallo("PANEL_INEXISTENTE", `No existe el panel ${String(n)}: ${hay}. ${otro}`, { paneles: paneles() });
}

/** El número (desde 1) del panel `hojaId`, en el orden de `paneles()`. */
function numeroDePanel(hojaId: string): number {
  return allLeaves(useTabsStore.getState().root).findIndex((h) => h.id === hojaId) + 1;
}

/**
 * Resuelve el salto contra el archivo ANTES de abrir: un encabezado que no
 * existe es un error, y no conviene haber abierto la pestaña para nada.
 */
async function saltoDe(destino: Destino, irA: IrA | null): Promise<{ linea: number | null; descripcion: string | null }> {
  if (!irA) return { linea: null, descripcion: null };
  if (!destino.markdown) {
    throw fallo("INVALIDO", `«ir_a» solo aplica a notas markdown; «${destino.titulo}» es ${destino.tipo}.`);
  }
  const ruta = useVaultSessionStore.getState().rutaActual!;
  const contenido = await invoke<string | null>("leer_archivo_texto", { vaultRuta: ruta, rutaRel: destino.id });
  const s = resolverSalto(contenido ?? "", irA);
  if (!s.ok) throw fallo(s.codigo, s.mensaje, s.datos);
  return { linea: s.linea, descripcion: s.descripcion };
}

/** El objetivo de la entrada del registro de actividad («Ir»). */
function objetivoDeActividad(destino: Destino): Objetivo {
  return destino.id === GRAPH_TAB_ID
    ? { tipo: "grafo" }
    : destino.id === CALENDAR_TAB_ID
      ? { tipo: "calendario" }
      : { tipo: "nota", ruta: destino.id };
}

async function abrir(args: Record<string, unknown>): Promise<Atendido> {
  const objetivo = typeof args.objetivo === "string" ? args.objetivo : "";
  const conFoco = args.foco === true;
  const hoja = hojaPedida(args);
  const { destino, ancla } = destinoDe(objetivo);
  const irA = irADe(args, ancla);
  const avisos: string[] = [];
  const { linea, descripcion: descripcionSalto } = await saltoDe(destino, irA);

  // Con `panel` (`FUN-M-59`) solo cuenta lo abierto EN ese panel. Si el
  // objetivo está abierto en otro, se hace lo que hace la app cuando el usuario
  // abre en un panel algo abierto en otro (clic en el explorador, arrastrarlo a
  // la barra de pestañas de ese panel): una pestaña más en el panel pedido, y
  // la del otro panel queda como estaba.
  const previa = dondeEsta(destino.id, hoja?.id);
  const enOtro = hoja && !previa ? dondeEsta(destino.id) : null;
  const tabs = useTabsStore.getState();
  const panelDelUsuario = tabs.activePaneId;
  // `DEF-188`: abrir en OTRO panel que el del foco no tapa nada de lo que el
  // usuario está mirando, así que la pestaña queda visible en ese panel (si no,
  // desde afuera parecía que no había abierto nada); el foco sigue en el suyo.
  // Un panel de vista previa vinculada no recibe pestañas: va por el camino de
  // siempre, que la abre en uno editable.
  const aLaVistaEnOtro = !conFoco && hoja !== null && hoja.id !== panelDelUsuario && hoja.linkedTo === null;
  const yaVisible = previa?.visible ?? false;
  if (conFoco) {
    if (previa) tabs.activateTab(previa.hojaId, previa.tabId);
    else if (hoja) tabs.openNotaInPane(destino.id, hoja.id);
    else tabs.openNote(destino.id);
    navegar?.(destino.id);
  } else if (aLaVistaEnOtro) {
    // Las dos acciones mueven el foco al panel pedido: se le devuelve al que lo
    // tenía, y la URL (que sigue al panel con el foco) no se toca.
    if (previa) tabs.activateTab(previa.hojaId, previa.tabId);
    else tabs.openNotaInPane(destino.id, hoja.id);
    useTabsStore.getState().setActivePane(panelDelUsuario);
  } else if (!previa) {
    // Sin robar el foco (spec § 3.5): pestaña permanente en segundo plano. Si
    // el panel estaba vacío, `openNoteBackground` la abre visible, porque no
    // hay nada que tapar; se refleja en la URL igual que un clic.
    tabs.openNoteBackground(destino.id, hoja?.id);
  }
  // Un panel de vista previa vinculada no recibe pestañas: la app la abre en
  // uno editable (`abrirAparte`), y eso se dice.
  const ahora = (hoja ? dondeEsta(destino.id, hoja.id) : null) ?? dondeEsta(destino.id);
  if (!ahora) throw fallo("INVALIDO", `No se pudo abrir «${destino.titulo}».`);
  if (hoja && ahora.hojaId !== hoja.id) {
    avisos.push(
      `El panel ${numeroDePanel(hoja.id)} es una vista previa vinculada a otro: Mycelium no abre pestañas ahí, ` +
        `así que quedó en el panel ${ahora.panel}.`,
    );
  } else if (enOtro && enOtro.hojaId !== ahora.hojaId) {
    avisos.push(
      `También estaba abierta en el panel ${enOtro.panel}: ahora está en los dos, como cuando el usuario la abre en otro panel.`,
    );
  }
  const activoAhora = useTabsStore.getState().activePaneId;
  const enFoco = conFoco || (!previa && ahora.visible && activoAhora === ahora.hojaId);
  if (!conFoco && enFoco) navegar?.(destino.id);
  // Visible en un panel que no es el del foco (`DEF-188`).
  const visibleAparte = !enFoco && ahora.visible && ahora.hojaId !== activoAhora;
  const panelFoco = numeroDePanel(activoAhora);

  let salto: string | null = null;
  if (linea !== null) {
    if (conFoco || !ahora.visible || (visibleAparte && !yaVisible)) {
      // El editor monta la pestaña al mostrarla y consume el salto; si ya
      // estaba montado, lo atiende el evento. En otro panel, sin `foco`, el
      // salto no enfoca el editor: el cursor del usuario no se mueve.
      setPendingMatch(destino.id, conFoco ? { linea } : { linea, sinFoco: true });
      if (conFoco) {
        window.dispatchEvent(new CustomEvent("micelio:goto-match", { detail: { notaId: destino.id, linea } }));
        salto = `Saltó a ${descripcionSalto}.`;
      } else if (visibleAparte) {
        salto = `En el panel ${ahora.panel} se ve ${descripcionSalto}.`;
      } else {
        salto = `Cuando el usuario la mire, el cursor va a estar en ${descripcionSalto}.`;
      }
    } else {
      avisos.push(
        `La nota ya está a la vista del usuario: no se movió su cursor a ${descripcionSalto}. ` +
          "Para llevarlo ahí, repite con foco: true.",
      );
    }
  }

  const revelado = args.revelar === true && destino.ruta !== null && revelar(destino.id);
  if (args.revelar === true && !revelado) avisos.push("Esto no tiene lugar en el explorador: no se reveló.");

  const efecto =
    `${previa ? "Mostró" : "Abrió"} «${destino.titulo}» en el panel ${ahora.panel}` +
    (enFoco ? ", con el foco" : visibleAparte ? `, a la vista; el foco quedó en el panel ${panelFoco}` : ", en segundo plano") +
    (descripcionSalto && salto ? `, en ${descripcionSalto}` : "") +
    ".";
  return {
    resultado: {
      abierto: { titulo: destino.titulo, ruta: destino.ruta, tipo: destino.tipo },
      panel: ahora.panel,
      foco: enFoco,
      // Si se ve en su panel aunque no tenga el foco (`DEF-188`), y cuál lo tiene.
      visible: ahora.visible,
      panel_foco: panelFoco,
      ya_estaba: previa !== null,
      salto,
      revelado,
      avisos,
      paneles: paneles(),
    },
    actividad: { efecto, objetivo: objetivoDeActividad(destino) },
  };
}

// ── dividir (`FUN-M-59`) ────────────────────────────────────────────────────

/**
 * Divide un panel con **las mismas acciones** que la división del usuario:
 * sin objetivo, la del menú «⋯» de la barra de pestañas y la paleta
 * (`splitActivePane`, con el mismo criterio de duplicar, `seDuplicaAlDividir`);
 * con objetivo, la de soltar una nota del explorador en el borde de un panel
 * (`splitPaneWithNota`). La app no limita la cantidad de paneles.
 *
 * Las dos acciones dejan el foco en el panel nuevo; sin `foco: true` se le
 * devuelve al que lo tenía. No toca archivos: no va al registro de actividad.
 */
async function dividir(args: Record<string, unknown>): Promise<Atendido> {
  const direccion = args.direccion;
  if (direccion !== "derecha" && direccion !== "abajo") {
    throw fallo("INVALIDO", "`direccion` es «derecha» o «abajo».");
  }
  const lado: SplitEdge = direccion === "derecha" ? "right" : "bottom";
  const conFoco = args.foco === true;
  const antes = useTabsStore.getState();
  const hoja = hojaPedida(args) ?? findLeaf(antes.root, antes.activePaneId) ?? allLeaves(antes.root)[0];
  const numero = numeroDePanel(hoja.id);
  const objetivo = typeof args.objetivo === "string" ? args.objetivo.trim() : "";
  const avisos: string[] = [];
  let salto: string | null = null;
  let abierto: Destino | null = null;

  if (objetivo) {
    const { destino, ancla } = destinoDe(objetivo);
    const s = await saltoDe(destino, irADe(args, ancla));
    // El editor del panel nuevo se monta al dividir y consume el salto.
    if (s.linea !== null) {
      // Sin `foco`, el salto no enfoca el editor del panel nuevo (`DEF-188`):
      // el cursor del usuario se queda donde estaba.
      setPendingMatch(destino.id, conFoco ? { linea: s.linea } : { linea: s.linea, sinFoco: true });
      salto = `El cursor va a estar en ${s.descripcion}.`;
    }
    const enOtro = dondeEsta(destino.id);
    if (enOtro) avisos.push(`También estaba abierta en el panel ${enOtro.panel}: ahora está en los dos.`);
    antes.splitPaneWithNota(destino.id, hoja.id, lado);
    abierto = destino;
  } else {
    if (args.ir_a !== undefined && args.ir_a !== null) {
      throw fallo("INVALIDO", "`ir_a` va con un `objetivo`: sin él, el panel nuevo muestra la pestaña del panel dividido.");
    }
    const tab = hoja.tabs.find((t) => t.id === hoja.activeTabId);
    if (!tab) {
      throw fallo(
        "INVALIDO",
        `El panel ${numero} no tiene ninguna pestaña a la vista: no hay qué dividir (al usuario tampoco le deja). ` +
          "Pasa un `objetivo` para abrirlo en el panel nuevo.",
      );
    }
    const tipo = useVaultStore.getState().notas.find((n) => n.id === tab.notaId)?.tipo;
    const duplicar = seDuplicaAlDividir(tab.notaId, tipo);
    if (!duplicar && hoja.tabs.length > 1) {
      avisos.push(
        `La pestaña «${tituloDePestana(tab.notaId, useVaultStore.getState().notas, useTerminalStore.getState().sesiones, tituloClaudeMcp)}» ` +
          `pasó del panel ${numero} al nuevo: los lienzos, dibujos, diagramas, visores, consolas y vistas globales ` +
          "no se duplican al dividir (igual que cuando divide el usuario).",
      );
    }
    antes.splitActivePane(hoja.id, lado, duplicar);
  }

  const despues = useTabsStore.getState();
  const nuevaId = despues.activePaneId;
  if (nuevaId === antes.activePaneId && antes.root === despues.root) {
    throw fallo("INVALIDO", `No se pudo dividir el panel ${numero}.`);
  }
  // Las dos acciones le dan el foco al panel nuevo: sin `foco`, vuelve al que
  // lo tenía (si sigue existiendo).
  if (!conFoco && findLeaf(despues.root, antes.activePaneId)) despues.setActivePane(antes.activePaneId);
  // La URL sigue a la pestaña activa del panel con el foco, como tras la
  // división del usuario (`sincronizarUrl`).
  const activa = useTabsStore.getState().activeNotaId();
  if (activa) navegar?.(activa);

  const panel = numeroDePanel(nuevaId);
  const lista = paneles();
  const visible = lista[panel - 1]?.pestanas.find((p) => p.activa) ?? null;
  return {
    resultado: {
      panel,
      dividido: numeroDePanel(hoja.id) || numero,
      direccion,
      abierto: abierto
        ? { titulo: abierto.titulo, ruta: abierto.ruta, tipo: abierto.tipo }
        : visible && { titulo: visible.titulo, ruta: visible.ruta, tipo: visible.tipo },
      foco: conFoco,
      // Dónde quedó el foco del usuario (`DEF-188`): lo abierto se ve igual en el nuevo.
      panel_foco: numeroDePanel(useTabsStore.getState().activePaneId),
      salto,
      avisos,
      paneles: lista,
    },
    sinRegistro: true,
  };
}

// ── El interruptor y el `.mcp.json` ─────────────────────────────────────────

/** Dónde está el servidor MCP (junto al ejecutable) y si de verdad está. */
export async function binarioMcp(): Promise<{ ruta: string; existe: boolean }> {
  return invoke<{ ruta: string; existe: boolean }>("mcp_ruta_binario");
}

async function leerMcpJson(vault: string): Promise<string | null> {
  return invoke<string | null>("leer_archivo_texto", { vaultRuta: vault, rutaRel: ARCHIVO_MCP_JSON });
}

/**
 * Registra el servidor en el `.mcp.json` del vault, fusionando con lo que el
 * usuario tenga. No escribe si ya estaba igual. Devuelve si **creó** el
 * archivo, o `null` si no escribió nada (no había binario o ya estaba).
 */
export async function asegurarMcpJson(vault: string): Promise<{ escrito: boolean; creado: boolean; binario: boolean }> {
  const bin = await binarioMcp();
  if (!bin.existe) return { escrito: false, creado: false, binario: false };
  const { texto, cambia, creado } = fusionarMcpJson(await leerMcpJson(vault), bin.ruta, vault);
  if (!cambia) return { escrito: false, creado: false, binario: true };
  await invoke("escribir_nota", { vaultRuta: vault, rutaRel: ARCHIVO_MCP_JSON, contenido: texto });
  return { escrito: true, creado, binario: true };
}

/**
 * Quita el servidor del `.mcp.json`. Si quedó vacío y lo había creado
 * Mycelium (`borrarSiVacio`), borra el archivo; si era del usuario, lo deja.
 */
export async function quitarMcpJson(vault: string, borrarSiVacio: boolean): Promise<void> {
  const actual = await leerMcpJson(vault);
  if (actual === null) return;
  const { texto, cambia } = quitarDeMcpJson(actual);
  if (texto === null) {
    if (borrarSiVacio) await invoke("mcp_config_borrar", { vaultRuta: vault });
    else if (cambia) await invoke("escribir_nota", { vaultRuta: vault, rutaRel: ARCHIVO_MCP_JSON, contenido: "{}\n" });
    return;
  }
  if (cambia) await invoke("escribir_nota", { vaultRuta: vault, rutaRel: ARCHIVO_MCP_JSON, contenido: texto });
}

// ── El hook de `mv`/`rm` (Parte 3) ──────────────────────────────────────────

const leerRel = (vault: string, rutaRel: string) => invoke<string | null>("leer_archivo_texto", { vaultRuta: vault, rutaRel });
const escribirRel = (vault: string, rutaRel: string, contenido: string) =>
  invoke("escribir_nota", { vaultRuta: vault, rutaRel, contenido });

/**
 * Instala el hook `PreToolUse` que frena `mv`/`rm` sobre notas: el script en
 * `.claude/hooks/` y su entrada en `.claude/settings.json`, **fusionada** con
 * lo que el usuario tenga. Como el `.mcp.json`, solo con el control encendido.
 * Si en la ruta del script hay un archivo del usuario, no se pisa y no se
 * registra (`instalado: false` con el motivo). Lanza si `settings.json` no es
 * JSON (no se toca).
 */
export async function asegurarHook(vault: string): Promise<{ instalado: boolean; creado: boolean; motivo?: string }> {
  const actual = await leerRel(vault, RUTA_HOOK);
  if (!scriptLibre(actual)) {
    return { instalado: false, creado: false, motivo: `${RUTA_HOOK} es un archivo tuyo: no se pisa, y el hook de mv/rm no se instaló.` };
  }
  const script = HOOK_MV_RM.split(MARCADOR_VERSION_IA).join(FRAMEWORK_IA_VERSION);
  if (actual !== script) await escribirRel(vault, RUTA_HOOK, script);
  const { texto, cambia, creado } = fusionarSettings(await leerRel(vault, ARCHIVO_SETTINGS));
  if (cambia) await escribirRel(vault, ARCHIVO_SETTINGS, texto);
  return { instalado: true, creado };
}

/**
 * Quita el hook: nuestra entrada de `settings.json` (el archivo entero si quedó
 * vacío y lo había creado Mycelium) y el script, si es nuestro.
 */
export async function quitarHook(vault: string, borrarSiVacio: boolean): Promise<void> {
  const ajustes = await leerRel(vault, ARCHIVO_SETTINGS);
  if (ajustes !== null) {
    const { texto, cambia } = quitarDeSettings(ajustes);
    if (texto === null) {
      if (borrarSiVacio) await invoke("mcp_config_borrar", { vaultRuta: vault, archivo: ARCHIVO_SETTINGS });
      else if (cambia) await escribirRel(vault, ARCHIVO_SETTINGS, "{}\n");
    } else if (cambia) {
      await escribirRel(vault, ARCHIVO_SETTINGS, texto);
    }
  }
  const script = await leerRel(vault, RUTA_HOOK);
  if (script !== null && scriptLibre(script)) await invoke("mcp_config_borrar", { vaultRuta: vault, archivo: RUTA_HOOK });
}

/**
 * Lo que el control instala en el vault además del canal: el `.mcp.json` y
 * el hook. Lo llaman encender, abrir el vault y regenerar el framework.
 * Devuelve el aviso del hook si no se pudo instalar (no impide lo demás).
 */
export async function asegurarIntegracion(vault: string): Promise<{ mcp: Awaited<ReturnType<typeof asegurarMcpJson>>; avisoHook: string | null }> {
  const mcp = await asegurarMcpJson(vault);
  let avisoHook: string | null = null;
  try {
    const h = await asegurarHook(vault);
    if (h.creado) usePrefsVaultStore.getState().set("settingsCreado", true);
    if (!h.instalado) avisoHook = h.motivo ?? null;
  } catch (e) {
    avisoHook = String((e as Error)?.message ?? e);
  }
  return { mcp, avisoHook };
}

/** Abre el canal de esta ventana para `vault`. */
async function abrirCanal(vault: string): Promise<void> {
  const actividad = useActividadIaStore.getState();
  try {
    await asegurarEscucha();
    await invoke<string>("mcp_control_encender", { ruta: vault });
    canalAbierto = true;
    actividad.fijarErrorCanal(null);
    // Reencender corta las sesiones del canal anterior; las que sigan vivas se
    // vuelven a anunciar en segundos (`mcp-sesiones`). Se parte de lo que haya.
    const sesiones = useSesionesIaStore.getState();
    sesiones.vaciar();
    sesiones.fijarConectadas(await invoke<unknown[]>("mcp_sesiones").catch(() => []));
  } catch (e) {
    canalAbierto = false;
    await soltarEscucha();
    actividad.fijarErrorCanal(String((e as Error)?.message ?? e));
    throw e;
  }
}

/** Cierra el canal de esta ventana y deja de escuchar sus pedidos. */
async function cerrarCanal(): Promise<void> {
  // Primero el oyente: si apagar falla en Rust, la ventana igual deja de atender.
  canalAbierto = false;
  await soltarEscucha();
  await invoke("mcp_control_apagar");
  useActividadIaStore.getState().fijarErrorCanal(null);
  useSesionesIaStore.getState().vaciar();
}

/**
 * Al abrir un vault (`vaultSessionStore.abrir`, con las preferencias ya
 * cargadas): si el control está encendido, escucha y refresca el `.mcp.json`
 * (la ruta del binario cambia si se reinstaló en otro lado, o entre la app
 * instalada y la de desarrollo); si no, se asegura de que no quede un canal de
 * otro vault. Nunca lanza: el vault se abre igual.
 */
export async function sincronizarControlAlAbrir(vault: string): Promise<void> {
  try {
    if (usePrefsVaultStore.getState().prefs.controlIa) {
      await abrirCanal(vault);
      const { avisoHook } = await asegurarIntegracion(vault);
      if (avisoHook) console.warn("[mcp] hook de mv/rm:", avisoHook);
    } else {
      await cerrarCanal();
    }
  } catch (e) {
    console.warn("[mcp] no se pudo preparar el control de la IA:", e);
  }
}

/**
 * Lo que hace el interruptor de Configuración → Vault. Devuelve el texto
 * para el aviso. Lanza si no se pudo (y deja la preferencia como estaba).
 */
export async function cambiarControl(vault: string, encender: boolean): Promise<string> {
  const prefs = usePrefsVaultStore.getState();
  const local = useConfigLocalStore.getState();
  if (encender) {
    // Primero la decisión de la máquina (`DEF-169`): Rust no abre el canal sin
    // ella. Si el canal no se abre, se vuelve a apagar.
    await local.fijar({ clave: "controlIa", valor: true });
    try {
      await abrirCanal(vault);
    } catch (e) {
      await local.fijar({ clave: "controlIa", valor: false }).catch(() => {});
      throw e;
    }
    prefs.set("controlIa", true);
    usePrefsVaultStore.setState({ controlIaDelVault: false });
    const { mcp: r, avisoHook } = await asegurarIntegracion(vault);
    if (r.creado) prefs.set("mcpJsonCreado", true);
    const hook = avisoHook ? ` (Ojo: ${avisoHook})` : "";
    if (!r.binario) {
      return (
        "Control encendido, pero no se encontró el servidor MCP junto a Mycelium, así que el " +
        `.mcp.json no se escribió (en desarrollo: npm run preparar-mcp -- --dev).${hook}`
      );
    }
    return (
      "Control encendido. Claude Code lo toma al abrir una sesión nueva en este vault " +
      `(la primera vez te pide aprobar el servidor «mycelium» del .mcp.json).${hook}`
    );
  }
  await local.fijar({ clave: "controlIa", valor: false });
  await cerrarCanal();
  prefs.set("controlIa", false);
  await quitarMcpJson(vault, prefs.prefs.mcpJsonCreado);
  prefs.set("mcpJsonCreado", false);
  try {
    await quitarHook(vault, usePrefsVaultStore.getState().prefs.settingsCreado);
  } catch (e) {
    console.warn("[mcp] no se pudo quitar el hook de mv/rm:", e);
  }
  prefs.set("settingsCreado", false);
  return "Control apagado: ningún proceso puede pedirle a Mycelium que muestre nada.";
}
