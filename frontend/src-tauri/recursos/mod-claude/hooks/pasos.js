/**
 * Cómo se describe cada herramienta de Claude Code en el protocolo de Mycelium
 * (`FUN-XL-06`): su clase (decide el nodo y el verbo del rastro), el objeto sobre
 * el que actúa, una entrada recortada y un resumen corto del resultado.
 *
 * Las herramientas se comparan por nombre (`String(e.tool)`): cada versión de
 * Claude Code registra las suyas, y las que no se conocen caen en `otro`.
 */

/** Tope de la salida que viaja en `paso_fin`. */
export const TOPE_SALIDA = 8 * 1024;
/** Tope de cada texto de la entrada que viaja en `paso_inicio`. */
const TOPE_TEXTO_ENTRADA = 2 * 1024;
/**
 * Tope de lo que viaja en un pedido de permiso (el resumen y cada texto de la
 * entrada): lo que se aprueba se muestra entero, con desplazamiento.
 */
const TOPE_TEXTO_PERMISO = 16 * 1024;

const CLASES = {
  Read: "leer",
  LS: "leer",
  NotebookRead: "leer",
  Glob: "buscar",
  Grep: "buscar",
  ToolSearch: "buscar",
  Edit: "editar",
  MultiEdit: "editar",
  NotebookEdit: "editar",
  Write: "escribir",
  Bash: "ejecutar",
  PowerShell: "ejecutar",
  BashOutput: "ejecutar",
  KillShell: "ejecutar",
  KillBash: "ejecutar",
  Monitor: "ejecutar",
  WebFetch: "web",
  WebSearch: "web",
  TodoWrite: "plan",
  TaskCreate: "plan",
  TaskUpdate: "plan",
  TaskList: "plan",
  TaskGet: "plan",
  Task: "agente",
  Agent: "agente",
};

/** Herramientas que lanzan un subagente. */
export const HERRAMIENTAS_AGENTE = new Set(["Task", "Agent"]);
/** Herramientas que editan un archivo y llevan diferencia. */
export const HERRAMIENTAS_EDICION = new Set(["Edit", "MultiEdit", "Write"]);
/**
 * Herramientas que solo responde la persona en la terminal (una pregunta, aprobar
 * un plan): los hooks no pueden contestarlas por ella (spec § 7).
 */
export const HERRAMIENTAS_DE_LA_PERSONA = new Set(["AskUserQuestion", "ExitPlanMode"]);

export function clasePaso(herramienta) {
  if (herramienta.startsWith("mcp__")) return "mcp";
  return CLASES[herramienta] ?? "otro";
}

/** Una ruta absoluta del vault, como relativa con `/`; si no es del vault, tal cual. */
export function crearRelativizador(vault) {
  const base = vault ? vault.replace(/\\/g, "/").replace(/\/+$/, "") : "";
  const baseMin = base.toLowerCase();
  return (ruta) => {
    if (typeof ruta !== "string" || ruta === "") return ruta;
    if (!base) return ruta;
    const n = ruta.replace(/\\/g, "/");
    if (n.toLowerCase() === baseMin) return ".";
    if (n.toLowerCase().startsWith(baseMin + "/")) return n.slice(base.length + 1);
    return ruta;
  };
}

function recortarTexto(texto, tope) {
  if (typeof texto !== "string" || texto.length <= tope) return texto;
  return `${texto.slice(0, tope)}… [${texto.length - tope} caracteres más]`;
}

/** Una copia de la entrada con los textos largos recortados (el contenido de un Write, por ejemplo). */
export function recortarEntrada(valor, profundidad = 0, tope = TOPE_TEXTO_ENTRADA) {
  if (typeof valor === "string") return recortarTexto(valor, tope);
  if (valor === null || typeof valor !== "object" || profundidad > 6) return valor;
  if (Array.isArray(valor)) {
    const lista = valor.slice(0, 50).map((v) => recortarEntrada(v, profundidad + 1, tope));
    if (valor.length > 50) lista.push(`… [${valor.length - 50} elementos más]`);
    return lista;
  }
  const copia = {};
  for (const [k, v] of Object.entries(valor)) copia[k] = recortarEntrada(v, profundidad + 1, tope);
  return copia;
}

