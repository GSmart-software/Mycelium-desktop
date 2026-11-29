/**
 * Qué cubre «Permitir siempre en esta sesión» y qué se muestra de la ruta de un
 * pedido de permiso (`FUN-XL-06`). Puro y sin dependencias: corre en el entorno
 * de los hooks de Claude Code, sin Node, y lo prueba `prueba/test-permisos-alcance.mjs`.
 *
 * El alcance lo decide el adaptador, que conoce el vault, y se lo dice a la
 * pestaña en el pedido (`pedido.siempre`): la pestaña solo muestra el botón si
 * viene. Se acota como en la terminal de Claude Code:
 * - Ediciones y creación: cualquier ruta **dentro del vault** que no sea de
 *   configuración (`.claude/`, `.git/`, `.mycelium/`, `.mcp.json`, `CLAUDE.md`,
 *   `AGENTS.md`).
 * - WebFetch: el host de la dirección.
 * - Read, Glob, Grep: la carpeta (y lo que tiene adentro), dentro del vault.
 * - Read de un archivo **directamente** en la carpeta de capturas de pantalla
 *   (`ctx.capturas`, `FUN-S-48`): lo que se pega con Ctrl+V en el panel puede
 *   ser una captura de ahí. Solo leer, solo esa carpeta (ni sus subcarpetas).
 * - Bash y PowerShell: el objeto entero de argumentos (no solo `command`).
 * - MCP y las herramientas que no se conocen: sin «siempre».
 *
 * Las rutas se normalizan sin tocar el disco: barras, `.` y `..`, relativas al
 * cwd de Claude, mayúsculas en Windows. Lo que no se puede resolver con
 * seguridad (UNC, `\\?\`, `~`, `C:algo`, nombres cortos `ABC~1`, flujos con `:`)
 * queda «fuera del vault»: se pide siempre y sin «siempre».
 */

/** Lo más largo que se muestra entero en la compuerta (comando, dirección, ruta). */
export const TOPE_PEDIDO = 16 * 1024;

const EDICION = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const LECTURA = new Set(["Read", "NotebookRead", "LS", "Glob", "Grep"]);
const CONSOLA = new Set(["Bash", "PowerShell"]);

/** Carpetas de configuración: nada adentro entra en el «siempre» de ediciones. */
const CARPETAS_PROTEGIDAS = { ".claude": "configuración de Claude Code", ".git": "repositorio git", ".mycelium": "datos internos de Mycelium" };
/** Archivos de configuración, en cualquier carpeta. */
const ARCHIVOS_PROTEGIDOS = {
  ".mcp.json": "servidores MCP de Claude Code",
  "claude.md": "instrucciones de la IA",
  "claude.local.md": "instrucciones de la IA",
  "agents.md": "instrucciones de la IA",
};

/**
 * Una ruta absoluta normalizada: `{ raiz, partes, windows }`, o `null` si no
 * se puede resolver con seguridad. `raiz` es `c:` (unidad, en minúscula) o `/`.
 */
export function normalizarRuta(ruta, cwd) {
  if (typeof ruta !== "string" || ruta === "" || ruta.includes("\0")) return null;
  let r = ruta.replace(/\\/g, "/");
  // UNC, `\\?\`, `\\.\`: otro equipo o rutas del sistema, nunca «del vault».
  if (r.startsWith("//")) return null;
  if (r === "~" || r.startsWith("~/")) return null;
  let raiz;
  let windows = false;
  const unidad = /^([A-Za-z]):(\/|$)/.exec(r);
  if (unidad) {
    raiz = `${unidad[1].toLowerCase()}:`;
    windows = true;
    r = r.slice(2);
  } else if (/^[A-Za-z]:/.test(r)) {
    // `C:algo`: relativa al directorio actual de esa unidad, que no se conoce.
    return null;
  } else if (r.startsWith("/")) {
    const base = cwd ? normalizarRuta(cwd) : null;
    // En Windows, `/algo` cuelga de la unidad actual: solo si se sabe cuál.
    if (base?.windows) {
      raiz = base.raiz;
      windows = true;
    } else raiz = "/";
  } else {
    const base = cwd ? normalizarRuta(cwd) : null;
    if (!base) return null;
    return resolver(base.raiz, [...base.partes, ...r.split("/")], base.windows);
  }
  return resolver(raiz, r.split("/"), windows);
}

