import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { SerializeAddon } from "@xterm/addon-serialize";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { teclaSaleDeLaConsola } from "@/lib/comandos/teclasConsola";
import { listarShells, tabIdDe } from "@/lib/terminalBase";
import { textoDeRutas } from "@/lib/rutasSoltadas";
import { useSidebarViewerStore } from "@/stores/sidebarViewerStore";
import { useTabsStore } from "@/stores/tabsStore";
import { useTerminalStore } from "@/stores/terminalStore";
import { useVaultSessionStore } from "@/stores/vaultSessionStore";

/**
 * Gestor de la terminal integrada (FUN-L-07, solo-desktop). Las instancias xterm
 * viven AQUÍ (nivel de módulo), no en el componente: mover la pestaña de panel
 * remonta el componente React, pero la sesión (xterm + PTY) debe sobrevivir
 * (CA2). El componente solo adjunta/desadjunta el DOM de su instancia.
 *
 * Ciclo de vida (panel de consolas): cerrar la PESTAÑA de una consola solo la
 * oculta — el shell sigue corriendo de fondo y puede reabrirse desde el panel.
 * El shell termina únicamente al FINALIZARLO desde el panel (o si el proceso
 * muere solo, p. ej. con `exit`).
 */

// Lo liviano (sin xterm) vive en terminalBase; se reexporta para que los
// consumidores de la consola no cambien.
export {
  TERMINAL_TAB_PREFIX,
  tabIdDe,
  termIdDe,
  esTabTerminal,
  listarShells,
  type ShellInfo,
} from "@/lib/terminalBase";

type Instancia = {
  term: Terminal;
  fit: FitAddon;
  serialize: SerializeAddon;
  /** true cuando el PTY de Rust ya está corriendo. */
  ptyAbierto: boolean;
  /** Salida que llegó con la consola oculta y todavía no se escribió (ver `recibirSalida`). */
  pendiente: string[];
  /** Largo total de `pendiente`, en unidades UTF-16. */
  pendienteLargo: number;
};

/**
 * Tope de la salida retenida de una consola oculta: al pasarlo se escribe en
 * el xterm igual, en un solo trozo. Acota la memoria sin perder nada.
 */
const TOPE_PENDIENTE = 512 * 1024;

/**
 * Cuánto de lo retenido se agrega al scrollback que se guarda al salir. Más que
 * eso no entra en el `localStorage`; ver `serializar`.
 */
const TOPE_PENDIENTE_EN_SCROLLBACK = 64 * 1024;

const instancias = new Map<string, Instancia>();
/** Creadas NUEVAS en esta corrida (no restauradas): no replayean scrollback. */
const nuevasEstaCorrida = new Set<string>();
/** Abiertas por el usuario en esta corrida (creadas o reabiertas desde el panel). */
const tocadasEstaCorrida = new Set<string>();
/** PTY ajenos abiertos como consola en esta corrida (`adjuntarConsolaExterna`). */
const externasEstaCorrida = new Set<string>();
let infraLista = false;

/** ¿El PTY de esta consola está corriendo en esta corrida? */
export function estaCorriendo(termId: string): boolean {
  return instancias.get(termId)?.ptyAbierto === true;
}

/**
 * Resuelve un color CSS cualquiera (`var()`, `color-mix()`, nombres) a un
 * `rgb()`/`rgba()` que xterm entienda: xterm parsea sus colores él mismo y no
 * sabe de `color-mix`. Se lo pinta a una sonda y se lee el color computado.
 */
let sonda: HTMLSpanElement | null = null;
function resolverColor(css: string, respaldo: string): string {
  if (!sonda) {
    sonda = document.createElement("span");
    sonda.style.display = "none";
    document.body.appendChild(sonda);
  }
  sonda.style.color = "";
  sonda.style.color = css;
  if (!sonda.style.color) return respaldo;
  return getComputedStyle(sonda).color || respaldo;
}

/**
 * Los colores del deslizador de la barra de desplazamiento de xterm
 * (`DEF-173`). Por defecto xterm lo pinta casi invisible (blanco al 20 %), y
 * la barra que se veía era otra: la nativa de `.xterm-viewport`, que en xterm
 * 6 ya no desplaza nada (se oculta en `TerminalView.module.css`). Sale del
 * color dado, más presente al pasar el mouse y al arrastrarlo.
 */
