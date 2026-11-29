import { create } from "zustand";
import { persist } from "zustand/middleware";
import { esSentinela } from "@/lib/pestanas";
import {
  empujarEnLinea,
  lineaDe,
  lineaEnPaso,
  lineaHeredada,
  type Linea,
} from "@/lib/historialPestana";
import { usePreferencesStore } from "@/stores/preferencesStore";

/**
 * Pestaña: instancia de una nota abierta en un pane (HU-25). `preview` marca
 * la pestaña efímera (estilo Obsidian/VSCode): si solo se está viendo el
 * archivo, abrir otro la reemplaza; al editarla o fijarla pasa a permanente.
 *
 * `historial`/`indice` son la línea de navegación PROPIA de la pestaña
 * (`DEF-040`): la secuencia de documentos que esa pestaña mostró y dónde está
 * parada. Son opcionales a propósito: las pestañas persistidas antes de
 * `DEF-040` no los tienen y se leen como línea de un solo elemento (ver
 * `lineaDe`), así que NO hace falta subir la versión del `persist` — subirla
 * sin `migrate` haría que zustand descartara el estado y el usuario perdiera
 * todas sus pestañas.
 */
export type Tab = {
  id: string;
  notaId: string;
  preview?: boolean;
  historial?: string[];
  indice?: number;
};

export type LeafPane = {
  id: string;
  type: "leaf";
  tabs: Tab[];
  activeTabId: string | null;
  /** HU-27: pane vinculado como preview del pane origen. */
  linkedTo: string | null;
  /** HU-27 CA4: scroll sincronizado con el origen. */
  linkedScrollSync: boolean;
  /**
   * Si este pane muestra su panel de metadatos/conexiones a la derecha
   * (`DEF-060`). Antes era **un** booleano global, así que abrirlo en un pane lo
   * abría en todos y estorbaba en los que no hacían falta.
   *
   * Vive acá y no en `panelLayoutStore` porque es estado **del pane**: así se
   * persiste con el layout, muere con el pane y `pruneEmpty` lo limpia solo, sin
   * que nadie tenga que recordar borrar entradas de un mapa.
   *
   * Es **opcional** a propósito, igual que `historial`/`indice` de una pestaña:
   * los layouts persistidos antes de esto no lo traen y se leen como cerrado,
   * así que NO hace falta subir la versión del `persist` —subirla sin `migrate`
   * haría que zustand descartara el estado y el usuario perdiera sus pestañas.
   */
  panelAbierto?: boolean;
};

export type SplitPane = {
  id: string;
  type: "split";
  direction: "row" | "column";
  children: PaneNode[];
  /** Fracciones de espacio por hijo (suman 1) — divisor arrastrable (HU-26 CA4). */
  sizes: number[];
};

export type PaneNode = LeafPane | SplitPane;

export type SplitEdge = "top" | "bottom" | "left" | "right";

const newId = () => Math.random().toString(36).slice(2, 10);

// Qué pestañas no son notas (grafo, referencias, calendario, consolas, visores de
// archivos no indexados) lo decide `lib/pestanas.ts`, que no depende de este
// store: acá solo se consulta `esSentinela` al abrir, navegar y reconciliar.

// ── Historial por pestaña (DEF-040) ───────────────────────────────
//
// `lineaDe`, `empujarEnLinea` y la herencia entre pestañas (`FUN-S-34`) viven en
// `lib/historialPestana.ts`, como funciones puras con su test.

/** Reescribe los ids de la línea (renombres/movimientos) sin perder la posición. */
function reescribirLinea(tab: Tab, map: (id: string) => string): Tab {
  if (!tab.historial) return tab;
  return { ...tab, historial: tab.historial.map(map) };
}

/**
 * Descarta de la línea las entradas que ya no son válidas (notas borradas
 * mientras el sistema estaba cerrado) y recoloca el índice sobre el documento
 * que la pestaña muestra. Si el documento actual no queda en la línea, se
 * reinicia: perder el historial es aceptable, mostrar una nota fantasma no.
 */
function filtrarLinea(tab: Tab, esValido: (notaId: string) => boolean): Tab {
  if (!tab.historial) return tab;
  const { historial, indice } = lineaDe(tab);
  const actual = historial[indice];
  const linea = historial.filter((id, i) => i === indice || esValido(id));
  const nuevoIndice = linea.indexOf(actual);
  if (nuevoIndice < 0) return { ...tab, historial: [tab.notaId], indice: 0 };
  if (linea.length === historial.length && nuevoIndice === indice) return tab;
  return { ...tab, historial: linea, indice: nuevoIndice };
}

const makeLeaf = (tabs: Tab[] = [], activeTabId: string | null = null): LeafPane => ({
  id: newId(),
  type: "leaf",
  tabs,
  activeTabId,
  linkedTo: null,
  linkedScrollSync: false,
});