/** La entrada de un pedido de permiso: con un tope más alto, porque es lo que se aprueba. */
export function recortarEntradaPermiso(valor) {
  return recortarEntrada(valor, 0, TOPE_TEXTO_PERMISO);
}

/** Los argumentos de la herramienta, sin las claves del sobre del evento. */
export function argumentos(e) {
  const { tool, tool_use_id, agentId, requestMeta, consent, ...resto } = e;
  return resto;
}

/** Sobre qué actúa el paso: la ruta, el patrón, el comando, la URL. */
export function objetoPaso(herramienta, args, relativa) {
  switch (herramienta) {
    case "Read":
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookRead":
      return relativa(args.file_path);
    case "NotebookEdit":
      return relativa(args.notebook_path ?? args.file_path);
    case "LS":
      return relativa(args.path);
    case "Glob":
    case "Grep":
      return args.pattern;
    case "Bash":
    case "PowerShell":
      return args.command;
    case "WebFetch":
      return args.url;
    case "WebSearch":
      return args.query;
    case "Task":
    case "Agent":
      return args.description;
    case "Skill":
      return args.skill ?? args.command;
    case "TaskCreate":
      return args.subject;
    default:
      if (herramienta.startsWith("mcp__")) return herramienta.split("__").slice(1).join(" · ");
      return undefined;
  }
}

/**
 * Lo que la compuerta de un permiso muestra como objeto: el comando o la
 * dirección enteros (hasta `TOPE_TEXTO_PERMISO`; un comando más largo ni se
 * pide, ver `adaptador.js`). De un MCP, «servidor · herramienta»: sus
 * argumentos van en `entrada`.
 */
export function resumenPedido(herramienta, args, relativa) {
  const objeto = objetoPaso(herramienta, args, relativa);
  if (typeof objeto === "string" && objeto !== "") return recortarTexto(objeto, TOPE_TEXTO_PERMISO);
  try {
    return recortarTexto(`${herramienta} ${JSON.stringify(args)}`, TOPE_TEXTO_PERMISO);
  } catch {
    return herramienta;
  }
}

function contarLineas(texto) {
  if (typeof texto !== "string" || texto === "") return 0;
  return texto.split("\n").filter((l) => l.trim() !== "").length;
}

function numero(n) {
  return typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("es") : String(n);
}

/**
 * Resumen corto del resultado: «salió con 0», «12 coincidencias», «48 líneas».
 * `r` es lo que resolvió `next(e)` en `tool.call`.
 */
export function resumenResultado(herramienta, r, diferencia) {
  if (!r) return undefined;
  if (typeof r.deny === "string") return primeraLinea(r.deny);
  const res = r.result && typeof r.result === "object" ? r.result : {};
  const texto = typeof r.text === "string" ? r.text : "";
  if (herramienta === "Bash" || herramienta === "PowerShell") {
    if (res.interrupted) return "interrumpido";
    const m = /exit code[:\s]+(-?\d+)/i.exec(texto);
    if (m) return `salió con ${m[1]}`;
    if (typeof res.exitCode === "number") return `salió con ${res.exitCode}`;
    if (res.backgroundTaskId) return "en segundo plano";
    return r.isError ? "falló" : "salió con 0";
  }
  if (r.isError) return primeraLinea(texto) || "falló";
  switch (herramienta) {
    case "Read": {
      const n = res.file?.numLines ?? res.file?.totalLines;
      return typeof n === "number" ? (n === 1 ? "1 línea" : `${numero(n)} líneas`) : undefined;
    }
    case "Glob": {
      const n = typeof res.numFiles === "number" ? res.numFiles : Array.isArray(res.filenames) ? res.filenames.length : contarLineas(texto);
      return n === 1 ? "1 archivo" : `${numero(n)} archivos`;
    }
    case "Grep": {
      if (typeof res.numMatches === "number") return res.numMatches === 1 ? "1 coincidencia" : `${numero(res.numMatches)} coincidencias`;
      if (res.mode === "content" && typeof res.numLines === "number") return `${numero(res.numLines)} líneas`;
      if (typeof res.numFiles === "number") return res.numFiles === 1 ? "1 archivo" : `${numero(res.numFiles)} archivos`;
      return undefined;
    }
    case "Edit":
    case "MultiEdit":
    case "Write":
      if (diferencia) return `+${diferencia.agregadas} −${diferencia.quitadas}`;
      return herramienta === "Write" ? "escrito" : "editado";
    case "WebFetch":
      return typeof res.code === "number" ? `HTTP ${res.code}` : undefined;
    default:
      return undefined;
  }
}