function barraDeDesplazamiento(color: string) {
  const al = (pct: number, respaldo: string) =>
    resolverColor(`color-mix(in srgb, ${color} ${pct}%, transparent)`, respaldo);
  return {
    scrollbarSliderBackground: al(28, "rgba(127, 127, 127, 0.3)"),
    scrollbarSliderHoverBackground: al(45, "rgba(127, 127, 127, 0.45)"),
    scrollbarSliderActiveBackground: al(62, "rgba(127, 127, 127, 0.6)"),
  };
}

/** ¿Está encendida la consola estilada (`FUN-M-57`)? */
const conEfectos = () => useTerminalStore.getState().prefs.efectos;

/** ¿Van los colores del tema (paleta ANSI, cursor en barra, interlineado)? */
const conColores = () => {
  const { efectos, efectoColores } = useTerminalStore.getState().prefs;
  return efectos && efectoColores;
};

/**
 * Tema del xterm a partir de los tokens CSS activos de Mycelium. Con efectos el
 * fondo es transparente siempre —la escena lo dibuja—, tenga o no los colores
 * del tema.
 */
function temaXterm() {
  if (!conEfectos()) return temaSobrio();
  if (!conColores()) return { ...temaSobrio(), background: "rgba(0, 0, 0, 0)" };
  return temaConEfectos();
}

function temaSobrio() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    background: v("--mic-terminal-bg", "#141719"),
    foreground: v("--mic-text-primary", "#f6e8c8"),
    cursor: v("--mic-accent", "#c77f2e"),
    selectionBackground: "rgba(127, 127, 127, 0.35)",
    ...barraDeDesplazamiento("var(--mic-text-primary)"),
  };
}

/**
 * Con efectos (`FUN-M-57`): fondo transparente —lo que se ve detrás lo dibuja
 * la escena de `TerminalView`— y los 16 colores ANSI derivados del tema: cada
 * color «normal» se tiñe con el brillo del tema y el «brillante» con el
 * acento, así la paleta combina con cada tema. Los programas que piden un
 * color RGB exacto (Claude Code con su tema normal) lo conservan.
 */
function temaConEfectos() {
  // En claro, los neones de la paleta se hunden en la tinta para leerse sobre
  // el fondo claro.
  const oscuro = document.documentElement.dataset.dark === "true";
  const mezcla = (base: string, tinte: string, pct: number) => {
    const color = `color-mix(in oklab, ${base} ${100 - pct}%, ${tinte} ${pct}%)`;
    return resolverColor(
      oscuro ? color : `color-mix(in oklab, ${color} 55%, var(--mic-text-primary) 45%)`,
      base,
    );
  };
  const glow = "var(--mic-glow)";
  const acento = "var(--mic-accent)";
  const tinta = "var(--mic-text-primary)";
  return {
    background: "rgba(0, 0, 0, 0)",
    foreground: resolverColor(tinta, "#f6e8c8"),
    cursor: resolverColor(glow, "#c77f2e"),
    cursorAccent: resolverColor("var(--mic-bg-canvas)", "#000"),
    selectionBackground: resolverColor(`color-mix(in srgb, ${glow} 38%, transparent)`, "rgba(127,127,127,.35)"),
    selectionForeground: resolverColor(tinta, "#fff"),
    ...barraDeDesplazamiento(glow),
    black: mezcla("#14121c", glow, 10),
    red: mezcla("#ff4f6d", glow, 18),
    green: mezcla("#3ff2a3", glow, 18),
    yellow: mezcla("#ffd25e", glow, 18),
    blue: mezcla("#5aa8ff", glow, 18),
    magenta: mezcla("#e46cff", glow, 18),
    cyan: mezcla("#3fe6f2", glow, 18),
    white: mezcla("#d9d4e6", tinta, 30),
    brightBlack: mezcla("#6b6580", glow, 25),
    brightRed: mezcla("#ff8095", acento, 22),
    brightGreen: mezcla("#8affc8", acento, 22),
    brightYellow: mezcla("#ffe9a3", acento, 22),
    brightBlue: mezcla("#9cc9ff", acento, 22),
    brightMagenta: mezcla("#f2a6ff", acento, 22),
    brightCyan: mezcla("#9cf6ff", acento, 22),
    brightWhite: oscuro ? "#ffffff" : resolverColor("var(--mic-text-primary)", "#000"),
  };
}

