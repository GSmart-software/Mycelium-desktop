/**
 * Lo que se hace con las pestañas y las sesiones de Claude desde fuera de la
 * conversación (`FUN-XL-06`, spec § 3.1, § 3.3, § 3.4 y § 7): abrir una sesión
 * aquí, en una pestaña nueva o al lado; crear una; retomarla; terminarla;
 * renombrarla; borrarla; ver su terminal cruda; exportarla a una nota; y llevar el foco a
 * la pestaña de Claude desde el rail o con Ctrl+Shift+A.
 *
 * Todo lee los stores al ejecutarse (nunca un closure de un componente), como
 * los comandos de la app: así sirve igual para un clic, un atajo y la paleta.
 */
import { api } from "@/lib/api";
import { refreshAllLiveViews } from "@/lib/editor/refrescoVivo";
import { panelClaude } from "@/lib/ia/sesion/comandos";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import { todosLosPasos, type VistaSesion } from "@/lib/ia/sesion/modelo";
import { esBorrador, esTabClaude, nuevoBorrador, sesionDeTab, tabIdDeSesion } from "@/lib/claude/pestana";
import { estaViva, nombreDePestana } from "@/lib/claude/estado";
import { tituloElegido } from "@/lib/claude/titulo";
import { mensajeDeError } from "@/lib/mensajeError";
import { avisar, avisarFallo } from "@/stores/avisosStore";
import { useAuthStore } from "@/stores/authStore";
import { useClaudeUi } from "@/stores/claudeUiStore";
import { useGraphStore } from "@/stores/graphStore";
import { rehacerDesdeRegistro, usePanelClaude } from "@/stores/panelClaudeStore";
import { useTablero } from "@/stores/tableroStore";
import { allLeaves, useTabsStore } from "@/stores/tabsStore";
import { useVaultSessionStore } from "@/stores/vaultSessionStore";
import { useVaultStore } from "@/stores/vaultStore";

/** Dónde se abre una sesión (spec § 3.1). */
export type ModoAbrir = "aqui" | "nueva" | "lado" | "ventana";

/** La pestaña desde la que se pide (para «aquí» y «nueva»). */
export type Origen = { paneId: string; tabId: string };

/** Para sincronizar la URL del workspace (`router.replace`), como el resto de la app. */
export type Navegar = (url: string) => void;

/**
 * El vault de esta ventana. Una ventana desprendida no abre el vault (no tiene
 * índice ni watcher): lo recibe en la URL y lo anota acá.
 */
let vaultDeVentanaPropia: string | null = null;
export const fijarVaultDeVentanaPropia = (vault: string) => {
  vaultDeVentanaPropia = vault;
};
export const vaultActual = (): string | null => vaultDeVentanaPropia ?? useVaultSessionStore.getState().rutaActual;

const sincronizar = (navegar?: Navegar) => {
  if (!navegar) return;
  const nid = useTabsStore.getState().activeNotaId();
  navegar(nid ? `/workspace?note=${encodeURIComponent(nid)}` : "/workspace");
};

// ── Detección y lista ────────────────────────────────────────────────────────

/** Pregunta qué hay instalado (spec § 7). `forzar` vuelve a buscar. */
export async function detectarClaude(forzar = false): Promise<void> {
  const ui = useClaudeUi.getState();
  if (!forzar && ui.deteccion !== null && ui.deteccion !== "error") return;
  if (forzar) ui.setDeteccion(null);
  try {
    ui.setDeteccion(await panelClaude.detectar());
  } catch (e) {
    console.error("[Mycelium] no se pudo detectar Claude Code:", e);
    ui.setDeteccion("error");
  }
}

/** Lo que dio pedir la lista: cuántas sesiones, o por qué no se pudo. */
export type ResultadoLista = { ok: true; sesiones: number } | { ok: false; error: string };