type TabsState = {
  root: PaneNode;
  activePaneId: string;
  /** Historial de notas cerradas para Ctrl+Shift+T (máx 10, HU-25 CA7). */
  closedHistory: string[];
  /** Tab en drag activo (para mostrar las zonas de split). */
  dragging: { srcPaneId: string; tabId: string } | null;
  /**
   * Nota en drag DESDE el explorador (DEF-023 P2): mientras está activa, los panes
   * muestran sus zonas de drop (bordes = dividir, barra de pestañas = abrir). El
   * drop real lo resuelve el explorador leyendo `notaDropTarget` (dnd-kit no llega
   * a los panes).
   */
  draggingNota: string | null;
  /**
   * Pane/zona bajo el puntero mientras se arrastra una nota (DEF-023 P2). Lo fijan
   * las propias zonas de drop con sus `onPointerEnter`/`onPointerLeave` (los eventos
   * de puntero SÍ llegan a las zonas durante el drag de dnd-kit, a diferencia de
   * `document.elementFromPoint`, que en el WebView devuelve el ghost/editor). Al
   * soltar, el explorador lee esto para dividir (borde) o abrir (centro).
   */
  notaDropTarget: { paneId: string; edge: SplitEdge | "center" } | null;
  /**
   * Documento del explorador (DEF-023 P3) que se está arrastrando DE VUELTA al área
   * de trabajo. Mientras está activo, los panes muestran una zona para soltarlo y
   * abrirlo ahí (drag nativo, separado de `draggingNota` que va del árbol al pane).
   */
  draggingSidebarNota: string | null;

  openNote: (notaId: string) => void;
  /**
   * Abre la nota en una pestaña nueva sin robar el foco (clic con la rueda).
   * Con `paneId`, en ese panel —las flechas del historial de un panel que no es el
   * activo (`FUN-S-13`)—; sin él, en el activo.
   */
  openNoteBackground: (notaId: string, paneId?: string) => void;
  /**
   * Abre un enlace en una pestaña NUEVA (`FUN-S-34`): Ctrl+clic (con foco) o
   * clic con la rueda (`foco: false`) sobre un `[[enlace]]`. La pestaña nueva
   * hereda la línea de historial de la de origen —`origen`, o la activa del
   * pane activo—, así que «Atrás» en ella vuelve a la nota del enlace. Siempre
   * crea una pestaña, aunque la nota ya esté abierta: se la pidió explícitamente.
   */
  abrirEnPestanaNueva: (
    notaId: string,
    opciones: { foco: boolean; origen?: { paneId: string; tabId: string } },
  ) => void;
  /**
   * Clic con la rueda en una flecha del historial (`FUN-S-13`): abre en segundo
   * plano el paso `delta` de la pestaña activa del pane, en una pestaña nueva
   * que se lleva la línea entera (`FUN-S-34`).
   */
  abrirPasoAparte: (paneId: string, delta: -1 | 1) => void;
  /**
   * Lo común de abrir en segundo plano: `openNoteBackground` y las flechas del
   * historial. `linea` es la línea con la que nace la pestaña (por defecto, una
   * propia). Si el pane está vacío abre con foco; si la nota ya está abierta en
   * él y no hay `linea`, no hace nada.
   */
  abrirAparte: (notaId: string, paneId?: string, linea?: Linea) => void;
  /** Fija una pestaña de preview como permanente (al editar o doble-clic). */
  pinTab: (paneId: string, tabId: string) => void;
  /**
   * Cambia lo que muestra una pestaña sin crear otra ni tocar su historial
   * (`FUN-XL-06`): la pestaña de Claude que pasa a otra sesión («Abrir aquí»,
   * spec § 3.1) o que deja de ser un borrador cuando nace su sesión. Conserva
   * el id de la pestaña, su lugar y si estaba activa.
   */
  cambiarNotaDePestana: (paneId: string, tabId: string, notaId: string) => void;
  /**
   * Navega el historial PROPIO de la pestaña activa del pane (DEF-040):
   * `-1` atrás, `+1` adelante. Reemplaza el documento de esa pestaña; nunca
   * abre una pestaña nueva ni cambia de pane.
   */
  navegarHistorial: (paneId: string, delta: -1 | 1) => void;
  /**
   * Nota a la que llevaría atrás (`-1`) o adelante (`+1`) en la pestaña activa
   * del pane, o `null` si no hay a dónde ir (botón deshabilitado).
   */
  destinoHistorial: (paneId: string, delta: -1 | 1) => string | null;
  activateTab: (paneId: string, tabId: string) => void;
  closeTab: (paneId: string, tabId: string) => void;
  closeActiveTab: () => void;
  reopenLastClosed: () => void;
  reorderTab: (paneId: string, fromIndex: number, toIndex: number) => void;
  moveTabToPane: (srcPaneId: string, tabId: string, dstPaneId: string) => void;
  /**
   * Divide `dstPaneId` llevando la pestaña a un pane nuevo. Arrastrar MUEVE la
   * pestaña; con `duplicar`, el origen la conserva y el pane nuevo muestra una
   * copia (`FUN-S-35`).
   */
  splitWithTab: (
    srcPaneId: string,
    tabId: string,
    dstPaneId: string,
    edge: SplitEdge,
    duplicar?: boolean,
  ) => void;
  /**
   * Divide el pane abriendo la pestaña activa en un pane nuevo (menú «Dividir»).
   * Con `duplicar` (`FUN-S-35`, lo decide `seDuplicaAlDividir`) los dos lados
   * muestran el mismo archivo, como Obsidian; sin él, la pestaña se mueve.
   */
  splitActivePane: (paneId: string, edge: SplitEdge, duplicar?: boolean) => void;
  setSizes: (splitId: string, sizes: number[]) => void;
  setActivePane: (paneId: string) => void;
  linkPane: (paneId: string, sourcePaneId: string | null) => void;
  toggleLinkedScrollSync: (paneId: string) => void;
  /** Abre/cierra el panel de metadatos de UN pane (`DEF-060`). */
  togglePanelMeta: (paneId: string) => void;
  setDragging: (dragging: TabsState["dragging"]) => void;
  setDraggingNota: (notaId: string | null) => void;
  setNotaDropTarget: (target: TabsState["notaDropTarget"]) => void;
  setDraggingSidebarNota: (notaId: string | null) => void;
  /** Abre una nota como pestaña en un pane concreto (drop en su barra de pestañas). */
  openNotaInPane: (notaId: string, paneId: string) => void;
  /** Divide un pane abriendo una nota en un pane nuevo a un lado (drop en un borde). */
  splitPaneWithNota: (notaId: string, dstPaneId: string, edge: SplitEdge) => void;
  /** Nota activa del pane activo (para sincronizar la URL). */
  activeNotaId: () => string | null;
  /** Cierra las pestañas de una nota en todos los panes (al ir a papelera). */
  closeNotaEverywhere: (notaId: string) => void;
  /**
   * Reapunta las pestañas (y el historial de cerradas) de una nota a su id nuevo.
   * En modo carpeta la identidad es la ruta, así que renombrar/mover una nota
   * cambia su id: la pestaña abierta debe seguir a la nota, no quedar huérfana.
   */
  remapNota: (oldId: string, newId: string) => void;
  /**
   * Reapunta las pestañas cuyo id cuelga de una carpeta renombrada/movida
   * (prefijo `oldPrefix` → `newPrefix`): al cambiar la ruta de la carpeta cambian
   * los ids (=ruta) de todas las notas de su subárbol.
   */
  remapCarpeta: (oldPrefix: string, newPrefix: string) => void;
  /**
   * Tras restaurar el layout persistido, descarta las pestañas cuyas notas ya
   * no existen en el vault (borradas mientras estaba cerrado). Se llama una vez
   * cuando el árbol del vault termina de cargar.
   */
  /**
   * Cambia el almacén de pestañas al del vault indicado (`DEF-044`). Ver
   * `usarAlmacenDeVault`.
   */
  usarAlmacenDeVault: (clave: string | null) => Promise<void>;
  reconcileNotes: (validIds: Set<string>) => void;
  /**
   * Lo mismo que `reconcileNotes`, para las pestañas de visor (`FUN-L-11`).
   *
   * Va aparte porque su lista de rutas válidas no está en el índice —estos
   * archivos no se indexan— y llega por un comando aparte y asíncrono. Sin
   * esto quedarían pestañas fantasma: `reconcileNotes` conserva todos los
   * sentinelas, así que una pestaña de un archivo borrado desde fuera
   * sobreviviría a su archivo y fallaría al pintarse.
   */
  reconcileArchivos: (rutasValidas: Set<string>) => void;
};