/**
 * Lo de la grilla que cambia con los efectos: interlineado, negrita y cursor.
 * Va por las opciones de xterm y no por CSS porque xterm mide la celda.
 */
function opcionesDeEstilo() {
  return conColores()
    ? {
        lineHeight: 1.18,
        fontWeightBold: 800 as const,
        cursorStyle: "bar" as const,
        cursorWidth: 2,
        cursorInactiveStyle: "underline" as const,
      }
    : {
        lineHeight: 1,
        fontWeightBold: "bold" as const,
        cursorStyle: "block" as const,
        cursorWidth: 1,
        cursorInactiveStyle: "outline" as const,
      };
}

/**
 * En claro, xterm acerca a la tinta los colores que no se leen sobre el fondo
 * (`DEF-244`): el amarillo de PowerShell era invisible. Con los efectos no hace
 * falta: su paleta ya se hunde en la tinta.
 */
function contrasteMinimo() {
  return document.documentElement.dataset.dark === "true" || conColores() ? 1 : 4.5;
}

/** Instancia xterm de una terminal (se crea una única vez por sesión). */
export function getInstancia(termId: string): Instancia {
  let inst = instancias.get(termId);
  if (inst) return inst;

  const term = new Terminal({
    fontFamily: "'JetBrains Mono', Consolas, monospace",
    fontSize: 13,
    cursorBlink: true,
    ...opcionesDeEstilo(),
    // Sin esto xterm pinta un fondo opaco y la escena de la consola con
    // efectos no se vería. Con el tema sobrio el fondo es opaco igual.
    allowTransparency: true,
    scrollback: 5000,
    theme: temaXterm(),
    minimumContrastRatio: contrasteMinimo(),
    // `term.unicode` es API «propuesta» en xterm: sin esto, fijar el ancho de
    // los caracteres (abajo) tira una excepción.
    allowProposedApi: true,
  });
  const fit = new FitAddon();
  const serialize = new SerializeAddon();
  term.loadAddon(fit);
  term.loadAddon(serialize);

  // Cuántas celdas ocupa cada carácter (`DEF-098`).
  //
  // Sin esto xterm usa la tabla de Unicode 6, de 2010, donde ✅, 🟡 o 🚀 ocupan
  // UNA celda. Los programas de hoy —Node con `string-width`, el CLI de una IA,
  // Windows Terminal— les dan DOS. Cada emoji corría una celda el resto de la
  // línea, y cualquier programa que redibuja la pantalla terminaba escribiendo
  // encima de lo que no era: el «desfase de símbolos».
  //
  // > [!important] `unicode11`, que es la solución habitual, NO alcanza
  // > Se midió en un Chromium real con cada símbolo del reporte. `unicode11`
  // > arregla ✅ ❌ 🟡 🟨 🟦, pero deja ☑️ y ⚠️ en una celda: son un carácter
  // > de texto más un selector invisible (U+FE0F) que lo pide en versión emoji,
  // > y solo leyendo el GRUPO entero se sabe que ocupa dos. Eso es lo que hace
  // > `unicode-graphemes`, que además deja bien los ✔ ☑ ⚠ sin selector, que sí
  // > ocupan una.
  term.loadAddon(new UnicodeGraphemesAddon());
  term.unicode.activeVersion = "15-graphemes";

  // Teclas del usuario → PTY.
  term.onData((datos) => {
    void invoke("terminal_escribir", { id: termId, datos }).catch(() => {});
  });

  // Copiar y pegar (`DEF-079`). No había nada: `Ctrl+C` viajaba al PTY como
  // SIGINT y `Ctrl+V` como el byte 0x16, que es el comportamiento clásico de
  // una terminal pero no lo que espera quien viene de cualquier app.
  //
  // Se sigue la convención de Windows Terminal y VS Code, que es la que hace
  // que las dos cosas convivan: **`Ctrl+C` copia solo si hay algo seleccionado**
  // y si no, interrumpe como siempre. Perder el `Ctrl+C` de interrumpir sería
  // mucho peor que no poder copiar con él.
  term.attachCustomKeyEventHandler((ev) => {
    // Los atajos de la app que la consola deja pasar (`FUN-XL-04`): con
    // `false` xterm no los procesa ni los cancela, y siguen hasta el
    // despachador del workspace. La lista vive en `teclasConsola.ts`.
    if (teclaSaleDeLaConsola(ev)) return false;

    // Shift+Enter = salto de línea sin enviar (`FUN-S-42`), como en Windows
    // Terminal o VS Code. xterm manda Shift+Enter igual que Enter (`\r`), así
    // que en el chat de una IA de consola enviaba el mensaje; el salto solo
    // salía con Alt+Enter, que xterm manda como `ESC` + `\r`. Esa es la
    // secuencia que esos programas leen como «nueva línea» (la misma que pone
    // la configuración de Claude Code para VS Code), y Shift+Enter manda ahora
    // eso mismo. Se corta en todas las fases del evento para que xterm no mande
    // además su `\r`; se escribe solo en `keydown`.
    if (ev.key === "Enter" && ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
      if (ev.type === "keydown") {
        void invoke("terminal_escribir", { id: termId, datos: "\x1b\r" }).catch(() => {});
      }
      ev.preventDefault();
      return false;
    }

    if (ev.type !== "keydown" || !(ev.ctrlKey || ev.metaKey)) return true;
    const tecla = ev.key.toLowerCase();

    if (tecla === "c" && (term.hasSelection() || ev.shiftKey)) {
      void navigator.clipboard.writeText(term.getSelection()).catch(() => {});
      return false; // no se manda al PTY: no habría que interrumpir nada
    }
    if (tecla === "v") {
      // Devolver `false` es lo único que hace falta: xterm no lo procesa, el
      // navegador hace su pegado normal y el evento `paste` —que se atiende en
      // `TerminalView`— lo escribe UNA vez. Leer el portapapeles acá a mano
      // sería el segundo camino, o sea el pegado doble otra vez.
      return false;
    }
    return true;
  });

  inst = { term, fit, serialize, ptyAbierto: false, pendiente: [], pendienteLargo: 0 };
  instancias.set(termId, inst);
  ensureInfra();
  return inst;
}