/**
 * Vuelve a pedir la lista de sesiones del vault. Devuelve el resultado para
 * que el botón Recargar lo cuente (`DEF-235`); los demás llamadores lo ignoran.
 */
export async function refrescarSesiones(): Promise<ResultadoLista> {
  const vault = vaultActual();
  if (!vault) return { ok: false, error: "no hay un vault abierto" };
  try {
    const lista = await panelClaude.listar(vault);
    useClaudeUi.getState().setResumenes(lista);
    return { ok: true, sesiones: lista.length };
  } catch (e) {
    console.error("[Mycelium] no se pudo listar las sesiones de Claude:", e);
    return { ok: false, error: mensajeDeError(e) };
  }
}

/** El aviso del botón Recargar (`DEF-235`). */
export function textoListaRecargada(r: ResultadoLista): string {
  if (!r.ok) return `No se pudo leer la lista: ${r.error}`;
  return `Lista actualizada: ${r.sesiones === 1 ? "1 sesión" : `${r.sesiones} sesiones`}`;
}

/** ¿La sesión tiene proceso en esta app (según la última lista)? Ver `estaViva` de `estado.ts`. */
export function sesionViva(sesion: IdSesion): boolean {
  const ui = useClaudeUi.getState();
  const panel = usePanelClaude.getState();
  return estaViva({
    estado: panel.sesiones[sesion]?.estado,
    lanzada: ui.lanzadas[sesion] !== undefined,
    demo: panel.demos[sesion] === true,
    enLista: ui.resumenes.some((r) => r.id === sesion && r.viva),
  });
}

const rehidratadas = new Set<IdSesion>();
/** Al dejar el vault: las vistas se olvidaron y hay que volver a redibujarlas. */
export const olvidarRehidratadas = () => rehidratadas.clear();

/**
 * Se asegura de que haya una vista de la sesión para dibujar: si no la hay
 * (la pestaña se recordó al reiniciar, o se abrió una anterior), la redibuja
 * desde su registro. Si el proceso ya no existe, la marca terminada: el
 * proceso no sobrevive al reinicio (spec § 3.1).
 */
export async function asegurarVista(sesion: IdSesion): Promise<void> {
  if (esBorrador(sesion) || usePanelClaude.getState().demos[sesion]) return;
  const panel = usePanelClaude.getState();
  if (panel.sesiones[sesion] || rehidratadas.has(sesion)) return;
  rehidratadas.add(sesion);
  // Rust trae la conversación de una anterior de Claude Code desde su
  // transcripción (`DEF-215`); si ni eso se pudo leer, se dibuja vacía. Lo que
  // llega en vivo mientras tanto va después del registro (`DEF-228`).
  await rehacerDesdeRegistro(sesion, "si_falta");
  // Una pestaña recordada de una sesión que no llegó a usarse: al pedir la
  // lista, Rust la descarta (puede ser después de haber leído su registro).
  if (!usePanelClaude.getState().sesiones[sesion]?.elementos.some((e) => e.tipo === "usuario") && !sesionViva(sesion)) {
    const lista = await refrescarSesiones();
    if (lista.ok && !useClaudeUi.getState().resumenes.some((r) => r.id === sesion)) {
      olvidarSinUsar(sesion);
      return;
    }
  }
  await marcarSiTermino(sesion, !useClaudeUi.getState().resumenes.length);
}

/**
 * Una sesión que terminó sin que nadie escribiera nada no queda guardada
 * (`FUN-S-53`; la descarta Rust): sus pestañas vuelven a la pantalla de sesión
 * nueva y sale de la lista.
 */
export function olvidarSinUsar(sesion: IdSesion) {
  useTablero.getState().olvidarSesion(sesion);
  reapuntar(sesion, nuevoBorrador());
  // La URL que la nombraba la reabriría al recargar la ventana.
  if (new URLSearchParams(window.location.search).get("note") === tabIdDeSesion(sesion)) {
    sincronizar((url) => window.history.replaceState(null, "", url));
  }
  usePanelClaude.getState().olvidarCola(sesion);
  usePanelClaude.getState().olvidar(sesion);
  rehidratadas.delete(sesion);
  void refrescarSesiones();
}