export function primeraLinea(texto) {
  if (typeof texto !== "string") return undefined;
  const limpio = texto.replace(/<\/?tool_use_error>/g, "");
  const linea = limpio.split("\n").find((l) => l.trim() !== "")?.trim();
  return linea ? recortarTexto(linea, 160) : undefined;
}

/** La salida que se muestra al desplegar el paso, recortada. */
export function salidaRecortada(r) {
  const texto = typeof r?.text === "string" ? r.text : typeof r?.deny === "string" ? r.deny : undefined;
  if (texto === undefined || texto === "") return undefined;
  if (texto.length <= TOPE_SALIDA) return texto;
  return `${texto.slice(0, TOPE_SALIDA)}\n… [${texto.length - TOPE_SALIDA} caracteres más]`;
}

/** El plan de TodoWrite, en la forma del protocolo. */
export function planDeTodoWrite(todos) {
  if (!Array.isArray(todos)) return [];
  return todos.map((t) => ({
    texto: String(t.content ?? t.subject ?? ""),
    estado: t.status === "completed" ? "hecho" : t.status === "in_progress" ? "en_curso" : "pendiente",
    ...(t.activeForm ? { forma_activa: String(t.activeForm) } : {}),
  }));
}

/**
 * Un nombre legible para un modelo: `claude-sonnet-5-5` → «Sonnet 5.5», `opus` →
 * «Opus». Lo que no se reconoce va tal cual.
 */
export function nombreModelo(modelo) {
  const texto = String(modelo);
  const capital = (p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
  const id = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{6,})?(\[1m\])?$/i.exec(texto);
  if (id) return `${capital(id[1])} ${id[2]}${id[3] ? `.${id[3]}` : ""}${id[4] ? " (1M)" : ""}`;
  if (/^(opus|sonnet|haiku|fable)$/i.test(texto)) return capital(texto);
  return texto;
}

/**
 * Un comando `/` escrito en el compositor: `/context`, `/progreso tablero`,
 * `/plugin:skill algo`. Devuelve `{ nombre, argumentos }` o `null` si el texto
 * no empieza con uno. Una ruta (`/tmp/x.md`, `/c/Users`) no es un comando: el
 * nombre no lleva otra barra y termina en un espacio o en el final.
 */
export function comandoEscrito(texto) {
  if (typeof texto !== "string") return null;
  const m = /^\/([A-Za-z0-9][\w:.-]*)(?:\s+([\s\S]*))?$/.exec(texto.trim());
  if (!m) return null;
  const argumentos = (m[2] ?? "").trim();
  return { nombre: m[1], ...(argumentos ? { argumentos } : {}) };
}

/** La salida de un comando, recortada como la de un paso. */
export function salidaComando(texto) {
  if (typeof texto !== "string") return undefined;
  const limpio = texto.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\s+$/, "");
  if (limpio === "") return undefined;
  if (limpio.length <= TOPE_SALIDA) return limpio;
  return `${limpio.slice(0, TOPE_SALIDA)}\n… [${limpio.length - TOPE_SALIDA} caracteres más]`;
}

/**
 * El aviso que el motor le escribe a Claude cuando termina algo que corría en
 * segundo plano (un subagente, un comando): llega como un mensaje `user` que
 * empieza con `<task-notification>` (Claude Code 2.1.332, `DEF-223`), con
 * `isMeta` sin marcar. No lo escribió la persona: no es un globo del usuario.
 * El fin del subagente ya lo cuenta `agente_fin` (§ 4.11).
 */
export function esAvisoDeTarea(texto) {
  return typeof texto === "string" && /^\s*<task-notification>/.test(texto);
}