// ── Helpers de árbol ──────────────────────────────────────────────

function findLeaf(node: PaneNode, paneId: string): LeafPane | null {
  if (node.type === "leaf") return node.id === paneId ? node : null;
  for (const child of node.children) {
    const found = findLeaf(child, paneId);
    if (found) return found;
  }
  return null;
}

function firstLeaf(node: PaneNode): LeafPane {
  return node.type === "leaf" ? node : firstLeaf(node.children[0]);
}

function allLeaves(node: PaneNode): LeafPane[] {
  return node.type === "leaf"
    ? [node]
    : node.children.flatMap((child) => allLeaves(child));
}

function mapTree(node: PaneNode, fn: (leaf: LeafPane) => PaneNode): PaneNode {
  if (node.type === "leaf") return fn(node);
  return { ...node, children: node.children.map((child) => mapTree(child, fn)) };
}

/**
 * Elimina panes hoja vacíos (HU-26 CA7): el espacio se redistribuye y los
 * splits con un solo hijo se aplanan. El root nunca se elimina.
 */
function pruneEmpty(node: PaneNode): PaneNode {
  if (node.type === "leaf") return node;
  const kept: PaneNode[] = [];
  const sizes: number[] = [];
  node.children.forEach((child, index) => {
    const pruned = pruneEmpty(child);
    if (pruned.type === "leaf" && pruned.tabs.length === 0) return;
    kept.push(pruned);
    sizes.push(node.sizes[index] ?? 1 / node.children.length);
  });
  if (kept.length === 0) return makeLeaf();
  if (kept.length === 1) return kept[0];
  const total = sizes.reduce((a, b) => a + b, 0);
  return { ...node, children: kept, sizes: sizes.map((s) => s / total) };
}

/**
 * ¿El pane tiene abierto su panel de metadatos? (`DEF-060`)
 *
 * Se exporta como función y no como acción porque los componentes la usan de
 * selector: `useTabsStore((s) => panelMetaAbierto(s.root, paneId))` solo
 * redibuja el pane cuyo panel cambió.
 */