function resolver(raiz, segmentos, windows) {
  const partes = [];
  for (const s of segmentos) {
    if (s === "" || s === ".") continue;
    if (s === "..") {
      if (partes.length === 0) return null;
      partes.pop();
      continue;
    }
    if (windows) {
      // Flujos alternativos (`nota.md:oculto`) y nombres cortos 8.3 (`CLAUDE~1`):
      // apuntan a otro lado de lo que dicen.
      if (s.includes(":") || /~\d/.test(s)) return null;
      // Windows ignora los puntos y espacios del final: `.claude.` es `.claude`.
      const limpio = s.replace(/[. ]+$/, "");
      if (limpio === "") return null;
      partes.push(limpio);
    } else partes.push(s);
  }
  return { raiz, partes, windows };
}

/** Comparar segmentos: sin mayúsculas en Windows. */
const clave = (n, s) => (n.windows ? s.toLowerCase() : s);

/** Si `ruta` está dentro de `base` (o es ella). Ambas normalizadas. */
export function estaDentro(ruta, base) {
  if (!ruta || !base || ruta.raiz !== base.raiz || ruta.windows !== base.windows) return false;
  if (ruta.partes.length < base.partes.length) return false;
  return base.partes.every((p, i) => clave(base, p) === clave(ruta, ruta.partes[i]));
}

function texto(n) {
  return n.raiz === "/" ? `/${n.partes.join("/")}` : `${n.raiz.toUpperCase()}/${n.partes.join("/")}`.replace(/^([A-Z]:)\/?/, "$1/");
}

/**
 * Lo que la compuerta muestra de la ruta de un pedido: el texto (relativo al
 * vault si está adentro, absoluto si no) y los avisos. `null` si el pedido no
 * lleva ruta.
 */
export function describirRuta(herramienta, args, ctx) {
  const cruda = rutaDe(herramienta, args);
  if (cruda === undefined) return null;
  const n = normalizarRuta(cruda, ctx.cwd);
  const vault = ctx.vault ? normalizarRuta(ctx.vault) : null;
  const avisos = [];
  if (!n) {
    avisos.push("Fuera del vault: no se pudo saber a dónde apunta esta ruta.");
    return { texto: String(cruda), enVault: false, avisos };
  }
  const dentro = !!vault && estaDentro(n, vault);
  const rel = dentro ? n.partes.slice(vault.partes.length) : n.partes;
  if (!dentro) avisos.push("Fuera del vault.");
  const protegido = protegida(rel);
  if (protegido) avisos.push(`Es un archivo de ${protegido}.`);
  return {
    texto: dentro ? rel.join("/") || "." : texto(n),
    enVault: dentro,
    ...(avisos.length ? { avisos } : {}),
  };
}

/** Si la ruta (partes) toca configuración: el nombre de lo que es, o `null`. */
function protegida(partes) {
  for (const p of partes.slice(0, -1)) {
    const c = CARPETAS_PROTEGIDAS[p.toLowerCase()];
    if (c) return c;
  }
  const ultimo = partes[partes.length - 1]?.toLowerCase();
  if (ultimo === undefined) return null;
  return ARCHIVOS_PROTEGIDOS[ultimo] ?? CARPETAS_PROTEGIDAS[ultimo] ?? null;
}

/** La ruta que toca una herramienta, si toca una (`undefined` si no). */
function rutaDe(herramienta, args) {
  switch (herramienta) {
    case "Read":
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookRead":
      return typeof args.file_path === "string" ? args.file_path : undefined;
    case "NotebookEdit":
      return typeof (args.notebook_path ?? args.file_path) === "string" ? args.notebook_path ?? args.file_path : undefined;
    case "LS":
      return typeof args.path === "string" ? args.path : undefined;
    default:
      return undefined;
  }
}

/** Un patrón de Glob/Grep que no sale de su carpeta (sin `..`, sin ruta absoluta). */
function patronLocal(p) {
  if (p === undefined) return true;
  if (typeof p !== "string") return false;
  const n = p.replace(/\\/g, "/");
  return !n.startsWith("/") && !n.startsWith("~") && !/^[A-Za-z]:/.test(n) && !n.split("/").includes("..");
}