/**
 * Lo que una vista rehecha desde su registro no trae: si el proceso ya no
 * existe (según la lista). El nombre ya viene en el registro: Rust le agrega
 * al final el de la sesión de Claude Code (`DEF-226`). `refrescar` vuelve a
 * pedir la lista antes: la de esta ventana puede ser vieja.
 */
export async function marcarSiTermino(sesion: IdSesion, refrescar: boolean): Promise<void> {
  if (refrescar) await refrescarSesiones();
  const v = usePanelClaude.getState().sesiones[sesion];
  if (!v) return;
  if (v.estado !== "terminada" && !sesionViva(sesion)) {
    usePanelClaude.getState().aplicar(sesion, [{ tipo: "chau", sesion, ts: Date.now(), motivo: "sin proceso" }]);
  }
}

// ── Dónde está cada sesión ───────────────────────────────────────────────────

/** Las pestañas de esta ventana que muestran esa sesión. */
export function pestanasDe(sesion: IdSesion): Origen[] {
  const tabId = tabIdDeSesion(sesion);
  return allLeaves(useTabsStore.getState().root).flatMap((l) =>
    l.tabs.filter((t) => t.notaId === tabId).map((t) => ({ paneId: l.id, tabId: t.id })),
  );
}

/** ¿Está abierta en otra pestaña que no es `aca`? */
export function abiertaEnOtra(sesion: IdSesion, aca?: Origen): Origen | null {
  return pestanasDe(sesion).find((p) => p.tabId !== aca?.tabId) ?? null;
}

/** Activa una pestaña y le da el foco a su panel. */
function activar(o: Origen) {
  const tabs = useTabsStore.getState();
  tabs.setActivePane(o.paneId);
  tabs.activateTab(o.paneId, o.tabId);
  useClaudeUi.getState().setUltimaPestana(o.tabId);
}

/** El título que se ve de una sesión (vista, lista o «Nueva sesión»). */
export function tituloDeSesion(sesion: IdSesion): string {
  return tituloElegido(
    usePanelClaude.getState().sesiones[sesion]?.titulo,
    useClaudeUi.getState().resumenes.find((r) => r.id === sesion)?.titulo,
  );
}

// ── Abrir ────────────────────────────────────────────────────────────────────

/**
 * Abre una sesión (spec § 3.1). La misma sesión no se abre dos veces: si ya
 * tiene pestaña, se enfoca esa; si está desprendida, se trae al frente su
 * ventana.
 */
export async function abrirSesion(sesion: IdSesion, modo: ModoAbrir, origen?: Origen, navegar?: Navegar) {
  const ui = useClaudeUi.getState();
  if (ui.desprendidas[sesion] || modo === "ventana") {
    const { desprender } = await import("./desprender");
    await desprender(sesion, origen);
    return;
  }
  const existente = abiertaEnOtra(sesion, origen);
  if (existente) {
    activar(existente);
    sincronizar(navegar);
    return;
  }
  void asegurarVista(sesion);
  colocar(tabIdDeSesion(sesion), modo, origen);
  sincronizar(navegar);
}

/** Pone una pestaña de Claude donde se pidió. */
function colocar(notaId: string, modo: Exclude<ModoAbrir, "ventana">, origen?: Origen) {
  const tabs = useTabsStore.getState();
  if (modo === "aqui" && origen) {
    tabs.cambiarNotaDePestana(origen.paneId, origen.tabId, notaId);
    activar(origen);
    return;
  }
  if (modo === "aqui" || !origen) {
    tabs.openNote(notaId);
  } else {
    tabs.abrirEnPestanaNueva(notaId, { foco: true, origen });
  }
  if (modo === "lado") {
    const paneId = useTabsStore.getState().activePaneId;
    // Arranca con el panel izquierdo en su tira, para dejarle el ancho a la
    // conversación (spec § 3.3).
    lado.add(notaId);
    useTabsStore.getState().splitActivePane(paneId, "right", false);
  }
  const nuevo = pestanasDe(sesionDeTab(notaId)).at(-1);
  if (nuevo) useClaudeUi.getState().setUltimaPestana(nuevo.tabId);
}

