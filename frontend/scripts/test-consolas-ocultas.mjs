// Test headless de la salida de las consolas ocultas (`lib/terminal.ts`,
// auditoría de eficiencia del 2026-11-30).
//
// Corre el `lib/terminal.ts` real (transpilado en el momento) con xterm, Tauri y
// los stores de mentira: el xterm falso anota cada `write`, y el «PTY» manda
// eventos `terminal-datos` como Rust.
//
// Comprueba que con la consola oculta la salida se retiene y se escribe de una
// vez al mostrarla, en el mismo orden y sin perder bytes; que el tope la escribe
// igual; y que el scrollback guardado al salir incluye lo retenido.
//
//   node --test scripts/test-consolas-ocultas.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const aUrl = (codigo) => `data:text/javascript,${encodeURIComponent(codigo)}`;

// ── Entorno mínimo ───────────────────────────────────────────────────────────
const alSalir = [];
globalThis.window = { addEventListener: (tipo, f) => tipo === "beforeunload" && alSalir.push(f) };
globalThis.document = { documentElement: { dataset: {} }, body: { appendChild() {} }, createElement: () => ({ style: {} }) };
globalThis.MutationObserver = class { observe() {} };
globalThis.getComputedStyle = () => ({ getPropertyValue: () => "", color: "" });

const G = (globalThis.__consolas = { oyentes: new Map(), terminales: [], scrollbacks: new Map() });

const STUB = {
  "@xterm/xterm": aUrl(`export class Terminal {
    constructor() { this.escrito = []; this.element = undefined; this.options = {}; this.unicode = {}; this.cols = 80; this.rows = 24;
      globalThis.__consolas.terminales.push(this); }
    loadAddon(a) { a.term = this; }
    onData() {}
    attachCustomKeyEventHandler() {}
    write(d) { this.escrito.push(d); }
    dispose() {}
  }`),
  "@xterm/addon-fit": aUrl(`export class FitAddon { fit() {} }`),
  "@xterm/addon-serialize": aUrl(`export class SerializeAddon { serialize() { return "[pantalla:" + this.term.escrito.join("") + "]"; } }`),
  "@xterm/addon-unicode-graphemes": aUrl(`export class UnicodeGraphemesAddon {}`),
  "@tauri-apps/api/core": aUrl(`export const invoke = async () => {};`),
  "@tauri-apps/api/webviewWindow": aUrl(`export const getCurrentWebviewWindow = () => ({
    listen: async (nombre, f) => { globalThis.__consolas.oyentes.set(nombre, f); },
  });`),
  "@/lib/comandos/teclasConsola": aUrl(`export const teclaSaleDeLaConsola = () => false;`),
  "@/lib/terminalBase": aUrl(`export const listarShells = async () => []; export const tabIdDe = (id) => "terminal:" + id;
    export const TERMINAL_TAB_PREFIX = "terminal:"; export const termIdDe = (t) => t; export const esTabTerminal = () => false;`),
  "@/lib/rutasSoltadas": aUrl(`export const textoDeRutas = () => "";`),
  "@/stores/sidebarViewerStore": aUrl(`export const useSidebarViewerStore = { getState: () => ({ tabs: [] }) };`),
  "@/stores/tabsStore": aUrl(`export const useTabsStore = { getState: () => ({}) };`),
  "@/stores/terminalStore": aUrl(`export const useTerminalStore = {
    getState: () => ({ prefs: { efectos: false, efectoColores: false, restaurarScrollback: true }, sesiones: {},
      guardarScrollback: (id, s) => globalThis.__consolas.scrollbacks.set(id, s) }),
    subscribe: () => () => {},
  };`),
  "@/stores/vaultSessionStore": aUrl(`export const useVaultSessionStore = { getState: () => ({ rutaActual: null }) };`),
};

let texto = await readFile(fileURLToPath(new URL("../lib/terminal.ts", import.meta.url)), "utf8");
let { outputText } = ts.transpileModule(texto, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
for (const [especificador, url] of Object.entries(STUB)) {
  outputText = outputText.split(`"${especificador}"`).join(`"${url}"`);
}
const terminal = await import(aUrl(outputText));

/** Lo que el PTY de `id` manda, como el evento de Rust. */
const llega = (id, datos) => G.oyentes.get("terminal-datos")({ payload: { id, datos } });
const visible = (inst) => (inst.term.element = { isConnected: true });
const oculta = (inst) => (inst.term.element = { isConnected: false });

test("visible: cada trozo se escribe al llegar", async () => {
  const inst = terminal.getInstancia("v");
  await Promise.resolve();
  visible(inst);
  llega("v", "uno ");
  llega("v", "dos");
  assert.deepEqual(inst.term.escrito, ["uno ", "dos"]);
});

test("oculta: se retiene y se escribe de una vez al mostrarla, en orden", () => {
  const inst = terminal.getInstancia("o");
  oculta(inst);
  for (let i = 0; i < 50; i++) llega("o", `línea ${i}\r\n`);
  assert.deepEqual(inst.term.escrito, [], "nada se escribió con la consola oculta");
  visible(inst);
  terminal.volcarSalidaPendiente("o");
  assert.equal(inst.term.escrito.length, 1, "una sola escritura");
  assert.equal(inst.term.escrito[0], Array.from({ length: 50 }, (_, i) => `línea ${i}\r\n`).join(""));
  terminal.volcarSalidaPendiente("o");
  assert.equal(inst.term.escrito.length, 1, "volcar sin nada pendiente no escribe");
});

test("si vuelve a verse y llega algo antes del volcado, lo retenido va primero", () => {
  const inst = terminal.getInstancia("r");
  oculta(inst);
  llega("r", "a");
  llega("r", "b");
  visible(inst);
  llega("r", "c");
  assert.equal(inst.term.escrito.join(""), "abc");
});

test("el tope escribe lo retenido aunque siga oculta, sin perder nada", () => {
  const inst = terminal.getInstancia("t");
  oculta(inst);
  const trozo = "x".repeat(4096);
  for (let i = 0; i < 200; i++) llega("t", trozo); // 800 KB
  assert.ok(inst.term.escrito.length >= 1, "pasado el tope se escribió");
  visible(inst);
  terminal.volcarSalidaPendiente("t");
  assert.equal(inst.term.escrito.join("").length, 200 * 4096, "todos los bytes, una vez");
});

test("el scrollback guardado al salir incluye lo retenido", () => {
  const inst = terminal.getInstancia("s");
  visible(inst);
  llega("s", "antes|");
  oculta(inst);
  llega("s", "mientras-oculta");
  for (const f of alSalir) f();
  assert.equal(G.scrollbacks.get("s"), "[pantalla:antes|]mientras-oculta");
});
