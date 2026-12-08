/**
 * Las tareas en segundo plano de una sesión (`FUN-M-64`): los comandos que
 * Claude lanzó con `run_in_background` (o que la persona pasó al fondo con
 * Ctrl+B) y los monitores (`Monitor`). Los subagentes en segundo plano no: ya
 * están en el bloque «Subagentes» de la pestaña.
 *
 * El motor no tiene un evento de «tarea nueva» ni de «tarea terminada» para un
 * mod; se arman con tres cosas que sí da (ver `claude-code.d.ts`):
 *
 * - **Empieza**: el resultado de la herramienta trae su id (`backgroundTaskId`
 *   en Bash/PowerShell, `taskId` en Monitor). Desde: cuando empezó el paso.
 * - **Termina**: el aviso que el motor le manda a Claude
 *   (`<task-notification>` con `<task-id>` y `<status>`), o la herramienta que
 *   la detiene (`TaskStop`, `KillShell`).
 *   Ese aviso espera a que el turno siga: con la sesión detenida en una pregunta
 *   o en un comando largo no llega (`DEF-239`). Por eso, mientras hay tareas, se
 *   lee también la transcripción, donde el motor lo anota al encolarlo.
 * - **Se concilia** al final de cada turno: `classic.Stop` y
 *   `classic.SubagentStop` traen `background_tasks`, lo que sigue en vuelo.
 *   Lo que no está ahí terminó; lo que está y no se conocía (porque el aviso o
 *   el resultado no se pudieron leer) se agrega, con la hora en que se vio.
 *
 * Funciones puras: el estado (`Map` id → tarea) lo guarda el adaptador.
 */

/** Tope del comando o la descripción que viaja (el motor ya los corta en 1000). */
const TOPE_TEXTO = 300;

const recortar = (t) => (typeof t === "string" && t.length > TOPE_TEXTO ? `${t.slice(0, TOPE_TEXTO - 1)}…` : t);
const texto = (t) => (typeof t === "string" && t.trim() !== "" ? recortar(t.trim()) : undefined);

/**
 * La tarea en segundo plano que dejó una llamada, o `null` si no dejó ninguna.
 * `desde`: cuándo empezó el paso; `agente`: el subagente que la lanzó.
 */
export function tareaDeResultado(herramienta, args, r, desde, agente) {
  const res = r?.result && typeof r.result === "object" ? r.result : {};
  if ((herramienta === "Bash" || herramienta === "PowerShell") && res.backgroundTaskId) {
    return limpia({
      id: String(res.backgroundTaskId),
      clase: "comando",
      comando: texto(args?.command),
      descripcion: texto(args?.description),
      desde,
      agente,
    });
  }
  if (herramienta === "Monitor" && res.taskId) {
    return limpia({
      id: String(res.taskId),
      clase: "monitor",
      descripcion: texto(args?.description),
      comando: texto(args?.command) ?? texto(args?.ws?.url),
      desde,
      agente,
    });
  }
  return null;
}

/** El id de la tarea que detiene una llamada (`TaskStop`, `KillShell`), o `null`. */
export function tareaDetenida(herramienta, args, r) {
  if (herramienta !== "TaskStop" && herramienta !== "KillShell" && herramienta !== "KillBash") return null;
  if (r?.isError) return null;
  const res = r?.result && typeof r.result === "object" ? r.result : {};
  const id = args?.task_id ?? args?.shell_id ?? args?.bash_id ?? res.task_id;
  return id ? String(id) : null;
}

/** Los estados de un aviso que no son el fin (un monitor avisa cada línea). */
const SIGUE = /^(running|pending|in_progress|started)$/i;

/**
 * El fin que anuncia un `<task-notification>`: `{ id, estado }` si dice que
 * terminó (completed, failed, killed…), o `null` (no es un aviso, no trae id,
 * o es un evento de un monitor que sigue).
 */
export function finDeAviso(t) {
  if (typeof t !== "string" || !/^\s*<task-notification>/.test(t)) return null;
  const id = /<task-id>\s*([^<\s]+)\s*<\/task-id>/.exec(t)?.[1];
  const estado = /<status>\s*([^<\s]+)\s*<\/status>/.exec(t)?.[1];
  if (!id || !estado || SIGUE.test(estado)) return null;
  return { id, estado };
}

/**
 * Los fines anotados en un trozo de la transcripción (`DEF-239`): las líneas
 * `queue-operation` con las que el motor encola un `<task-notification>`, que
 * se escriben apenas termina la tarea aunque el turno esté detenido. Devuelve
 * los ids y el resto: la última línea, si todavía no está completa.
 */
export function finesEnTranscripcion(trozo) {
  const lineas = trozo.split("\n");
  const resto = lineas.pop();
  const ids = [];
  for (const l of lineas) {
    if (!l.includes('"queue-operation"') || !l.includes("<task-notification>")) continue;
    try {
      const e = JSON.parse(l);
      const fin = e.type === "queue-operation" && e.operation === "enqueue" ? finDeAviso(e.content) : null;
      if (fin) ids.push(fin.id);
    } catch {
      // Una línea cortada: no es un aviso entero.
    }
  }
  return { ids, resto };
}

/** Los tipos de `background_tasks` que son subagentes: esos no son tareas de esta lista. */
const ES_AGENTE = /agent/i;

const claseDeTipo = (tipo) => (tipo === "shell" ? "comando" : tipo === "monitor" ? "monitor" : "otra");

/**
 * Concilia lo conocido (`mapa`) con `background_tasks` de `classic.Stop`:
 * quita lo que ya no está y agrega lo que está y no se conocía. Devuelve si
 * cambió algo. Sin lista (un motor que no la manda), no toca nada.
 *
 * Si el motor nombra una tarea con otro id que el del resultado, se reconoce
 * por su clase y su comando: conserva el «desde» y no se ve como otra.
 */
export function conciliar(mapa, lista, ahora) {
  if (!Array.isArray(lista)) return false;
  const enVuelo = lista.filter((t) => t && t.id && !ES_AGENTE.test(String(t.type ?? "")));
  const ids = new Set(enVuelo.map((t) => String(t.id)));
  const salen = [...mapa.values()].filter((t) => !ids.has(t.id));
  let cambio = false;
  for (const t of salen) {
    mapa.delete(t.id);
    cambio = true;
  }
  for (const t of enVuelo) {
    const id = String(t.id);
    if (mapa.has(id)) continue;
    const clase = claseDeTipo(t.type);
    const comando = texto(t.command);
    const descripcion = texto(t.description) ?? texto(t.name);
    const igual = salen.find((s) => s.clase === clase && ((comando && s.comando === comando) || (!comando && descripcion && s.descripcion === descripcion)));
    mapa.set(id, limpia({ id, clase, comando, descripcion, desde: igual?.desde ?? ahora, agente: igual?.agente }));
    cambio = true;
  }
  return cambio;
}

/** La lista que viaja en `tareas_fondo`, por orden de inicio. */
export function listaDeTareas(mapa) {
  return [...mapa.values()].sort((a, b) => a.desde - b.desde);
}

function limpia(t) {
  const o = {};
  for (const [k, v] of Object.entries(t)) if (v !== undefined) o[k] = v;
  return o;
}