/** Pestañas abiertas «al lado» que arrancan con el panel izquierdo plegado. */
const lado = new Set<string>();
export const abiertaAlLado = (notaId: string) => lado.delete(notaId);

/** **+** / Ctrl+N: la pantalla de sesión nueva (spec § 3.1 y § 7). */
export function nuevaSesion(modo: Exclude<ModoAbrir, "ventana">, origen?: Origen, navegar?: Navegar) {
  colocar(tabIdDeSesion(nuevoBorrador()), modo, origen);
  sincronizar(navegar);
}

/** Reemplaza en todas las pestañas una sesión por otra (el borrador por la real). */
function reapuntar(de: IdSesion, a: IdSesion) {
  for (const p of pestanasDe(de)) useTabsStore.getState().cambiarNotaDePestana(p.paneId, p.tabId, tabIdDeSesion(a));
}

/**
 * Lanza Claude Code para una pestaña de sesión nueva (spec § 7, «Arrancando»).
 * El primer mensaje es un mensaje más de la cola: sale solo cuando la sesión
 * queda quieta y puede escribir, y si falla vuelve al compositor con el error
 * al pie, como cualquier otro. Con `nombre` (`FUN-S-53`), la sesión nace con
 * él y puede ir sin mensaje.
 */
export async function lanzarSesion(borrador: IdSesion, texto: string, adjuntos: string[] = [], navegar?: Navegar, nombre = "") {
  const vault = vaultActual();
  if (!vault) return;
  try {
    const titulo = nombre.trim();
    const sesion = await panelClaude.crear({ vault, ...(titulo ? { nombre: titulo } : {}) });
    const ui = useClaudeUi.getState();
    ui.marcarLanzada(sesion);
    const panel = usePanelClaude.getState();
    panel.aplicar(sesion, titulo ? [{ tipo: "titulo", sesion, ts: Date.now(), titulo }] : []);
    if (texto.trim() || adjuntos.length) panel.encolar(sesion, texto.trim(), adjuntos);
    reapuntar(borrador, sesion);
    sincronizar(navegar);
    // Creada solo con su nombre: lo que sigue es escribirle.
    if (!texto.trim() && !adjuntos.length) enfocarAlArrancar(sesion);
    void refrescarSesiones();
  } catch (e) {
    avisarFallo("iniciar la sesión de Claude")(e);
  }
}

/**
 * *Retomar* una sesión terminada o anterior (`--resume`), en su misma pestaña.
 * Claude Code continúa la misma sesión (el mismo id y la misma transcripción).
 */
export async function retomar(sesion: IdSesion) {
  const vault = vaultActual();
  if (!vault) return;
  // Primero su conversación y su título: retomar una anterior desde la lista,
  // sin haberla abierto, creaba la vista vacía con el lanzamiento y
  // `asegurarVista` ya no la redibujaba: quedaba como «Nueva sesión» y
  // desaparecía de «Anteriores» (`DEF-215`).
  await asegurarVista(sesion);
  try {
    const nueva = await panelClaude.crear({ vault, retomar: sesion });
    useClaudeUi.getState().marcarLanzada(nueva);
    if (nueva !== sesion) {
      usePanelClaude.getState().aplicar(nueva, []);
      reapuntar(sesion, nueva);
    }
    // La vista estaba «Terminada»: vuelve a esperar el saludo del adaptador (así
    // se ve «Arrancando» y, si no saluda, «Ver la terminal cruda»).
    usePanelClaude.getState().aplicarLocal(nueva, [{ tipo: "local_relanzada", sesion: nueva, ts: Date.now() }]);
    void refrescarSesiones();
  } catch (e) {
    avisarFallo("retomar la sesión de Claude")(e);
  }
}