/**
 * Arranca el PTY de una instancia (idempotente). Resuelve la shell (la de la
 * sesión → la por defecto → la primera detectada) y el cwd (el de la sesión →
 * la raíz del vault → el home, resuelto en Rust).
 */
export async function abrirPty(termId: string): Promise<void> {
  const inst = getInstancia(termId);
  if (inst.ptyAbierto) return;
  inst.ptyAbierto = true;

  const { sesiones, prefs } = useTerminalStore.getState();
  const sesion = sesiones[termId];

  // La terminal cruda de una sesión de Claude (`FUN-XL-06`, id `claude-<uuid>`):
  // el PTY ya corre, lo lanzó Rust. `terminal_abrir` con ese id no lanza nada:
  // se ADJUNTA (manda lo último de la salida y sigue en vivo). Si la sesión ya
  // no tiene proceso (otra corrida), Rust lo dice y se muestra.
  if (externasEstaCorrida.has(termId) || sesion?.externa) {
    try {
      await invoke("terminal_abrir", { id: termId, shell: "", cwd: null, cols: inst.term.cols, rows: inst.term.rows });
    } catch {
      escribir(inst, "\x1b[2mLa sesión de Claude de esta terminal cruda ya no está corriendo.\x1b[0m\r\n");
      // Que la próxima vez se vuelva a intentar: si la sesión se retoma, la misma
      // consola tiene que poder adjuntarse al proceso nuevo.
      inst.ptyAbierto = false;
    }
    return;
  }

  // Historial de la sesión anterior (restauración, CA6) antes de la shell nueva.
  if (!nuevasEstaCorrida.has(termId) && prefs.restaurarScrollback && sesion?.scrollback) {
    escribir(inst, sesion.scrollback);
    escribir(inst, "\r\n\x1b[2m── sesión anterior restaurada ──\x1b[0m\r\n");
  }

  const shells = await listarShells();
  if (shells.length === 0) {
    escribir(inst, "\x1b[31mNo se detectó ninguna shell en el sistema.\x1b[0m\r\n");
    return;
  }
  const elegida =
    shells.find((s) => s.id === sesion?.shellId) ??
    shells.find((s) => s.id === prefs.shellPorDefecto) ??
    shells[0];

  const cwd = sesion?.cwd ?? useVaultSessionStore.getState().rutaActual ?? null;

  try {
    await invoke("terminal_abrir", {
      id: termId,
      // El id y no la ruta (`DEF-162`): Rust la resuelve contra las shells que
      // detectó, para que la webview no pueda lanzar cualquier ejecutable.
      shell: elegida.id,
      cwd,
      cols: inst.term.cols,
      rows: inst.term.rows,
      // Para que Claude Code, con su tema «Auto», use el del modo (`DEF-245`).
      oscuro: document.documentElement.dataset.dark === "true",
    });
  } catch (error) {
    escribir(inst, `\x1b[31m${String(error)}\x1b[0m\r\n`);
  }
}