export function panelMetaAbierto(root: PaneNode, paneId: string): boolean {
  return findLeaf(root, paneId)?.panelAbierto === true;
}

/** Rompe vínculos de preview hacia panes que ya no existen (HU-27 CA5). */
function cleanLinks(node: PaneNode): PaneNode {
  const ids = new Set(allLeaves(node).map((leaf) => leaf.id));
  return mapTree(node, (leaf) =>
    leaf.linkedTo !== null && !ids.has(leaf.linkedTo)
      ? { ...leaf, linkedTo: null }
      : leaf,
  );
}

const initialRoot = makeLeaf();

/**
 * Clave de `localStorage` donde viven las pestañas. Cada vault usa la suya
 * (`DEF-044`): antes había una sola y al cambiar de vault seguían abiertas las
 * pestañas del anterior, que en el vault nuevo apuntan a archivos distintos —o a
 * ninguno—. En modo carpeta el id interno es el mismo para todos los vaults, así
 * que lo que los distingue es su RUTA.
 */
const CLAVE_BASE = "micelio-tabs";
const claveDe = (vault: string | null): string =>
  vault === null ? CLAVE_BASE : `${CLAVE_BASE}:${vault}`;

export const useTabsStore = create<TabsState>()(
  persist(
    (set, get) => ({
  root: initialRoot,
  activePaneId: initialRoot.id,
  closedHistory: [],
  dragging: null,
  draggingNota: null,
  notaDropTarget: null,
  draggingSidebarNota: null,

  openNote(notaId) {
    const { root, activePaneId } = get();
    let targetLeaf = findLeaf(root, activePaneId) ?? firstLeaf(root);
    // Si el pane activo es un preview vinculado, abrir en otro pane editable
    if (targetLeaf.linkedTo !== null) {
      targetLeaf =
        allLeaves(root).find((l) => l.linkedTo === null) ?? targetLeaf;
    }
    // La pestaña activa ya muestra esta nota: no hay nada que hacer. Hace falta
    // porque la URL vuelve a llamar a `openNote` tras cada apertura y tras cada
    // paso del historial (DEF-040); sin esto, si la misma nota estuviera abierta
    // en OTRA pestaña del pane, el efecto de la URL saltaría a esa otra pestaña.
    const activo = targetLeaf.tabs.find((t) => t.id === targetLeaf.activeTabId);
    if (activo?.notaId === notaId) return;

    const existing = targetLeaf.tabs.find((t) => t.notaId === notaId);
    if (existing) {
      if (targetLeaf.activeTabId === existing.id) return;
      set({
        root: mapTree(root, (leaf) =>
          leaf.id === targetLeaf.id ? { ...leaf, activeTabId: existing.id } : leaf,
        ),
        activePaneId: targetLeaf.id,
      });
      return;
    }

    // Pestañas de preview (estilo Obsidian): si la pestaña activa solo se está
    // viendo (preview) y el grafo no, se reemplaza en vez de abrir una nueva.
    // Las terminales (FUN-L-07) tampoco son preview: reemplazarlas mataría la sesión.
    // `Boolean(...)` a propósito: `preview` se compara con `=== true` más abajo,
    // así que tiene que ser un booleano de verdad y no el valor de la preferencia.
    const previewEnabled = usePreferencesStore.getState().prefs.previewTabs === true;
    const isPreview = !esSentinela(notaId) && previewEnabled;
    const activeTab = targetLeaf.tabs.find((t) => t.id === targetLeaf.activeTabId);
    const replace =
      previewEnabled && activeTab?.preview === true && !esSentinela(activeTab.notaId);

    // Historial propio de la pestaña (DEF-040): al reemplazar una pestaña de
    // preview, la nueva HEREDA su línea con el documento saliente al final —
    // es lo que hace que "atrás" devuelva lo que esa pestaña mostraba antes.
    // El grafo y las terminales arrancan línea propia: nunca deben poder
    // "volver" a una nota (y volver desde una terminal mataría su sesión).
    const linea =
      replace && !esSentinela(notaId)
        ? empujarEnLinea(activeTab!, notaId)
        : { historial: [notaId], indice: 0 };

    // Id nuevo siempre (el editor se monta por instancia de pestaña): al
    // reemplazar, ocupa el lugar de la pestaña de preview sin arrastrar estado.
    const newTab: Tab = { id: newId(), notaId, preview: isPreview, ...linea };
    set({
      root: mapTree(root, (leaf) =>
        leaf.id === targetLeaf.id
          ? {
              ...leaf,
              tabs: replace
                ? leaf.tabs.map((t) => (t.id === activeTab!.id ? newTab : t))
                : [...leaf.tabs, newTab],
              activeTabId: newTab.id,
            }
          : leaf,
      ),
      activePaneId: targetLeaf.id,
    });
  },

  openNoteBackground(notaId, paneId) {
    get().abrirAparte(notaId, paneId);
  },

  abrirEnPestanaNueva(notaId, { foco, origen }) {
    const { root, activePaneId } = get();
    const paneOrigen = findLeaf(root, origen?.paneId ?? activePaneId) ?? firstLeaf(root);
    const tabOrigen = paneOrigen.tabs.find((t) => t.id === (origen?.tabId ?? paneOrigen.activeTabId));
    // Un pane de preview vinculado no recibe pestañas nuevas (igual que `openNote`).
    const destino =
      paneOrigen.linkedTo === null
        ? paneOrigen
        : allLeaves(root).find((l) => l.linkedTo === null) ?? paneOrigen;
    const newTab: Tab = {
      id: newId(),
      notaId,
      preview: false,
      ...lineaHeredada(tabOrigen, notaId, (id) => !esSentinela(id)),
    };
    set({
      root: mapTree(root, (leaf) => {
        if (leaf.id !== destino.id) return leaf;
        // Al lado de la pestaña de origen, como un navegador; si el origen está
        // en otro pane, al final.
        const i = tabOrigen ? leaf.tabs.findIndex((t) => t.id === tabOrigen.id) : -1;
        const tabs =
          i >= 0
            ? [...leaf.tabs.slice(0, i + 1), newTab, ...leaf.tabs.slice(i + 1)]
            : [...leaf.tabs, newTab];
        return { ...leaf, tabs, activeTabId: foco || leaf.activeTabId === null ? newTab.id : leaf.activeTabId };
      }),
      ...(foco ? { activePaneId: destino.id } : {}),
    });
  },

  abrirPasoAparte(paneId, delta) {
    const leaf = findLeaf(get().root, paneId);
    const tab = leaf?.tabs.find((t) => t.id === leaf.activeTabId);
    if (!tab) return;
    const linea = lineaEnPaso(tab, delta);
    if (!linea) return;
    get().abrirAparte(linea.historial[linea.indice], paneId, linea);
  },

  abrirAparte(notaId, paneId, linea) {
    const { root, activePaneId } = get();
    let targetLeaf = findLeaf(root, paneId ?? activePaneId) ?? firstLeaf(root);
    if (targetLeaf.linkedTo !== null) {
      targetLeaf = allLeaves(root).find((l) => l.linkedTo === null) ?? targetLeaf;
    }
    // Si no hay ningún archivo visible, abrir normal (con foco).
    if (targetLeaf.activeTabId === null || targetLeaf.tabs.length === 0) {
      get().openNote(notaId);
      return;
    }
    // Si ya está abierta, no robar el foco ni duplicar. Salvo con `linea` (la
    // rueda en una flecha, `FUN-S-34`): esa pestaña lleva un historial que la
    // otra no tiene, y no hacer nada parecería un clic perdido.
    if (!linea && targetLeaf.tabs.some((t) => t.notaId === notaId)) return;

    // Pestaña permanente en segundo plano: se conserva el foco actual. Con
    // `linea` (las flechas del historial, `FUN-S-34`) se lleva esa línea; si no,
    // arranca una propia: abrir desde el explorador no viene de ninguna nota.
    const newTab: Tab = {
      id: newId(),
      notaId,
      preview: false,
      ...(linea ?? { historial: [notaId], indice: 0 }),
    };
    set({
      root: mapTree(root, (leaf) =>
        leaf.id === targetLeaf.id ? { ...leaf, tabs: [...leaf.tabs, newTab] } : leaf,
      ),
    });
  },

  pinTab(paneId, tabId) {
    const leaf = findLeaf(get().root, paneId);
    const tab = leaf?.tabs.find((t) => t.id === tabId);
    if (!tab || !tab.preview) return; // ya es permanente: nada que hacer
    set({
      root: mapTree(get().root, (l) =>
        l.id === paneId
          ? { ...l, tabs: l.tabs.map((t) => (t.id === tabId ? { ...t, preview: false } : t)) }
          : l,
      ),
    });
  },

  cambiarNotaDePestana(paneId, tabId, notaId) {
    const leaf = findLeaf(get().root, paneId);
    if (!leaf?.tabs.some((t) => t.id === tabId)) return;
    set({
      root: mapTree(get().root, (l) =>
        l.id === paneId
          ? {
              ...l,
              tabs: l.tabs.map((t) =>
                t.id === tabId ? { ...t, notaId, preview: false, historial: [notaId], indice: 0 } : t,
              ),
            }
          : l,
      ),
    });
  },

  destinoHistorial(paneId, delta) {
    const leaf = findLeaf(get().root, paneId);
    const tab = leaf?.tabs.find((t) => t.id === leaf.activeTabId);
    if (!tab) return null;
    const { historial, indice } = lineaDe(tab);
    const destino = indice + delta;
    return destino >= 0 && destino < historial.length ? historial[destino] : null;
  },

  navegarHistorial(paneId, delta) {
    const leaf = findLeaf(get().root, paneId);
    const tab = leaf?.tabs.find((t) => t.id === leaf.activeTabId);
    if (!leaf || !tab) return;
    const { historial, indice } = lineaDe(tab);
    const destino = indice + delta;
    if (destino < 0 || destino >= historial.length) return;

    // Id nuevo, mismo criterio que `openNote`: el editor se monta por instancia
    // de pestaña, así que cambiar el documento sin cambiar el id le dejaría el
    // contenido de la nota anterior (el caché de instancias va por id).
    const nuevo: Tab = {
      id: newId(),
      notaId: historial[destino],
      preview: tab.preview,
      historial,
      indice: destino,
    };
    set({
      root: mapTree(get().root, (l) =>
        l.id === paneId
          ? {
              ...l,
              tabs: l.tabs.map((t) => (t.id === tab.id ? nuevo : t)),
              activeTabId: nuevo.id,
            }
          : l,
      ),
    });
  },

  activateTab(paneId, tabId) {
    set({
      root: mapTree(get().root, (leaf) =>
        leaf.id === paneId ? { ...leaf, activeTabId: tabId } : leaf,
      ),
      activePaneId: paneId,
    });
  },

  closeTab(paneId, tabId) {
    const leaf = findLeaf(get().root, paneId);
    const closed = leaf?.tabs.find((t) => t.id === tabId);
    if (!leaf || !closed) return;

    const remaining = leaf.tabs.filter((t) => t.id !== tabId);
    const closedIndex = leaf.tabs.findIndex((t) => t.id === tabId);
    const nextActive =
      leaf.activeTabId === tabId
        ? remaining[Math.min(closedIndex, remaining.length - 1)]?.id ?? null
        : leaf.activeTabId;

    let root = mapTree(get().root, (l) =>
      l.id === paneId ? { ...l, tabs: remaining, activeTabId: nextActive } : l,
    );
    root = cleanLinks(pruneEmpty(root));

    const activeStillExists = findLeaf(root, get().activePaneId) !== null;
    set({
      root,
      activePaneId: activeStillExists ? get().activePaneId : firstLeaf(root).id,
      closedHistory: [closed.notaId, ...get().closedHistory].slice(0, 10),
    });
  },

  closeActiveTab() {
    const { activePaneId, root } = get();
    const leaf = findLeaf(root, activePaneId);
    if (leaf?.activeTabId) get().closeTab(activePaneId, leaf.activeTabId);
  },

  reopenLastClosed() {
    const [last, ...rest] = get().closedHistory;
    if (!last) return;
    set({ closedHistory: rest });
    get().openNote(last);
  },

  reorderTab(paneId, fromIndex, toIndex) {
    set({
      root: mapTree(get().root, (leaf) => {
        if (leaf.id !== paneId) return leaf;
        const tabs = [...leaf.tabs];
        const [moved] = tabs.splice(fromIndex, 1);
        tabs.splice(toIndex, 0, moved);
        return { ...leaf, tabs };
      }),
    });
  },

  moveTabToPane(srcPaneId, tabId, dstPaneId) {
    if (srcPaneId === dstPaneId) return;
    const src = findLeaf(get().root, srcPaneId);
    const tab = src?.tabs.find((t) => t.id === tabId);
    if (!tab) return;

    let root = mapTree(get().root, (leaf) => {
      if (leaf.id === srcPaneId) {
        const tabs = leaf.tabs.filter((t) => t.id !== tabId);
        return {
          ...leaf,
          tabs,
          activeTabId:
            leaf.activeTabId === tabId ? tabs[0]?.id ?? null : leaf.activeTabId,
        };
      }
      if (leaf.id === dstPaneId) {
        const existing = leaf.tabs.find((t) => t.notaId === tab.notaId);
        if (existing) return { ...leaf, activeTabId: existing.id };
        return { ...leaf, tabs: [...leaf.tabs, tab], activeTabId: tab.id };
      }
      return leaf;
    });
    root = cleanLinks(pruneEmpty(root));
    set({ root, activePaneId: dstPaneId });
  },

  splitWithTab(srcPaneId, tabId, dstPaneId, edge, duplicar = false) {
    const src = findLeaf(get().root, srcPaneId);
    const tab = src?.tabs.find((t) => t.id === tabId);
    if (!tab) return;

    // Si es la única pestaña y se divide sobre su propio pane, se DUPLICA la
    // nota en el nuevo pane (si se moviera, el origen quedaría vacío y el split
    // se aplanaría). Así "dividir" con una sola pestaña funciona como Obsidian.
    // Al duplicar se copia la pestaña entera (incluidos `preview` y su línea de
    // historial): antes se creaba `{id, notaId}` y la copia perdía el flag de
    // preview, así que el pane nuevo arrancaba con una pestaña permanente.
    // Con `duplicar` (el menú «Dividir», `FUN-S-35`) se duplica siempre que se
    // divida el propio pane: el origen conserva su pestaña.
    const duplicate = srcPaneId === dstPaneId && (duplicar || src!.tabs.length === 1);
    const newTab: Tab = duplicate ? { ...tab, id: newId() } : tab;
    const newLeaf = makeLeaf([newTab], newTab.id);
    const direction: SplitPane["direction"] =
      edge === "left" || edge === "right" ? "row" : "column";
    const before = edge === "left" || edge === "top";

    function insert(node: PaneNode): PaneNode {
      if (node.type === "leaf") {
        // Quitar el tab del pane origen (salvo cuando se duplica)
        let leaf = node;
        if (!duplicate && leaf.id === srcPaneId) {
          const tabs = leaf.tabs.filter((t) => t.id !== tabId);
          leaf = {
            ...leaf,
            tabs,
            activeTabId:
              leaf.activeTabId === tabId ? tabs[0]?.id ?? null : leaf.activeTabId,
          };
        }
        if (leaf.id !== dstPaneId) return leaf;
        const split: SplitPane = {
          id: newId(),
          type: "split",
          direction,
          children: before ? [newLeaf, leaf] : [leaf, newLeaf],
          sizes: [0.5, 0.5],
        };
        return split;
      }
      return { ...node, children: node.children.map(insert) };
    }

    const root = cleanLinks(pruneEmpty(insert(get().root)));
    set({ root, activePaneId: newLeaf.id, dragging: null });
  },

  splitActivePane(paneId, edge, duplicar = false) {
    const leaf = findLeaf(get().root, paneId);
    if (leaf?.activeTabId) get().splitWithTab(paneId, leaf.activeTabId, paneId, edge, duplicar);
  },

  setSizes(splitId, sizes) {
    function update(node: PaneNode): PaneNode {
      if (node.type === "leaf") return node;
      if (node.id === splitId) return { ...node, sizes };
      return { ...node, children: node.children.map(update) };
    }
    set({ root: update(get().root) });
  },

  setActivePane(paneId) {
    set({ activePaneId: paneId });
  },

  linkPane(paneId, sourcePaneId) {
    set({
      root: mapTree(get().root, (leaf) =>
        leaf.id === paneId ? { ...leaf, linkedTo: sourcePaneId } : leaf,
      ),
    });
  },

  toggleLinkedScrollSync(paneId) {
    set({
      root: mapTree(get().root, (leaf) =>
        leaf.id === paneId
          ? { ...leaf, linkedScrollSync: !leaf.linkedScrollSync }
          : leaf,
      ),
    });
  },

  togglePanelMeta(paneId) {
    set({
      root: mapTree(get().root, (leaf) =>
        leaf.id === paneId ? { ...leaf, panelAbierto: !leaf.panelAbierto } : leaf,
      ),
    });
  },

  setDragging(dragging) {
    set({ dragging });
  },

  setDraggingNota(notaId) {
    set({ draggingNota: notaId });
  },

  setNotaDropTarget(target) {
    set({ notaDropTarget: target });
  },

  setDraggingSidebarNota(notaId) {
    set({ draggingSidebarNota: notaId });
  },

  openNotaInPane(notaId, paneId) {
    const { root } = get();
    const target = findLeaf(root, paneId);
    if (!target) return;
    const existing = target.tabs.find((t) => t.notaId === notaId);
    // Pestaña permanente (arrastrar es una acción deliberada, no un preview).
    const newTab: Tab =
      existing ?? { id: newId(), notaId, preview: false, historial: [notaId], indice: 0 };
    set({
      root: mapTree(root, (leaf) =>
        leaf.id === paneId
          ? {
              ...leaf,
              tabs: existing ? leaf.tabs : [...leaf.tabs, newTab],
              activeTabId: newTab.id,
            }
          : leaf,
      ),
      activePaneId: paneId,
      draggingNota: null,
    });
  },

  splitPaneWithNota(notaId, dstPaneId, edge) {
    const newTab: Tab = { id: newId(), notaId, preview: false, historial: [notaId], indice: 0 };
    const newLeaf = makeLeaf([newTab], newTab.id);
    const direction: SplitPane["direction"] =
      edge === "left" || edge === "right" ? "row" : "column";
    const before = edge === "left" || edge === "top";

    function insert(node: PaneNode): PaneNode {
      if (node.type === "leaf") {
        if (node.id !== dstPaneId) return node;
        const split: SplitPane = {
          id: newId(),
          type: "split",
          direction,
          children: before ? [newLeaf, node] : [node, newLeaf],
          sizes: [0.5, 0.5],
        };
        return split;
      }
      return { ...node, children: node.children.map(insert) };
    }

    const root = cleanLinks(pruneEmpty(insert(get().root)));
    set({ root, activePaneId: newLeaf.id, draggingNota: null });
  },

  activeNotaId() {
    const leaf = findLeaf(get().root, get().activePaneId);
    if (!leaf || !leaf.activeTabId) return null;
    return leaf.tabs.find((t) => t.id === leaf.activeTabId)?.notaId ?? null;
  },

  closeNotaEverywhere(notaId) {
    // La nota se fue a la papelera: además de cerrar sus pestañas hay que
    // sacarla de las líneas de historial, o "atrás" la resucitaría (DEF-040).
    const vigente = (id: string) => id !== notaId;
    let root = mapTree(get().root, (leaf) => {
      const tabs = leaf.tabs
        .filter((t) => t.notaId !== notaId)
        .map((t) => filtrarLinea(t, vigente));
      if (tabs.length === leaf.tabs.length && tabs.every((t, i) => t === leaf.tabs[i])) {
        return leaf;
      }
      const activeStill = tabs.some((t) => t.id === leaf.activeTabId);
      return {
        ...leaf,
        tabs,
        activeTabId: activeStill ? leaf.activeTabId : tabs[0]?.id ?? null,
      };
    });
    root = cleanLinks(pruneEmpty(root));
    const activeStillExists = findLeaf(root, get().activePaneId) !== null;
    set({
      root,
      activePaneId: activeStillExists ? get().activePaneId : firstLeaf(root).id,
    });
  },

  remapNota(oldId, newId) {
    if (oldId === newId) return;
    const map = (id: string) => (id === oldId ? newId : id);
    set({
      root: mapTree(get().root, (leaf) => ({
        ...leaf,
        tabs: leaf.tabs.map((t) =>
          reescribirLinea(t.notaId === oldId ? { ...t, notaId: newId } : t, map),
        ),
      })),
      closedHistory: get().closedHistory.map(map),
    });
  },

  remapCarpeta(oldPrefix, newPrefix) {
    if (oldPrefix === newPrefix) return;
    const map = (id: string) =>
      id === oldPrefix
        ? newPrefix
        : id.startsWith(`${oldPrefix}/`)
          ? newPrefix + id.slice(oldPrefix.length)
          : id;
    set({
      root: mapTree(get().root, (leaf) => ({
        ...leaf,
        tabs: leaf.tabs.map((t) => reescribirLinea({ ...t, notaId: map(t.notaId) }, map)),
      })),
      closedHistory: get().closedHistory.map(map),
    });
  },

  /**
   * Apunta el `persist` al almacén del vault indicado y carga sus pestañas.
   *
   * El orden es lo delicado y no es intercambiable:
   *
   * 1. **Leer primero** lo guardado para la clave nueva.
   * 2. Reapuntar el `persist` a esa clave.
   * 3. Rehidratar si había algo; si no, dejar un layout limpio.
   *
   * Resetear antes de reapuntar escribiría el layout vacío **en la clave del
   * vault que se está cerrando**, y le borraría sus pestañas. Y rehidratar
   * después de un reset escribiría el vacío en la clave nueva antes de poder
   * leerla, con el mismo resultado sobre el vault al que se entra.
   */
  async usarAlmacenDeVault(clave) {
    const nombre = claveDe(clave);
    const persist = useTabsStore.persist;
    if (persist.getOptions().name === nombre) return;

    let guardado: unknown = null;
    try {
      guardado = (await persist.getOptions().storage?.getItem(nombre)) ?? null;
    } catch {
      // Un almacén ilegible no puede impedir abrir el vault: se arranca limpio.
    }

    persist.setOptions({ name: nombre });
    if (guardado !== null) {
      await persist.rehydrate();
      return;
    }
    const root = makeLeaf();
    set({ root, activePaneId: root.id, closedHistory: [], dragging: null });
  },

  reconcileNotes(validIds) {
    // El grafo y las terminales (FUN-L-07) no son notas del vault: no se descartan
    // aquí (la restauración/limpieza de terminales la gestiona lib/terminal.ts).
    const keep = (notaId: string) => esSentinela(notaId) || validIds.has(notaId);
    let changed = false;
    let root = mapTree(get().root, (leaf) => {
      // Las líneas de historial también se depuran: pueden nombrar notas
      // borradas mientras el sistema estaba cerrado (DEF-040).
      const tabs = leaf.tabs
        .filter((t) => keep(t.notaId))
        .map((t) => filtrarLinea(t, keep));
      const igual =
        tabs.length === leaf.tabs.length && tabs.every((t, i) => t === leaf.tabs[i]);
      if (igual) return leaf;
      changed = true;
      const activeStill = tabs.some((t) => t.id === leaf.activeTabId);
      return { ...leaf, tabs, activeTabId: activeStill ? leaf.activeTabId : tabs[0]?.id ?? null };
    });
    const closedHistory = get().closedHistory.filter((id) => validIds.has(id));
    if (!changed && closedHistory.length === get().closedHistory.length) return;
    root = cleanLinks(pruneEmpty(root));
    const activeStillExists = findLeaf(root, get().activePaneId) !== null;
    set({
      root,
      activePaneId: activeStillExists ? get().activePaneId : firstLeaf(root).id,
      closedHistory,
    });
  },

  reconcileArchivos(rutasValidas) {
    // Solo se juzgan las pestañas de visor: cualquier otro id —notas, grafo,
    // terminales— ya lo resolvió (o lo resuelve) quien corresponda.
    const keep = (notaId: string) =>
      !notaId.startsWith("archivo:") || rutasValidas.has(notaId.slice("archivo:".length));
    let changed = false;
    let root = mapTree(get().root, (leaf) => {
      const tabs = leaf.tabs.filter((t) => keep(t.notaId)).map((t) => filtrarLinea(t, keep));
      const igual =
        tabs.length === leaf.tabs.length && tabs.every((t, i) => t === leaf.tabs[i]);
      if (igual) return leaf;
      changed = true;
      const activeStill = tabs.some((t) => t.id === leaf.activeTabId);
      return { ...leaf, tabs, activeTabId: activeStill ? leaf.activeTabId : tabs[0]?.id ?? null };
    });
    const closedHistory = get().closedHistory.filter(keep);
    if (!changed && closedHistory.length === get().closedHistory.length) return;
    root = cleanLinks(pruneEmpty(root));
    const activeStillExists = findLeaf(root, get().activePaneId) !== null;
    set({
      root,
      activePaneId: activeStillExists ? get().activePaneId : firstLeaf(root).id,
      closedHistory,
    });
  },
    }),
    {
      name: "micelio-tabs",
      version: 1,
      // No persistir el estado transitorio de arrastre.
      partialize: (state) => ({
        root: state.root,
        activePaneId: state.activePaneId,
        closedHistory: state.closedHistory,
      }),
    },
  ),
);

export { allLeaves, findLeaf };