/** Termina el proceso de la sesión. La pestaña queda, en «Terminada». */
export async function terminarSesion(sesion: IdSesion) {
  try {
    await panelClaude.terminar(sesion);
  } catch (e) {
    avisarFallo("terminar la sesión de Claude")(e);
  }
  usePanelClaude.getState().aplicar(sesion, [{ tipo: "chau", sesion, ts: Date.now(), motivo: "terminada por el usuario" }]);
  void refrescarSesiones();
}

/**
 * Renombra la sesión **de Claude Code** (`DEF-226`): el nombre nuevo se ve
 * también en `/resume` y en la terminal, y su pestaña se renombra con ella
 * (spec § 3.1). El nombre llega de Rust a todas las ventanas
 * (`EVENTO_TAURI_TITULO`) cuando Claude Code lo tiene: con la sesión viva,
 * después de que corre `/rename`.
 */
export async function renombrarSesion(sesion: IdSesion, titulo: string) {
  const limpio = titulo.trim();
  if (!limpio) return;
  try {
    await panelClaude.renombrar(sesion, limpio);
  } catch (e) {
    avisarFallo("renombrar la sesión")(e);
  }
}

/** Lo que dice la confirmación de «Borrar sesión»: exactamente qué se borra. */
export const textoBorrarSesion = (titulo: string) =>
  `¿Borrar la sesión «${titulo}»? Se borran la conversación, su tablero y su registro en Mycelium, y la sesión de Claude Code: ya no se podrá retomar.`;

/**
 * «Borrar sesión» (ya confirmado): Rust termina la sesión si está viva y borra
 * su registro, su entrada del índice, su tablero y la transcripción de Claude
 * Code (`claude_borrar_sesion`). Acá se cierran sus pestañas y se olvida lo que
 * esta ventana tenía en memoria (la vista y la cola).
 */
export async function borrarSesion(sesion: IdSesion) {
  const vault = vaultActual();
  if (!vault || esBorrador(sesion)) return;
  // Antes de borrar: que un guardado diferido del tablero no lo vuelva a escribir.
  useTablero.getState().olvidarSesion(sesion);
  try {
    await panelClaude.borrar(vault, sesion);
  } catch (e) {
    avisarFallo("borrar la sesión")(e);
    return;
  }
  const titulo = tituloDeSesion(sesion);
  const tabs = useTabsStore.getState();
  for (const o of pestanasDe(sesion)) tabs.closeTab(o.paneId, o.tabId);
  usePanelClaude.getState().olvidarCola(sesion);
  usePanelClaude.getState().olvidar(sesion);
  rehidratadas.delete(sesion);
  await refrescarSesiones();
  avisar(`Sesión «${titulo}» borrada.`);
}

/** «Ver la terminal cruda»: el PTY oculto de la sesión, abierto como una consola. */
export async function verTerminalCruda(sesion: IdSesion, navegar?: Navegar) {
  try {
    const termId = await panelClaude.terminalCruda(sesion);
    const { adjuntarConsolaExterna } = await import("@/lib/terminal");
    adjuntarConsolaExterna(termId, `${nombreDePestana(tituloDeSesion(sesion))} (terminal cruda)`);
    sincronizar(navegar);
  } catch (e) {
    avisarFallo("abrir la terminal cruda de la sesión")(e);
  }
}