// ── Salida del PTY ────────────────────────────────────────────────────────────

/**
 * Escribe la salida de un PTY en su xterm, o la retiene si la consola no se ve
 * (auditoría de eficiencia del 2026-11-30).
 *
 * Cada evento de `terminal-datos` era un `term.write` aparte, también con la
 * consola oculta (pestaña de fondo, o cerrada con el shell vivo). Medido en
 * Chromium con el xterm real, un comando que escupe 8 MB en trozos de 4 KB
 * costaba ~5,7 s de script en una consola oculta escrito evento por evento, y
 * ~0,7 s escrito de una vez; una TUI con 3.000 redibujos chicos, 0,78 s contra
 * 0,1 s. Lo caro no es interpretar los bytes sino el trabajo fijo de cada
 * escritura.
 *
 * Así que, oculta, la salida se junta en `pendiente` y se escribe entera, en el
 * mismo orden, al mostrarla (`volcarSalidaPendiente`, desde `TerminalView`) o
 * al pasar `TOPE_PENDIENTE`. «Se ve» es que el elemento del xterm esté en el
 * documento: al cambiar de pestaña `TerminalView` se desmonta y lo deja suelto.
 */
function recibirSalida(inst: Instancia, datos: string) {
  if (inst.term.element?.isConnected) {
    escribir(inst, datos);
    return;
  }
  inst.pendiente.push(datos);
  inst.pendienteLargo += datos.length;
  if (inst.pendienteLargo >= TOPE_PENDIENTE) volcar(inst);
}

/** Escribe en el xterm detrás de lo retenido: nada se adelanta a la salida pendiente. */
function escribir(inst: Instancia, datos: string) {
  volcar(inst);
  inst.term.write(datos);
}

function volcar(inst: Instancia) {
  if (inst.pendiente.length === 0) return;
  const texto = inst.pendiente.length === 1 ? inst.pendiente[0] : inst.pendiente.join("");
  inst.pendiente = [];
  inst.pendienteLargo = 0;
  inst.term.write(texto);
}

/** La consola se acaba de mostrar: escribe lo que llegó mientras estaba oculta. */
export function volcarSalidaPendiente(termId: string) {
  const inst = instancias.get(termId);
  if (inst) volcar(inst);
}

/**
 * El scrollback para restaurar la consola (CA6). `term.write` interpreta en
 * diferido, así que lo retenido todavía no está en el xterm: se agrega crudo
 * detrás de lo serializado, y al restaurarse se reproduce igual que si ya se
 * hubiera escrito. Si es mucho no entra en el `localStorage` y queda afuera,
 * como ya pasaba con lo que el xterm no había llegado a interpretar.
 */
function serializar(inst: Instancia): string {
  const texto = inst.serialize.serialize({ scrollback: 200 });
  if (inst.pendienteLargo === 0 || inst.pendienteLargo > TOPE_PENDIENTE_EN_SCROLLBACK) return texto;
  return texto + inst.pendiente.join("");
}

/**
 * Escribe rutas soltadas sobre la consola (`FUN-S-43`), como Windows Terminal:
 * citadas si hace falta, separadas por un espacio y con uno al final, **sin
 * Enter** (soltar no ejecuta nada). Va por `term.paste`, el mismo camino que el
 * pegado: si la shell pidió *bracketed paste* (`ESC[?2004h`), xterm envuelve el
 * texto como un pegado, y de ahí sale por `onData` → `terminal_escribir`, igual
 * que el teclado. Después la consola toma el foco, para seguir escribiendo.
 */