/** JSON con las claves ordenadas: dos objetos iguales dan el mismo texto. */
function firma(valor) {
  if (valor === null || typeof valor !== "object") return JSON.stringify(valor) ?? "undefined";
  if (Array.isArray(valor)) return `[${valor.map(firma).join(",")}]`;
  return `{${Object.keys(valor).sort().map((k) => `${JSON.stringify(k)}:${firma(valor[k])}`).join(",")}}`;
}

/**
 * El alcance del «siempre» de un pedido: `{ tipo, valor, etiqueta }`, o `null`
 * si no se ofrece. `ctx` = `{ vault, cwd, capturas? }`.
 */
export function alcanceSiempre(herramienta, args, ctx) {
  try {
    const vault = ctx.vault ? normalizarRuta(ctx.vault) : null;
    if (EDICION.has(herramienta)) {
      if (!vault) return null;
      const n = normalizarRuta(rutaDe(herramienta, args), ctx.cwd);
      if (!n || !estaDentro(n, vault)) return null;
      if (protegida(n.partes.slice(vault.partes.length))) return null;
      return { tipo: "editar", valor: "vault", etiqueta: "Permitir ediciones dentro del vault en esta sesión" };
    }
    if (herramienta === "WebFetch") {
      if (typeof args.url !== "string") return null;
      const u = new URL(args.url);
      if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname || u.username || u.password) return null;
      const host = u.host.toLowerCase();
      return { tipo: "web", valor: `${u.protocol}//${host}`, etiqueta: `Permitir ${host} en esta sesión` };
    }
    if (herramienta === "Read" && ctx.capturas) {
      const capturas = normalizarRuta(ctx.capturas);
      const n = normalizarRuta(rutaDe(herramienta, args), ctx.cwd);
      if (capturas && capturas.partes.length > 0 && n && n.partes.length === capturas.partes.length + 1 && estaDentro(n, capturas)) {
        return { tipo: "leer", valor: capturas, etiqueta: "Permitir leer tus capturas de pantalla en esta sesión" };
      }
    }
    if (LECTURA.has(herramienta)) {
      if (!vault) return null;
      let carpeta;
      if (herramienta === "Glob" || herramienta === "Grep") {
        if (!patronLocal(args.pattern && herramienta === "Glob" ? args.pattern : undefined) || !patronLocal(args.glob)) return null;
        carpeta = normalizarRuta(typeof args.path === "string" && args.path !== "" ? args.path : ctx.cwd ?? "", ctx.cwd);
      } else if (herramienta === "LS") {
        carpeta = normalizarRuta(args.path, ctx.cwd);
      } else {
        const n = normalizarRuta(rutaDe(herramienta, args), ctx.cwd);
        carpeta = n && n.partes.length > 0 ? { ...n, partes: n.partes.slice(0, -1) } : null;
      }
      if (!carpeta || !estaDentro(carpeta, vault)) return null;
      const rel = carpeta.partes.slice(vault.partes.length);
      if (protegida([...rel, ""])) return null;
      const donde = rel.length ? `en ${rel.join("/")}` : "en todo el vault";
      return { tipo: "leer", valor: carpeta, etiqueta: `Permitir leer ${donde} en esta sesión` };
    }
    if (CONSOLA.has(herramienta)) {
      if (typeof args.command !== "string" || args.command.length > TOPE_PEDIDO) return null;
      // `description` es solo el rótulo que escribe el modelo: no cambia lo que corre.
      const { description, ...resto } = args;
      return { tipo: "consola", valor: `${herramienta}:${firma(resto)}`, etiqueta: "Permitir este comando, tal cual, en esta sesión" };
    }
    return null;
  } catch {
    return null;
  }
}

/** Si un alcance ya permitido cubre otro. */
export function cubre(permitido, pedido) {
  if (!permitido || !pedido || permitido.tipo !== pedido.tipo) return false;
  if (pedido.tipo === "leer") return estaDentro(pedido.valor, permitido.valor);
  return permitido.valor === pedido.valor;
}