/** «Iniciar sesión en la terminal» (spec § 7): una consola normal que corre `claude`. */
export async function iniciarSesionEnTerminal(navegar?: Navegar) {
  const { crearTerminal } = await import("@/lib/terminal");
  const vault = vaultActual();
  const tabId = crearTerminal(vault ? { cwd: vault } : {});
  sincronizar(navegar);
  // Se escribe cuando la shell ya está lista: el PTY arranca al mostrarse.
  setTimeout(() => {
    void import("@tauri-apps/api/core").then(({ invoke }) =>
      invoke("terminal_escribir", { id: tabId.slice("terminal:".length), datos: "claude\r" }).catch(() => undefined),
    );
  }, 1200);
}

/** «Copiar el id de la sesión». */
export async function copiarIdSesion(sesion: IdSesion) {
  try {
    await navigator.clipboard.writeText(sesion);
    avisar("Id de la sesión copiado.");
  } catch (e) {
    avisarFallo("copiar el id")(e);
  }
}

/**
 * «Exportar la sesión a una nota» (spec § 10): el resumen de la conversación,
 * el plan y las notas tocadas como `[[enlaces]]`, en una nota nueva de la raíz.
 */
export async function exportarSesion(sesion: IdSesion, navegar?: Navegar) {
  const v = usePanelClaude.getState().sesiones[sesion];
  if (!v) return;
  try {
    const titulo = `Sesión de Claude - ${v.titulo} - ${new Date().toISOString().slice(0, 10)}`.replace(/[?:*|"<>\\/]/g, "-");
    const id = await useVaultStore.getState().createNota(null, "markdown", titulo);
    await api(`/notas/${encodeURIComponent(id)}/contenido`, {
      method: "PUT",
      token: useAuthStore.getState().accessToken,
      body: { contenido: markdownDeSesion(v) },
    });
    useGraphStore.getState().markStale();
    refreshAllLiveViews();
    useTabsStore.getState().openNote(id);
    sincronizar(navegar);
    avisar(`Sesión exportada a «${id}».`);
  } catch (e) {
    avisarFallo("exportar la sesión")(e);
  }
}

/** El Markdown de la exportación. Pura. */
export function markdownDeSesion(v: VistaSesion): string {
  const enlace = (ruta: string) => `[[${ruta.replace(/\.md$/, "")}]]`;
  const tocadas = new Map<string, "leida" | "editada">();
  for (const p of todosLosPasos(v.pasos).sort((a, b) => a.inicio - b.inicio)) {
    if (!p.objeto || !/\.md$/.test(p.objeto)) continue;
    if (p.clase === "editar" || p.clase === "escribir") tocadas.set(p.objeto, "editada");
    else if (p.clase === "leer" && !tocadas.has(p.objeto)) tocadas.set(p.objeto, "leida");
  }
  const lineas: string[] = [
    "---",
    `sesion: ${v.id}`,
    `fecha: ${new Date(v.creada).toISOString().slice(0, 10)}`,
    // En una línea y entre comillas: el nombre del modelo no arma YAML.
    ...(v.modelo ? [`modelo: ${JSON.stringify(v.modelo.replace(/\s+/g, " ").trim())}`] : []),
    "tags: [sesion-claude]",
    "---",
    "",
    `# ${v.titulo}`,
    "",
    "## Conversación",
    "",
  ];
  for (const e of v.elementos) {
    if (e.tipo === "usuario") lineas.push(`**Tú:** ${e.texto}`, "");
    else if (e.tipo === "ia" && e.texto.trim()) lineas.push(`**Claude:** ${e.texto}`, "");
  }
  if (v.plan.length) {
    lineas.push("## Plan", "");
    for (const i of v.plan) lineas.push(`- [${i.estado === "hecho" ? "x" : " "}] ${i.texto}`);
    lineas.push("");
  }
  const editadas = [...tocadas].filter(([, k]) => k === "editada").map(([r]) => r);
  const leidas = [...tocadas].filter(([, k]) => k === "leida").map(([r]) => r);
  if (editadas.length) lineas.push("## Notas editadas", "", ...editadas.map((r) => `- ${enlace(r)}`), "");
  if (leidas.length) lineas.push("## Notas leídas", "", ...leidas.map((r) => `- ${enlace(r)}`), "");
  return lineas.join("\n");
}

// ── El rail y Ctrl+Shift+A ─────────────────────────────────────────────────────

/** Las pestañas de Claude de esta ventana, en orden. */
export function pestanasClaude(): (Origen & { sesion: IdSesion })[] {
  return allLeaves(useTabsStore.getState().root).flatMap((l) =>
    l.tabs.filter((t) => esTabClaude(t.notaId)).map((t) => ({ paneId: l.id, tabId: t.id, sesion: sesionDeTab(t.notaId) })),
  );
}

/**
 * Botón **Claude** del rail y Ctrl+Shift+A (spec § 3.1): enfocan la última
 * pestaña de Claude usada; si no hay ninguna, abren una con la última sesión
 * viva, o la pantalla de sesión nueva. El foco queda en el compositor.
 */
export function enfocarOAbrirClaude(navegar?: Navegar) {
  const todas = pestanasClaude();
  const ultima = useClaudeUi.getState().ultimaPestana;
  const destino = todas.find((p) => p.tabId === ultima) ?? todas[0];
  if (destino) {
    activar(destino);
  } else {
    const viva = [...useClaudeUi.getState().resumenes]
      .filter((r) => r.viva)
      .sort((a, b) => b.actualizada - a.actualizada)[0];
    if (viva) {
      void asegurarVista(viva.id);
      colocar(tabIdDeSesion(viva.id), "aqui");
    } else {
      colocar(tabIdDeSesion(nuevoBorrador()), "aqui");
    }
  }
  sincronizar(navegar);
  enfocarCompositor();
}

/** Lleva el foco al compositor de la pestaña de Claude activa, cuando se dibuje. */
export function enfocarCompositor() {
  const intentar = (n: number) => {
    const activa = useTabsStore.getState().activeNotaId();
    const raiz = activa ? document.querySelector<HTMLElement>(`[data-pestana-claude="${CSS.escape(activa)}"]`) : null;
    const campo = raiz?.querySelector<HTMLElement>("[data-nombre-sesion]") ?? raiz?.querySelector<HTMLElement>("textarea, [contenteditable='true']");
    if (campo) campo.focus();
    else if (raiz && n === 0) raiz.focus();
    else if (n > 0) requestAnimationFrame(() => intentar(n - 1));
  };
  requestAnimationFrame(() => intentar(10));
}

/**
 * Lleva el foco al compositor de una sesión recién creada cuando termina de
 * arrancar. Si mientras tanto la persona se fue a otra parte, no se lo quita.
 */
function enfocarAlArrancar(sesion: IdSesion) {
  const hasta = Date.now() + 30_000;
  const reloj = setInterval(() => {
    const raiz = document.querySelector<HTMLElement>(`[data-pestana-claude="${CSS.escape(tabIdDeSesion(sesion))}"]`);
    const foco = document.activeElement;
    // Escribiendo en otro campo; el foco en un panel o en el cuerpo no cuenta.
    const enOtraParte = !!raiz && !!foco && !raiz.contains(foco) && foco.matches("input, textarea, [contenteditable='true']");
    const campo = raiz?.querySelector<HTMLElement>("textarea");
    if (campo && !enOtraParte) campo.focus();
    if (campo || enOtraParte || Date.now() > hasta) clearInterval(reloj);
  }, 250);
}

/** Modo desarrollo: carga la sesión de ejemplo en esta pestaña. */
export function cargarSesionDeEjemplo(origen: Origen, navegar?: Navegar) {
  const sesion = `demo-${crypto.randomUUID().slice(0, 8)}`;
  usePanelClaude.getState().cargarDemo(sesion);
  useTabsStore.getState().cambiarNotaDePestana(origen.paneId, origen.tabId, tabIdDeSesion(sesion));
  sincronizar(navegar);
}