export function escribirRutas(termId: string, rutas: readonly string[]) {
  const inst = instancias.get(termId);
  const texto = textoDeRutas(rutas);
  if (!inst || texto === "") return;
  inst.term.paste(texto);
  inst.term.focus();
}

/**
 * Crea una consola nueva y la abre como pestaña del workspace (CA1/CA4).
 * Devuelve el id de pestaña para sincronizar la URL.
 */
export function crearTerminal(opts: { shellId?: string; cwd?: string } = {}): string {
  const termId = crypto.randomUUID();
  nuevasEstaCorrida.add(termId);
  tocadasEstaCorrida.add(termId);
  useTerminalStore.getState().registrar(termId, {
    shellId: opts.shellId ?? null,
    cwd: opts.cwd ?? null,
  });
  const tabId = tabIdDe(termId);
  useTabsStore.getState().openNote(tabId);
  ensureInfra();
  return tabId;
}

/**
 * Abre (o enfoca) la pestaña de una consola existente desde el panel de
 * consolas. Si está anclada en el visor del explorador, la activa allí.
 */
export function abrirConsola(termId: string): string {
  tocadasEstaCorrida.add(termId);
  ensureInfra();
  const tabId = tabIdDe(termId);
  const dock = useSidebarViewerStore.getState();
  if (dock.tabs.includes(tabId)) {
    dock.activar(tabId);
  } else {
    useTabsStore.getState().openNote(tabId);
  }
  return tabId;
}

/**
 * FINALIZA una consola (panel de consolas o `exit` del proceso): mata el PTY,
 * descarta la instancia xterm, cierra sus pestañas (workspace y visor del
 * explorador) y elimina su registro.
 */
export function finalizarConsola(termId: string) {
  ocultarPestanas(termId);
  // Con la terminal cruda de Claude (`claude-<uuid>`), Rust entiende
  // `terminal_cerrar` como SOLTAR: la quita de la lista y la sesión sigue (se
  // termina desde su pestaña).
  void invoke("terminal_cerrar", { id: termId }).catch(() => {});
  externasEstaCorrida.delete(termId);
  const inst = instancias.get(termId);
  if (inst) {
    inst.term.dispose();
    instancias.delete(termId);
  }
  nuevasEstaCorrida.delete(termId);
  tocadasEstaCorrida.delete(termId);
  useTerminalStore.getState().cerrar(termId);
}

/**
 * Suelta TODAS las consolas vivas porque la ventana cambia de vault
 * (`DEF-099`): mata los PTY, descarta las instancias xterm y las despega del
 * visor del explorador.
 *
 * No toca el registro del `terminalStore` ni las pestañas del workspace: las
 * dos cosas son del vault que se está dejando y tienen que seguir ahí cuando se
 * vuelva a él. Lo que no sobrevive es el **proceso**, igual que al cerrar la
 * app (CA6): su directorio de trabajo apunta a la carpeta del vault anterior,
 * que es justo lo que el defecto dejaba a la vista.
 *
 * Se llama ANTES de cambiar el almacén, porque el scrollback que se vuelca acá
 * pertenece al vault que se va.
 */
export function soltarConsolasDeVault() {
  const { prefs, guardarScrollback } = useTerminalStore.getState();
  for (const [termId, inst] of instancias) {
    if (prefs.restaurarScrollback) {
      try {
        guardarScrollback(termId, serializar(inst));
      } catch {
        // serializar es best-effort
      }
    }
    void invoke("terminal_cerrar", { id: termId }).catch(() => {});
    inst.term.dispose();
    // El visor del explorador es de la ventana, no del vault: una consola
    // anclada ahí sobreviviría al cambio y quedaría apuntando a nada.
    const tabId = tabIdDe(termId);
    const dock = useSidebarViewerStore.getState();
    if (dock.tabs.includes(tabId)) dock.cerrar(tabId);
  }
  // Matar el PTY hace que Rust emita `terminal-salida`, que normalmente
  // finaliza la consola —y eso la borraría del registro, que acá es justo lo
  // que hay que conservar—. No pasa: el mapa se vacía de forma síncrona y el
  // evento no llega hasta que el bucle de eventos vuelva a correr, así que el
  // `instancias.has(id)` de `ensureInfra` ya da `false`.
  instancias.clear();
  nuevasEstaCorrida.clear();
  tocadasEstaCorrida.clear();
}

/**
 * Abre como consola un PTY que ya corre y que no lanzó la consola: la terminal
 * cruda de una sesión de Claude (`FUN-XL-06`, «Ver la terminal cruda»). Lo que
 * se escriba ahí llega a la sesión. Devuelve el id de la pestaña.
 */
export function adjuntarConsolaExterna(termId: string, titulo: string): string {
  externasEstaCorrida.add(termId);
  const store = useTerminalStore.getState();
  if (!store.sesiones[termId]) store.registrar(termId, { shellId: null, cwd: null });
  useTerminalStore.setState((s) => ({
    sesiones: { ...s.sesiones, [termId]: { ...s.sesiones[termId], titulo, externa: true } },
  }));
  return abrirConsola(termId);
}

/** Cierra las pestañas de una consola SIN finalizarla (ocultar). */
export function ocultarPestanas(termId: string) {
  const tabId = tabIdDe(termId);
  useTabsStore.getState().closeNotaEverywhere(tabId);
  const dock = useSidebarViewerStore.getState();
  if (dock.tabs.includes(tabId)) dock.cerrar(tabId);
}

/** ¿Esta consola fue abierta/creada por el usuario en esta corrida? */
export const fueTocadaEstaCorrida = (termId: string) => tocadasEstaCorrida.has(termId);

/**
 * Infraestructura global (una sola vez): enrutado de eventos PTY → xterm,
 * fin de proceso y volcado del scrollback al salir. Cerrar una pestaña NO pasa
 * por aquí: solo oculta la consola (el PTY sigue vivo hasta finalizarla).
 */
function ensureInfra() {
  if (infraLista) return;
  infraLista = true;

  // Solo los eventos de las consolas de ESTA ventana: el `listen` global recibe
  // también la salida de las consolas de las demás (`DEF-158`).
  const ventana = getCurrentWebviewWindow();

  // Salida del PTY → xterm de la instancia correspondiente.
  void ventana.listen<{ id: string; datos: string }>("terminal-datos", (e) => {
    const inst = instancias.get(e.payload.id);
    if (inst) recibirSalida(inst, e.payload.datos);
  });

  // Proceso terminado por sí mismo (p. ej. `exit`) → finalizar la consola (CA7).
  void ventana.listen<{ id: string }>("terminal-salida", (e) => {
    if (instancias.has(e.payload.id)) finalizarConsola(e.payload.id);
  });

  // Cambio de tema, modo o atmósfera de Mycelium (atributos de <html>):
  // re-aplicar los colores a todas las consolas vivas (el tema del xterm se fija
  // al crear la instancia y no sigue las variables CSS por sí solo).
  const observerTema = new MutationObserver(() => {
    const tema = temaXterm();
    for (const inst of instancias.values()) {
      inst.term.options.minimumContrastRatio = contrasteMinimo();
      inst.term.options.theme = tema;
    }
  });
  observerTema.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-dark", "data-atmosfera"],
  });

  // Encender o apagar los efectos (`FUN-M-57`) rige en el acto en las consolas
  // vivas. El reajuste de filas por el interlineado lo hace cada `TerminalView`.
  useTerminalStore.subscribe((estado, antes) => {
    if (
      estado.prefs.efectos === antes.prefs.efectos &&
      estado.prefs.efectoColores === antes.prefs.efectoColores
    ) {
      return;
    }
    const tema = temaXterm();
    const opciones = opcionesDeEstilo();
    for (const inst of instancias.values()) {
      Object.assign(inst.term.options, opciones);
      inst.term.options.minimumContrastRatio = contrasteMinimo();
      inst.term.options.theme = tema;
    }
  });

  // Al cerrar la app: volcar el scrollback de cada consola para poder
  // restaurarlo (CA6). zustand/persist escribe síncrono en localStorage.
  window.addEventListener("beforeunload", () => {
    const { prefs, guardarScrollback } = useTerminalStore.getState();
    if (!prefs.restaurarScrollback) return;
    for (const [termId, inst] of instancias) {
      try {
        guardarScrollback(termId, serializar(inst));
      } catch {
        // serializar es best-effort
      }
    }
  });
}
