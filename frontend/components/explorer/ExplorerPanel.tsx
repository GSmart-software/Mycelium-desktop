"use client";

import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  ChevronDown,
  ChevronRight,
  FilePlus,
  Folder,
  FolderPlus,
  RefreshCw,
  Upload,
} from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ICONO_OTRO_ARCHIVO, ICONO_POR_TIPO } from "@/lib/iconosDeTipo";
import { duplicarOtro, nombreSinExtension } from "@/lib/accionesOtroArchivo";
import { revelarEnSistema } from "@/lib/db/vaultFs";
import { opcionDe, tituloConDetalle } from "@/lib/comandos/nuevo";
// La extensión que se lee en cada fila (`FUN-S-03`) sale del mismo mapa que usa
// `extDeTipo` para nombrar el archivo en disco: eran dos copias, y agregar
// `.drawio` tocó solo una —el diagrama se creaba bien y se listaba sin extensión.
import { EXTENSION_POR_TIPO } from "@/lib/extensionesDeTipo";
import { exportNoteMd, exportNotePdfActive } from "@/lib/export";
import { listarOtrosArchivos, tabIdDeArchivo, type OtroArchivo } from "@/lib/otrosArchivos";
import {
  MIME_RUTA_VAULT,
  consolaEnPunto,
  escribirRutasEnConsola,
  rutaDeVault,
  useConsolaDestino,
} from "@/lib/consolaSoltar";
import { alSoltarEnClaude, claudeEnPunto, useClaudeDestino } from "@/lib/ia/sesion/soltar";
import { useShallow } from "zustand/react/shallow";
import { collectFromDataTransfer } from "@/lib/import";
import { useAuthStore } from "@/stores/authStore";
import { useImportStore } from "@/stores/importStore";
import { useTableroDestino, tableroEnPunto } from "@/lib/tableroSoltar";
import { useTablero } from "@/stores/tableroStore";
import { allLeaves, useTabsStore } from "@/stores/tabsStore";
import { avisar, avisarFallo } from "@/stores/avisosStore";
import { refrescarVault } from "@/lib/vaultWatch";
import {
  useVaultStore,
  type NotaTipo,
  type TreeCarpeta,
  type TreeNota,
} from "@/stores/vaultStore";
import { comandosExplorador } from "@/lib/comandos/comandosExplorador";
import { useRegistrarComandos } from "@/lib/comandos/useComandos";
import { MenuNuevo, type ItemNuevo } from "./MenuNuevo";
import { SeccionBandeja } from "./SeccionBandeja";
import { RenameInput, useAccionesArchivo, type RenameState, type RowRenameProps } from "./useAccionesArchivo";
import { RUTA_BANDEJA_DEFECTO, esRutaBandeja, normalizarRutaBandeja } from "@/lib/bandeja";
import { usePreferencesStore } from "@/stores/preferencesStore";
import styles from "./ExplorerPanel.module.css";
import { soltarFoco } from "@/lib/editor/tituloPendiente";

/**
 * DEF-023 P2: pane y zona (borde = dividir / centro = abrir) bajo un punto de
 * pantalla, por geometría de los cuerpos de pane (`[data-pane-id]`). Se usa el
 * punto REAL del puntero (no `elementFromPoint`, que en el WebView de Tauri
 * devuelve el ghost). `null` si el punto no cae en ningún pane.
 */
function paneObjetivoEnPunto(
  x: number,
  y: number,
): { paneId: string; edge: "top" | "bottom" | "left" | "right" | "center" } | null {
  const UMBRAL = 56; // px desde el borde para dividir; más adentro = centro
  for (const el of document.querySelectorAll<HTMLElement>("[data-pane-id]")) {
    const r = el.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    const d = { top: y - r.top, bottom: r.bottom - y, left: x - r.left, right: r.right - x };
    const min = Math.min(d.top, d.bottom, d.left, d.right);
    const edge =
      min > UMBRAL
        ? "center"
        : min === d.top
          ? "top"
          : min === d.bottom
            ? "bottom"
            : min === d.left
              ? "left"
              : "right";
    return { paneId: el.dataset.paneId!, edge };
  }
  return null;
}

/**
 * `FUN-S-43`: la consola en la que soltar escribe la ruta. Sobre el CENTRO de
 * un pane con una consola, o sobre una consola fuera de los panes (anclada en
 * el visor del explorador); en los bordes de un pane el arrastre sigue
 * dividiéndolo, como con cualquier otra pestaña.
 */
function consolaObjetivoEnPunto(x: number, y: number): string | null {
  const pane = paneObjetivoEnPunto(x, y);
  if (pane && pane.edge !== "center") return null;
  return consolaEnPunto(x, y);
}

/**
 * Colisión para el arrastre interno: como la zona de cada carpeta cubre también
 * su contenido, varias zonas anidadas (y la raíz) se solapan bajo el puntero.
 * Gana la MÁS PEQUEÑA, que es la carpeta más profunda; la raíz (la mayor) solo
 * si el puntero no está dentro de ninguna carpeta. Así, soltar en el hueco de
 * una carpeta deja el archivo DENTRO de ella y no en la raíz.
 *
 * DEF-023 P2: si el PUNTERO está sobre un pane del área de trabajo, no colisiona
 * con ninguna carpeta (devuelve []), para que soltar ahí solo abra/divida y NO
 * mueva el archivo en el explorador (la decisión sigue al puntero, no al ghost).
 */
const dropMasProfundo: CollisionDetection = (args) => {
  const p = args.pointerCoordinates;
  if (p && paneObjetivoEnPunto(p.x, p.y)) return [];
  // `FUN-S-43`: sobre una consola (también la anclada en el visor del
  // explorador, que no es un pane) soltar escribe la ruta: no se mueve nada.
  if (p && consolaEnPunto(p.x, p.y)) return [];
  // `FUN-XL-06`: sobre el compositor del panel de Claude, soltar adjunta la nota.
  if (p && claudeEnPunto(p.x, p.y)) return [];
  const dentro = pointerWithin(args);
  if (dentro.length === 0) return rectIntersection(args);
  const area = (id: string | number) => {
    const r = args.droppableRects.get(id);
    return r ? r.width * r.height : Number.POSITIVE_INFINITY;
  };
  return [...dentro].sort((a, b) => area(a.id) - area(b.id));
};

/** El elemento seleccionado del árbol, con su dato (`FUN-XL-04`, Parte 4). */
type SeleccionArbol =
  | { tipo: "nota"; nota: TreeNota }
  | { tipo: "carpeta"; carpeta: TreeCarpeta }
  | { tipo: "otro"; otro: OtroArchivo };

/** Lo que el explorador hace con el elemento seleccionado (los comandos lo llaman por ref). */
type AccionesArbol = {
  seleccion: () => SeleccionArbol | null;
  hayCarpetaEnDisco: () => boolean;
} & Record<
  | "renombrar"
  | "mover"
  | "duplicar"
  | "copiarEnlace"
  | "abrirAlLado"
  | "exportarMd"
  | "exportarPdf"
  | "mostrarEnSistema"
  | "eliminar",
  (sel: SeleccionArbol) => void
>;

/**
 * Explorer del vault (HU-22/23/24): árbol de carpetas anidadas y notas,
 * menú contextual, rename inline, drag & drop y deshacer con Ctrl+Z.
 */

// Alias de los íconos de «crear»: JSX necesita un identificador con mayúscula.
// Salen del mismo mapa que el árbol y las pestañas, para que el botón que crea
// una tabla lleve el ícono con el que esa tabla se va a ver después.
const IconoDibujo = ICONO_POR_TIPO.excalidraw;
const IconoBase = ICONO_POR_TIPO.base;
const IconoCanvas = ICONO_POR_TIPO.canvas;
const IconoDiagrama = ICONO_POR_TIPO.drawio;

export function ExplorerPanel() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const activeNoteId = searchParams.get("note");

  const vaults = useAuthStore((s) => s.vaults);
  // El menú contextual y sus acciones, compartidos con los resultados de la
  // búsqueda (`DEF-185`). `rutaVault` (null mientras no hay vault) habilita
  // "Mostrar en el explorador", que abre la carpeta en el sistema.
  const archivo = useAccionesArchivo();
  const {
    rutaVault,
    renaming,
    setRenaming,
    openNota,
    abrirOtro,
    abrirAlLado,
    copiarEnlace,
    crearYAbrir,
    crearCarpeta,
    moverNota,
    moverCarpeta,
    moverOtroArchivo,
    pedirMoverOtro,
    pedirMoverNota,
    pedirMoverCarpeta,
    eliminarNota,
    eliminarCarpeta,
    eliminarOtroArchivo,
    commitRename,
  } = archivo;
  // Todo el store menos lo que este panel no mira (`FUN-M-38`): suscrito al
  // store entero, cualquier `set` ajeno —cargar la papelera, por ejemplo—
  // volvía a dibujar el árbol completo. `useShallow` compara campo a campo.
  const store = useVaultStore(
    useShallow(({ papelera: _papelera, vaultId: _vaultId, otros: _otros, ...resto }) => resto),
  );
  // Los archivos que no se indexan, del mismo recorrido que las notas: los deja
  // el indexador en el store (apertura y watcher), no una lectura propia.
  const otros = useVaultStore((s) => s.otros);
  // «Refrescar» en curso (`FUN-M-42`): el ícono gira y otro clic no encola otra.
  const [refrescando, setRefrescando] = useState(false);
  // Destino de un arrastre de archivos DESDE el SO (DEF-036/036b): id de la
  // carpeta bajo el cursor, `null` = raíz, `undefined` = no hay arrastre.
  const [osDropTarget, setOsDropTarget] = useState<string | null | undefined>(undefined);
  const [archivosCollapsed, setArchivosCollapsed] = useState(
    () => typeof window !== "undefined" && localStorage.getItem("mic-sec-archivos") === "1",
  );
  const toggleArchivos = () =>
    setArchivosCollapsed((v) => {
      const next = !v;
      localStorage.setItem("mic-sec-archivos", next ? "1" : "0");
      return next;
    });
  // El árbol de «Archivos»: una sola parada de Tab y navegación con flechas.
  const arbolRef = useRef<HTMLDivElement | null>(null);
  const { onFocusFila, ultimaFilaRef } = useFocoItineranteArbol(arbolRef);
  // Al terminar un renombrado (F2 o doble clic), el foco vuelve al árbol: el
  // campo desaparece y, sin esto, caía al <body> y el teclado tenía que
  // empezar de nuevo desde arriba. Se busca la fila por su id de antes (sirve
  // si se canceló); renombrada, el id —que es la ruta— ya cambió, y se usa la
  // parada del árbol.
  const renombradoAnteriorRef = useRef<RenameState>(null);
  useEffect(() => {
    const antes = renombradoAnteriorRef.current;
    renombradoAnteriorRef.current = renaming;
    if (!antes || renaming) return;
    const cuadro = requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const arbol = arbolRef.current;
      const fila =
        arbol?.querySelector<HTMLElement>(`[data-arbol-id="${antes.type}:${CSS.escape(antes.id)}"]`) ??
        arbol?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]');
      fila?.focus();
    });
    return () => cancelAnimationFrame(cuadro);
  }, [renaming]);

  const vaultId = vaults[0]?.id;

  // El archivo abierto, para el elemento seleccionado de los comandos.
  const activoRef = useRef(activeNoteId);
  activoRef.current = activeNoteId;

  // Las acciones del menú del explorador como comandos de la paleta, mientras
  // el explorador está montado (`FUN-XL-04`, Parte 4). La lista se arma una
  // vez y lee las acciones del último render por ref (`accionesRef`, que se
  // llena más abajo, cuando las acciones ya están definidas).
  const accionesRef = useRef<AccionesArbol | null>(null);
  const comandosDelExplorador = useMemo(() => {
    const a = () => accionesRef.current;
    const con = (hacer: (acc: AccionesArbol, sel: SeleccionArbol) => void) => () => {
      const acc = a();
      const sel = acc?.seleccion();
      if (acc && sel) hacer(acc, sel);
    };
    return comandosExplorador({
      seleccion: () => {
        const sel = a()?.seleccion();
        if (!sel) return null;
        if (sel.tipo === "nota") return { tipo: "nota", nombre: sel.nota.titulo, markdown: sel.nota.tipo === "markdown" };
        if (sel.tipo === "carpeta") return { tipo: "carpeta", nombre: sel.carpeta.nombre };
        return { tipo: "otro", nombre: sel.otro.nombre };
      },
      hayCarpetaEnDisco: () => a()?.hayCarpetaEnDisco() ?? false,
      renombrar: con((acc, s) => acc.renombrar(s)),
      mover: con((acc, s) => acc.mover(s)),
      duplicar: con((acc, s) => acc.duplicar(s)),
      copiarEnlace: con((acc, s) => acc.copiarEnlace(s)),
      abrirAlLado: con((acc, s) => acc.abrirAlLado(s)),
      exportarMd: con((acc, s) => acc.exportarMd(s)),
      exportarPdf: con((acc, s) => acc.exportarPdf(s)),
      mostrarEnSistema: con((acc, s) => acc.mostrarEnSistema(s)),
      eliminar: con((acc, s) => acc.eliminar(s)),
    });
  }, []);
  useRegistrarComandos(comandosDelExplorador);

  useEffect(() => {
    if (vaultId) void store.loadTree(vaultId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vaultId]);

  // Ctrl+Z deshace el último movimiento (HU-24 CA7)… pero SOLO si el foco no
  // está en algo editable (`DEF-117`). Escuchaba en toda la ventana sin mirar
  // dónde estaba el foco, y el movimiento no vencía: después de mover un
  // archivo, el primer Ctrl+Z que se hiciera escribiendo en una nota —minutos
  // después, para deshacer texto— devolvía el archivo a su carpeta. Si el
  // editor u otro campo ya atendió la tecla (`defaultPrevented`), tampoco.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      const foco = document.activeElement as HTMLElement | null;
      const editable =
        foco !== null &&
        (foco.isContentEditable || foco.tagName === "INPUT" || foco.tagName === "TEXTAREA");
      if (editable) return;
      if (event.ctrlKey && event.key === "z" && store.lastMove) {
        event.preventDefault();
        void store.undoLastMove().catch(avisarFallo("deshacer el movimiento"));
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.lastMove]);

  const carpetasPorPadre = useMemo(() => {
    const map = new Map<string | null, TreeCarpeta[]>();
    for (const carpeta of store.carpetas) {
      const list = map.get(carpeta.padreId) ?? [];
      list.push(carpeta);
      map.set(carpeta.padreId, list);
    }
    return map;
  }, [store.carpetas]);

  // FUN-S-03: los archivos que Mycelium no indexa (PDF, imágenes, código…).
  // Van aparte y NO se mezclan con `store.notas`: meterlos ahí los metería
  // también en el autocompletado de `[[`, en la búsqueda y en el grafo, que es
  // justo lo que no son. Antes se pedían acá con un recorrido del disco tras
  // cada cambio del árbol (`FUN-M-38`, H4: 100 ms y 700 KB por recarga en un
  // vault de 1.300 notas); ahora llegan con el indexado y, desde `FUN-M-42`,
  // con cada cambio del watcher (`vaultStore.aplicarCambios`).
  //
  // Y cuando cambian las CARPETAS (renombrar, mover o borrar una), se vuelven a
  // listar del disco. Desde `DEF-127` y `FUN-M-42` el watcher ya avisa de los
  // archivos de una carpeta movida, así que esto es la red de seguridad para
  // cuando el watcher no corre (no arrancó, o el SO perdió el evento). Se
  // detecta por la lista de ids, no por el array (que es nuevo en cada
  // recarga), y no en la carga inicial (de vacío a lleno): esa ya la trajo el
  // indexador.
  const firmaCarpetas = useMemo(
    () => store.carpetas.map((c) => c.id).join("\n"),
    [store.carpetas],
  );
  const firmaPrevia = useRef("");
  useEffect(() => {
    const previa = firmaPrevia.current;
    firmaPrevia.current = firmaCarpetas;
    if (previa === "" || previa === firmaCarpetas || !rutaVault) return;
    let vivo = true;
    void listarOtrosArchivos(rutaVault).then((lista) => {
      if (vivo) useVaultStore.getState().setOtros(lista);
    });
    return () => {
      vivo = false;
    };
  }, [rutaVault, firmaCarpetas]);

  const otrosPorCarpeta = useMemo(() => {
    const map = new Map<string | null, OtroArchivo[]>();
    for (const otro of otros) {
      const list = map.get(otro.carpetaId) ?? [];
      list.push(otro);
      map.set(otro.carpetaId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.nombre.localeCompare(b.nombre, undefined, { sensitivity: "base" }));
    }
    return map;
  }, [otros]);

  // La Bandeja del vault (`FUN-L-33`) tiene su propia sección: no se repite en
  // el árbol. Sigue siendo una nota del vault (búsqueda, enlaces, grafo); solo
  // no se lista acá.
  const rutaBandejaPref = usePreferencesStore((s) => s.prefs.rutaBandeja);
  const rutaBandeja = normalizarRutaBandeja(rutaBandejaPref ?? "") ?? RUTA_BANDEJA_DEFECTO;
  const notasPorCarpeta = useMemo(() => {
    const map = new Map<string | null, TreeNota[]>();
    for (const nota of store.notas) {
      if (esRutaBandeja(nota.id, rutaBandeja)) continue;
      const list = map.get(nota.carpetaId) ?? [];
      list.push(nota);
      map.set(nota.carpetaId, list);
    }
    return map;
  }, [store.notas, rutaBandeja]);

  const carpetasById = useMemo(
    () => new Map(store.carpetas.map((c) => [c.id, c])),
    [store.carpetas],
  );
  /** Carpeta que contiene el archivo abierto (null si está en la raíz). */
  const carpetaDelActivo = useMemo(
    () => store.notas.find((n) => n.id === activeNoteId)?.carpetaId ?? null,
    [activeNoteId, store.notas],
  );

  /**
   * La rama que lleva al archivo abierto, de su carpeta hasta la raíz
   * (`DEF-069`). Se marca entera y no solo la carpeta madre: se lee como un
   * rastro, y una carpeta plegada avisa igual de que el archivo está adentro.
   */
  const carpetasDelActivo = useMemo(() => {
    const cadena = new Set<string>();
    let actual = carpetaDelActivo;
    // Corta si vuelve a pasar por una carpeta ya vista: el árbol no debería
    // tener ciclos, pero recorrerlo a ciegas colgaría el panel.
    while (actual !== null && !cadena.has(actual)) {
      cadena.add(actual);
      actual = carpetasById.get(actual)?.padreId ?? null;
    }
    return cadena;
  }, [carpetaDelActivo, carpetasById]);

  /**
   * Revelar el archivo al ABRIRLO (`DEF-150 a`): desplegar las carpetas que
   * llevan a él y desplazar el árbol hasta su fila. Antes solo se resaltaba la
   * carpeta (el rastro de `DEF-069`), plegada, y había que ir a buscarlo.
   *
   * Solo cuando la pestaña activa pasa a ser una nota que NO estaba abierta en
   * ninguna pestaña —abrirla por enlace, búsqueda, paleta o explorador—, y no al
   * volver a una pestaña que ya estaba: si el usuario plegó una carpeta a
   * propósito, cambiar de pestaña no se la vuelve a abrir. Es el término medio
   * entre las dos opciones de Obsidian («Revelar el archivo activo» prendido:
   * revela siempre; apagado: nunca) sin agregar un ajuste más. Se escucha el
   * store de pestañas y no la URL porque hace falta el estado de ANTES del
   * cambio: cuando la URL cambia, la pestaña nueva ya está abierta.
   */
  useEffect(() => {
    const activaDe = (s: ReturnType<typeof useTabsStore.getState>) => {
      const hoja = allLeaves(s.root).find((l) => l.id === s.activePaneId);
      return hoja?.tabs.find((t) => t.id === hoja.activeTabId)?.notaId ?? null;
    };
    let pendiente = 0;
    const desuscribir = useTabsStore.subscribe((s, previo) => {
      const activa = activaDe(s);
      if (activa === null || activa === activaDe(previo)) return;
      const yaAbierta = allLeaves(previo.root).some((l) => l.tabs.some((t) => t.notaId === activa));
      if (yaAbierta) return;
      const vs = useVaultStore.getState();
      const nota = vs.notas.find((n) => n.id === activa);
      if (!nota) return; // una consola, el grafo, un archivo no indexado…
      const porId = new Map(vs.carpetas.map((c) => [c.id, c]));
      const cadena: string[] = [];
      for (let c = nota.carpetaId; c !== null && !cadena.includes(c); c = porId.get(c)?.padreId ?? null) {
        cadena.push(c);
      }
      vs.expandirCarpetas(cadena);
      // La fila existe recién después de que el árbol se dibuje desplegado.
      cancelAnimationFrame(pendiente);
      pendiente = requestAnimationFrame(() => {
        pendiente = requestAnimationFrame(() => {
          arbolRef.current
            ?.querySelector<HTMLElement>(`[data-arbol-id="${CSS.escape(`nota:${activa}`)}"]`)
            ?.scrollIntoView({ block: "nearest" });
        });
      });
    });
    return () => {
      desuscribir();
      cancelAnimationFrame(pendiente);
    };
  }, []);


  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

  // Clic con la rueda: abre la nota en segundo plano (sin robar el foco).
  const openNotaBackground = useCallback(
    (id: string) => {
      useTabsStore.getState().openNoteBackground(id);
      const nid = useTabsStore.getState().activeNotaId();
      router.replace(nid ? `/workspace?note=${nid}` : "/workspace");
    },
    [router],
  );

  // Vista fantasma que sigue al puntero al arrastrar (DEF-034).
  const [dragGhost, setDragGhost] = useState<
    { kind: "nota" | "carpeta"; nombre: string; tipo?: NotaTipo } | null
  >(null);
  // JSX necesita un identificador con mayúscula, no un acceso a propiedad.
  const IconoArrastrado = ICONO_POR_TIPO[dragGhost?.tipo ?? "markdown"];

  /**
   * DEF-023 P2: coordenada de pantalla del puntero durante un drag de dnd-kit. Se
   * calcula con el evento activador + el desplazamiento acumulado (mismo cálculo
   * que usa la detección de colisiones de dnd-kit, fiable aunque el ghost del
   * `DragOverlay` tape el DOM y bloquee `pointermove`/`elementFromPoint`).
   */
  function puntoDelDrag(event: DragMoveEvent | DragEndEvent): { x: number; y: number } {
    const act = event.activatorEvent as MouseEvent | null;
    return { x: (act?.clientX ?? 0) + event.delta.x, y: (act?.clientY ?? 0) + event.delta.y };
  }

  /** Limpia el estado transitorio del arrastre de una nota (DEF-023 P2). */
  function limpiarDragNota() {
    useTabsStore.getState().setDraggingNota(null);
    useTabsStore.getState().setNotaDropTarget(null);
    useConsolaDestino.getState().fijar(null);
    useTableroDestino.getState().fijar(null);
    useClaudeDestino.getState().fijar(null);
  }

  function onDragStart(event: DragStartEvent) {
    const id = String(event.active.id);
    if (id.startsWith("nota:")) {
      const notaId = id.replace("nota:", "");
      const nota = store.notas.find((n) => n.id === notaId);
      if (nota) setDragGhost({ kind: "nota", nombre: nota.titulo, tipo: nota.tipo });
      // DEF-023 P2: avisa a los panes para que muestren el previo de drop.
      useTabsStore.getState().setDraggingNota(notaId);
    } else if (id.startsWith("carpeta:")) {
      const carpeta = store.carpetas.find((c) => c.id === id.replace("carpeta:", ""));
      if (carpeta) setDragGhost({ kind: "carpeta", nombre: carpeta.nombre });
    }
  }

  // DEF-023 P2: mientras se arrastra una nota, publica la zona bajo el puntero
  // (usando el tracking fiable de dnd-kit) para que el pane muestre el previo.
  function onDragMove(event: DragMoveEvent) {
    const id = String(event.active.id);
    const esNota = id.startsWith("nota:");
    if (!esNota && !id.startsWith("carpeta:")) return;
    const { x, y } = puntoDelDrag(event);
    // `FUN-S-43`: sobre una consola se muestra «Soltar para escribir la ruta»
    // en vez del previo de abrir la nota ahí.
    const consola = consolaObjetivoEnPunto(x, y);
    useConsolaDestino.getState().fijar(consola);
    // `FUN-XL-06`: sobre los Fijados del tablero de Claude, «Suelta para fijar»;
    // sobre el compositor, «Suelta para adjuntar» (solo notas).
    const tablero = esNota && !consola ? tableroEnPunto(x, y) : null;
    useTableroDestino.getState().fijar(tablero);
    const claude = esNota && !consola && !tablero ? claudeEnPunto(x, y) : null;
    useClaudeDestino.getState().fijar(claude);
    if (esNota) useTabsStore.getState().setNotaDropTarget(consola || tablero || claude ? null : paneObjetivoEnPunto(x, y));
  }

  function onDragEnd(event: DragEndEvent) {
    setDragGhost(null);
    const dragged = String(event.active.id);
    const over = event.over ? String(event.over.id) : null;

    // Soltar una nota o una carpeta sobre una consola escribe su ruta absoluta
    // (`FUN-S-43`). Va primero: ahí no se abre ni se mueve nada.
    const fin = puntoDelDrag(event);
    const consola = consolaObjetivoEnPunto(fin.x, fin.y);
    if (consola && (dragged.startsWith("nota:") || dragged.startsWith("carpeta:"))) {
      const relativa = dragged.slice(dragged.indexOf(":") + 1);
      const absoluta = rutaDeVault(relativa);
      if (absoluta) void escribirRutasEnConsola(consola, [absoluta]);
      limpiarDragNota();
      return;
    }

    // Soltar una nota en los Fijados del tablero de Claude la fija (`FUN-XL-06`).
    const tablero = dragged.startsWith("nota:") ? tableroEnPunto(fin.x, fin.y) : null;
    if (tablero) {
      useTablero.getState().fijarNota(tablero, dragged.slice("nota:".length));
      limpiarDragNota();
      return;
    }

    // Soltar una nota sobre el compositor de Claude la adjunta al mensaje (`FUN-XL-06`).
    const claude = dragged.startsWith("nota:") ? claudeEnPunto(fin.x, fin.y) : null;
    if (claude) {
      alSoltarEnClaude(claude, dragged.slice("nota:".length));
      limpiarDragNota();
      return;
    }

    // Soltar una nota FUERA del explorador la abre en un pane (DEF-023 P2): borde
    // = dividir, centro = abrir como pestaña. La zona se recalcula por geometría
    // desde el punto final del drag (fiable pese al ghost del DragOverlay).
    if (!over && dragged.startsWith("nota:")) {
      const nota = store.notas.find((n) => n.id === dragged.replace("nota:", ""));
      const { x, y } = puntoDelDrag(event);
      const objetivo = nota ? paneObjetivoEnPunto(x, y) : null;
      if (nota && objetivo) {
        if (objetivo.edge === "center") {
          useTabsStore.getState().openNotaInPane(nota.id, objetivo.paneId);
        } else {
          useTabsStore.getState().splitPaneWithNota(nota.id, objetivo.paneId, objetivo.edge);
        }
        router.replace(`/workspace?note=${nota.id}`);
      }
      limpiarDragNota();
      return;
    }

    limpiarDragNota();
    if (!over) return;

    const destinoId = over === "root" ? null : over.replace("folder:", "");

    if (dragged.startsWith("nota:")) moverNota(dragged.replace("nota:", ""), destinoId);
    else if (dragged.startsWith("carpeta:")) moverCarpeta(dragged.replace("carpeta:", ""), destinoId);
  }

  // ── El elemento seleccionado y sus comandos (`FUN-XL-04`, Parte 4) ──

  /**
   * El elemento seleccionado del árbol: la última fila que tuvo el foco (con
   * el teclado o con el mouse) y, si ninguna lo tuvo o ya no existe, el
   * archivo abierto. Se lee de los stores en el momento: los comandos lo
   * piden al mostrarse en la paleta y al ejecutarse.
   */
  function seleccionDelArbol(): SeleccionArbol | null {
    const vs = useVaultStore.getState();
    const buscar = (clave: string | null): SeleccionArbol | null => {
      if (!clave) return null;
      const i = clave.indexOf(":");
      const tipo = clave.slice(0, i);
      const id = clave.slice(i + 1);
      if (tipo === "nota") {
        const nota = vs.notas.find((n) => n.id === id);
        return nota ? { tipo: "nota", nota } : null;
      }
      if (tipo === "carpeta") {
        const carpeta = vs.carpetas.find((c) => c.id === id);
        return carpeta ? { tipo: "carpeta", carpeta } : null;
      }
      if (tipo === "otro") {
        const otro = vs.otros.find((o) => o.ruta === id);
        return otro ? { tipo: "otro", otro } : null;
      }
      return null;
    };
    const activo = activoRef.current;
    const otroActivo = activo ? vs.otros.find((o) => tabIdDeArchivo(o.ruta) === activo) : undefined;
    return (
      buscar(ultimaFilaRef.current) ??
      buscar(activo ? `nota:${activo}` : null) ??
      (otroActivo ? { tipo: "otro", otro: otroActivo } : null)
    );
  }

  /** Despliega las carpetas que llevan a `carpetaId` (y «Archivos»), para que su fila exista. */
  function revelarCarpeta(carpetaId: string | null) {
    const vs = useVaultStore.getState();
    const porId = new Map(vs.carpetas.map((c) => [c.id, c]));
    const cadena: string[] = [];
    for (let c = carpetaId; c !== null && !cadena.includes(c); c = porId.get(c)?.padreId ?? null) cadena.push(c);
    vs.expandirCarpetas(cadena);
    if (archivosCollapsed) toggleArchivos();
  }

  /** Lo que hacen los comandos del explorador. Se rehace en cada render; los comandos lo leen por ref. */
  const acciones = {
    renombrar(sel: SeleccionArbol) {
      if (sel.tipo === "carpeta") {
        revelarCarpeta(sel.carpeta.padreId);
        setRenaming({ type: "carpeta", id: sel.carpeta.id, valor: sel.carpeta.nombre });
      } else if (sel.tipo === "nota") {
        revelarCarpeta(sel.nota.carpetaId);
        setRenaming({ type: "nota", id: sel.nota.id, valor: sel.nota.titulo });
      } else {
        revelarCarpeta(sel.otro.carpetaId);
        setRenaming({ type: "otro", id: sel.otro.ruta, valor: nombreSinExtension(sel.otro) });
      }
    },
    mover(sel: SeleccionArbol) {
      if (sel.tipo === "nota") pedirMoverNota(sel.nota);
      else if (sel.tipo === "carpeta") pedirMoverCarpeta(sel.carpeta);
      else pedirMoverOtro(sel.otro);
    },
    duplicar(sel: SeleccionArbol) {
      if (sel.tipo === "nota") {
        void store.duplicateNota(sel.nota.id).catch(avisarFallo(`duplicar «${sel.nota.titulo}»`));
      } else if (sel.tipo === "otro" && rutaVault) {
        void duplicarOtro(rutaVault, sel.otro).catch(avisarFallo(`duplicar «${sel.otro.nombre}»`));
      }
    },
    copiarEnlace(sel: SeleccionArbol) {
      if (sel.tipo === "nota") copiarEnlace(sel.nota);
    },
    abrirAlLado(sel: SeleccionArbol) {
      if (sel.tipo === "nota") abrirAlLado(sel.nota.id);
      else if (sel.tipo === "otro") abrirAlLado(tabIdDeArchivo(sel.otro.ruta));
    },
    exportarMd(sel: SeleccionArbol) {
      if (sel.tipo === "nota") {
        void exportNoteMd(sel.nota.id, sel.nota.titulo).catch(avisarFallo(`exportar «${sel.nota.titulo}»`));
      }
    },
    exportarPdf(sel: SeleccionArbol) {
      if (sel.tipo === "nota") exportNotePdfActive(sel.nota.id, sel.nota.titulo);
    },
    mostrarEnSistema(sel: SeleccionArbol) {
      if (!rutaVault) return;
      const ruta = sel.tipo === "nota" ? sel.nota.id : sel.tipo === "carpeta" ? sel.carpeta.id : sel.otro.ruta;
      void revelarEnSistema(rutaVault, ruta).catch(avisarFallo("mostrarlo en el explorador del sistema"));
    },
    eliminar(sel: SeleccionArbol) {
      if (sel.tipo === "nota") eliminarNota(sel.nota);
      else if (sel.tipo === "carpeta") eliminarCarpeta(sel.carpeta);
      else eliminarOtroArchivo(sel.otro);
    },
    seleccion: seleccionDelArbol,
    hayCarpetaEnDisco: () => !!rutaVault,
  };
  accionesRef.current = acciones;

  function renderOtro(otro: OtroArchivo, nivel: number) {
    return (
      <OtroRow
        key={otro.ruta}
        otro={otro}
        nivel={nivel}
        renaming={renaming?.type === "otro" && renaming.id === otro.ruta}
        renameValue={renaming?.valor ?? ""}
        onRenameChange={(valor) => setRenaming((r) => (r ? { ...r, valor } : r))}
        onRenameCommit={commitRename}
        onRenameCancel={() => setRenaming(null)}
        onOpen={() => abrirOtro(otro)}
        onDragEnd={() => setOsDropTarget(undefined)}
        onContextMenu={(e) => archivo.abrirMenu(e, archivo.otroMenu(otro))}
        onDoubleClick={() =>
          setRenaming({ type: "otro", id: otro.ruta, valor: nombreSinExtension(otro) })
        }
      />
    );
  }

  function renderCarpeta(carpeta: TreeCarpeta, nivel: number) {
    const isExpanded = store.expanded[carpeta.id] ?? false;
    // El fondo marca DÓNDE ESTÁS, y eso se deriva del archivo abierto: no es un
    // estado que alguien prenda y apague (`DEF-069`). Antes era
    // `activeFolderId`, o sea «la última carpeta pulsada», que se quedaba
    // marcada aunque estuvieras leyendo un archivo de otro lado y no volvía
    // sola al recuperar el foco en él.
    const isActive = carpetaDelActivo === carpeta.id;
    // La carpeta pulsada, que es OTRA cosa: el destino de «nota nueva»,
    // «carpeta nueva» e importar. Lleva una marca discreta y distinta, y solo
    // cuando no coincide con la de arriba, para no marcar dos veces lo mismo.
    const isSeleccionada = store.activeFolderId === carpeta.id && !isActive;

    return (
      <FolderDropZone
        key={carpeta.id}
        carpetaId={carpeta.id}
        onOsOver={() => setOsDropTarget(carpeta.id)}
        onOsFiles={(dt) => {
          setOsDropTarget(undefined);
          importarSoltados(dt, carpeta.id);
        }}
      >
        {(dropOver) => (
          <>
        <FolderRow
          carpeta={carpeta}
          nivel={nivel}
          expanded={isExpanded}
          active={isActive}
          seleccionada={isSeleccionada}
          contieneActivo={carpetasDelActivo.has(carpeta.id)}
          dropOver={dropOver || osDropTarget === carpeta.id}
          renaming={renaming?.type === "carpeta" && renaming.id === carpeta.id}
          renameValue={renaming?.valor ?? ""}
          onRenameChange={(valor) => setRenaming((r) => (r ? { ...r, valor } : r))}
          onRenameCommit={commitRename}
          onRenameCancel={() => setRenaming(null)}
          onToggle={() => {
            store.toggleExpanded(carpeta.id);
            store.setActiveFolder(carpeta.id);
          }}
          onContextMenu={(e) => {
            store.setActiveFolder(carpeta.id);
            archivo.abrirMenu(e, archivo.carpetaMenu(carpeta));
          }}
          onDoubleClick={() =>
            setRenaming({ type: "carpeta", id: carpeta.id, valor: carpeta.nombre })
          }
        />
        {/* Este contenedor ya existía; lo nuevo es que ADEMÁS sangra y dibuja
            la guía vertical (`FUN-S-17`). La sangría deja de calcularse por
            fila (`depth * 14`): con padding se veía igual, pero no había
            ningún elemento que abarcara la rama del que colgar la línea, y es
            la línea la que dice hasta dónde llega cada carpeta. */}
        {isExpanded && (
          <div className={styles.rama}>
            {(carpetasPorPadre.get(carpeta.id) ?? []).map((sub) => renderCarpeta(sub, nivel + 1))}
            {(notasPorCarpeta.get(carpeta.id) ?? []).map((nota) => renderNota(nota, nivel + 1))}
            {(otrosPorCarpeta.get(carpeta.id) ?? []).map((otro) => (
              renderOtro(otro, nivel + 1)
            ))}
          </div>
        )}
          </>
        )}
      </FolderDropZone>
    );
  }

  function renderNota(nota: TreeNota, nivel: number) {
    return (
      <NoteRow
        key={nota.id}
        nota={nota}
        nivel={nivel}
        active={activeNoteId === nota.id}
        renaming={renaming?.type === "nota" && renaming.id === nota.id}
        renameValue={renaming?.valor ?? ""}
        pistaAlias={nota.tipo === "markdown" ? nota.titulo : undefined}
        onRenameChange={(valor) => setRenaming((r) => (r ? { ...r, valor } : r))}
        onRenameCommit={commitRename}
        onRenameCancel={() => setRenaming(null)}
        onOpen={() => openNota(nota.id)}
        onOpenBackground={() => openNotaBackground(nota.id)}
        onContextMenu={(e) => archivo.abrirMenu(e, archivo.notaMenu(nota))}
        onDoubleClick={() =>
          setRenaming({ type: "nota", id: nota.id, valor: nota.titulo })
        }
      />
    );
  }

  if (!vaultId) {
    return <p className={styles.empty}>Sin vault activo.</p>;
  }

  // DEF-036: copia lo soltado desde el SO en la carpeta DESTINO (la que estaba
  // bajo el cursor; `null` = raíz). Antes iba siempre a la carpeta activa,
  // ignorando dónde se soltó. Entra **cualquier** archivo y carpeta, como en
  // Obsidian (`FUN-S-26`): antes solo pasaban los `.md` y el resto se descartaba
  // sin aviso. El original queda donde estaba.
  // Y si lo que se suelta es una fila del árbol que no es nota —una imagen, un
  // PDF—, se mueve ahí (`FUN-S-56`).
  const importarSoltados = (dataTransfer: DataTransfer, targetId: string | null) => {
    const ruta = dataTransfer.getData(MIME_RUTA_VAULT);
    if (ruta) {
      moverOtroArchivo(ruta, targetId);
      return;
    }
    void collectFromDataTransfer(dataTransfer)
      .then((files) => {
        if (files.length > 0) {
          void useImportStore.getState().run({ archivos: files }, targetId, "Importación");
        }
      })
      .catch((e) => avisar(`No se pudo leer lo que se soltó: ${(e as Error)?.message ?? e}`));
  };

  // Lo que se crea desde el explorador, además de «Nueva nota». Los textos y
  // la lógica son los del menú «Nuevo…» (`lib/comandos/nuevo.ts`, `lib/crear.ts`).
  const accionesNuevo: ItemNuevo[] = [
    {
      label: tituloConDetalle(opcionDe("dibujo")),
      icono: IconoDibujo,
      onClick: () => crearYAbrir("dibujo", store.activeFolderId, "el dibujo"),
    },
    {
      label: tituloConDetalle(opcionDe("tabla")),
      icono: IconoBase,
      onClick: () => crearYAbrir("tabla", store.activeFolderId, "la base"),
    },
    {
      label: tituloConDetalle(opcionDe("lienzo")),
      icono: IconoCanvas,
      onClick: () => crearYAbrir("lienzo", store.activeFolderId, "el canvas"),
    },
    {
      label: tituloConDetalle(opcionDe("diagrama")),
      icono: IconoDiagrama,
      onClick: () => crearYAbrir("diagrama", store.activeFolderId, "el diagrama"),
    },
    {
      label: opcionDe("carpeta").titulo,
      icono: FolderPlus,
      onClick: () => crearCarpeta(store.activeFolderId),
    },
    {
      label: "Importar archivos…",
      icono: Upload,
      onClick: () => archivo.importarEn(store.activeFolderId),
    },
  ];

  return (
    <div
      className={`${styles.explorer} ${osDropTarget === null ? styles.osDragOver : ""}`}
      onDragOver={(e) => {
        if (seSueltaEnElArbol(e.dataTransfer)) {
          e.preventDefault();
          // Raíz: si el cursor está sobre una carpeta, ese div hace stopPropagation
          // y fija su propio destino; aquí solo llega el área vacía/raíz.
          setOsDropTarget(null);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setOsDropTarget(undefined);
      }}
      onDrop={(e) => {
        if (!seSueltaEnElArbol(e.dataTransfer)) return;
        e.preventDefault();
        const dt = e.dataTransfer;
        setOsDropTarget(undefined);
        importarSoltados(dt, null);
      }}
    >
      {/* Grupos del teclado (`FUN-XL-04`, 2026-11-06): la barra de botones, la
          Bandeja y Archivos. Enter sobre el explorador elige uno (Archivos la
          primera vez) y Enter entra; adentro, Ctrl+flechas no sale del grupo. */}
      <div className={styles.actions} data-grupo="Herramientas">
        <button
          type="button"
          className={styles.actionButton}
          title="Nueva nota"
          aria-label="Nueva nota"
          onClick={(e) => {
            // `DEF-135`: el botón no se queda con el foco, o el espacio y el
            // Enter que se tecleen para la nota nueva crearían otra.
            soltarFoco(e.currentTarget);
            crearYAbrir("nota", store.activeFolderId, "la nota");
          }}
        >
          <FilePlus size={16} aria-hidden />
        </button>
        {/* Con espacio, cada acción a la vista; con el panel angosto, en
            «Nuevo ▾» (container query en .actions). */}
        {accionesNuevo.map(({ label, icono: Icono, onClick }) => (
          <button
            key={label}
            type="button"
            className={`${styles.actionButton} ${styles.soloAncho}`}
            title={label}
            aria-label={label}
            onClick={(e) => {
              soltarFoco(e.currentTarget); // `DEF-135`: ver «Nueva nota»
              onClick();
            }}
          >
            <Icono size={16} />
          </button>
        ))}
        <div className={styles.soloAngosto}>
          <MenuNuevo items={accionesNuevo} />
        </div>
        {/* Releer la carpeta (`FUN-M-42`): lo que el watcher no avisó —Windows
            pierde eventos en ráfagas grandes—. `aria-disabled` y no `disabled`
            mientras corre, para que el foco del teclado no se pierda. */}
        {rutaVault && (
          <button
            type="button"
            className={`${styles.actionButton} ${styles.refrescar}`}
            title="Refrescar: volver a leer la carpeta del vault"
            aria-label="Refrescar el explorador"
            aria-disabled={refrescando}
            aria-busy={refrescando}
            onClick={() => {
              if (refrescando) return;
              setRefrescando(true);
              refrescarVault()
                .catch((e) => avisar(`No se pudo refrescar el explorador: ${(e as Error)?.message ?? e}`))
                .finally(() => setRefrescando(false));
            }}
          >
            <RefreshCw size={16} aria-hidden className={refrescando ? styles.girando : undefined} />
          </button>
        )}
      </div>

      <DndContext
        sensors={sensors}
        collisionDetection={dropMasProfundo}
        onDragStart={onDragStart}
        onDragMove={onDragMove}
        onDragEnd={onDragEnd}
        onDragCancel={() => {
          setDragGhost(null);
          limpiarDragNota();
        }}
      >
        {/* La Bandeja (`FUN-L-33`): arriba de «Archivos», plegable como ella. */}
        <SeccionBandeja />
        {/* Panel "Archivos": ocupa el espacio libre y tiene su propio scroll. */}
        <div className={styles.paneArchivos} data-grupo="Archivos" data-grupo-principal>
          <SectionHeader
            title="Archivos"
            collapsed={archivosCollapsed}
            onToggle={toggleArchivos}
          />
          {!archivosCollapsed && (
            <RootDropZone arbolRef={arbolRef} onFocusFila={onFocusFila} onClearActive={() => store.setActiveFolder(null)}>
              {(carpetasPorPadre.get(null) ?? []).map((carpeta) => renderCarpeta(carpeta, 1))}
              {(notasPorCarpeta.get(null) ?? []).map((nota) => renderNota(nota, 1))}
              {(otrosPorCarpeta.get(null) ?? []).map((otro) => (
                renderOtro(otro, 1)
              ))}
              {store.carpetas.length === 0 && store.notas.length === 0 && (
                <p className={styles.empty}>
                  Vault vacío. Crea tu primera nota con el botón de arriba.
                </p>
              )}
            </RootDropZone>
          )}
        </div>

        {/* Sombra que sigue al puntero mientras se arrastra (DEF-034). */}
        <DragOverlay dropAnimation={null}>
          {dragGhost && (
            <div className={styles.dragGhost}>
              {dragGhost.kind === "carpeta" ? (
                <Folder size={15} className={styles.folderIcon} aria-hidden />
              ) : (
                // El MISMO mapa que usa la fila del árbol y la pestaña: la
                // sombra que sigue al puntero tiene que ser reconocible como lo
                // que se está arrastrando (`FUN-S-11`).
                <IconoArrastrado size={15} className={styles.noteIcon} aria-hidden />
              )}
              <span className={styles.name}>{dragGhost.nombre}</span>
            </div>
          )}
        </DragOverlay>
      </DndContext>

      {/* El menú contextual, «Mover a…» y el selector de «Importar archivos…». */}
      {archivo.capas}
    </div>
  );
}

/**
 * Cabecera colapsable de una sección del explorador (estilo paneles de VSCode).
 * Es el título de su grupo del teclado (`data-grupo-titulo`): con el foco ahí,
 * ← la pliega, → la despliega y Enter entra (`lib/teclado/nivelesDom.ts`).
 */
export function SectionHeader({
  title,
  collapsed,
  onToggle,
}: {
  title: string;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.sectionHeader}
      onClick={onToggle}
      aria-expanded={!collapsed}
      data-grupo-titulo
    >
      {collapsed ? (
        <ChevronRight size={13} aria-hidden />
      ) : (
        <ChevronDown size={13} aria-hidden />
      )}
      <span>{title}</span>
    </button>
  );
}

/** ¿Lo que se arrastra es algo que el árbol recibe? Archivos del SO, o una fila que no es nota. */
function seSueltaEnElArbol(dt: DataTransfer): boolean {
  return dt.types.includes("Files") || dt.types.includes(MIME_RUTA_VAULT);
}

// ── Filas ────────────────────────────────────────────────────────

/**
 * Zona de drop de una carpeta: cubre su fila Y su contenido expandido, así
 * soltar en cualquier parte del área de la carpeta la toma como destino (antes
 * solo la fila era droppable y soltar en el hueco de los hijos caía en la raíz).
 * También recibe los archivos arrastrados desde el SO (DEF-036) y las filas del
 * árbol que no son notas (`FUN-S-56`).
 */
function FolderDropZone({
  carpetaId,
  onOsOver,
  onOsFiles,
  children,
}: {
  carpetaId: string;
  onOsOver: () => void;
  onOsFiles: (dt: DataTransfer) => void;
  children: (dropOver: boolean) => React.ReactNode;
}) {
  const drop = useDroppable({ id: `folder:${carpetaId}` });
  return (
    <div
      ref={drop.setNodeRef}
      onDragOver={(e) => {
        if (seSueltaEnElArbol(e.dataTransfer)) {
          e.preventDefault();
          e.stopPropagation(); // la carpeta más interna bajo el cursor gana
          onOsOver();
        }
      }}
      onDrop={(e) => {
        if (!seSueltaEnElArbol(e.dataTransfer)) return;
        e.preventDefault();
        e.stopPropagation();
        onOsFiles(e.dataTransfer);
      }}
    >
      {children(drop.isOver)}
    </div>
  );
}

/**
 * Semántica de árbol de una fila (critique 2026-09-19). Va DESPUÉS de los
 * atributos de dnd-kit y los pisa: dnd-kit la anunciaba como «botón
 * arrastrable», con instrucciones para arrastrar con el teclado que acá no
 * existen (solo hay `PointerSensor`), y le daba `tabIndex=0` a cada fila —140
 * paradas de Tab antes de la nota—. El foco itinerante lo reparte
 * `useFocoItineranteArbol`: todas en -1 y una sola en 0.
 */
function atributosDeFila(nivel: number) {
  return {
    role: "treeitem",
    "aria-level": nivel,
    tabIndex: -1,
    "aria-roledescription": undefined,
    "aria-describedby": undefined,
    "aria-pressed": undefined,
    "aria-disabled": undefined,
  } as const;
}

function FolderRow({
  carpeta,
  nivel,
  expanded,
  active,
  seleccionada,
  contieneActivo,
  dropOver,
  onToggle,
  onContextMenu,
  onDoubleClick,
  ...rename
}: {
  carpeta: TreeCarpeta;
  /** Profundidad en el árbol, desde 1 (`aria-level`). */
  nivel: number;
  expanded: boolean;
  /** Es la carpeta del archivo abierto: dónde estás (`DEF-069`). */
  active: boolean;
  /** Es la carpeta pulsada, destino de «nota nueva» e importar. Marca discreta. */
  seleccionada: boolean;
  /** Está en la rama que lleva al archivo abierto (`DEF-069`). */
  contieneActivo: boolean;
  /** Resaltado de destino: arrastre interno sobre la zona de la carpeta o
   *  archivos del SO sobre ella (DEF-036b). Lo decide `FolderDropZone`. */
  dropOver?: boolean;
  onToggle: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
} & RowRenameProps) {
  const drag = useDraggable({ id: `carpeta:${carpeta.id}` });

  const className = [
    styles.row,
    styles.rowCarpeta,
    active ? styles.rowActive : "",
    seleccionada ? styles.rowSeleccionada : "",
    contieneActivo ? styles.rowEnRuta : "",
    dropOver ? styles.rowDropTarget : "",
    drag.isDragging ? styles.rowDragging : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={drag.setNodeRef}
      className={className}
      onClick={onToggle}
      onContextMenu={onContextMenu}
      onDoubleClick={onDoubleClick}
      {...drag.listeners}
      {...drag.attributes}
      {...atributosDeFila(nivel)}
      aria-expanded={expanded}
      data-arbol-id={`carpeta:${carpeta.id}`}
    >
      {expanded ? (
        <ChevronDown size={14} className={styles.chevron} aria-hidden />
      ) : (
        <ChevronRight size={14} className={styles.chevron} aria-hidden />
      )}
      <Folder size={15} className={styles.folderIcon} aria-hidden />
      {rename.renaming ? (
        <RenameInput {...rename} />
      ) : (
        // `title` para poder leer el nombre entero (`DEF-081`): la fila lo
        // corta con puntos suspensivos y, sin esto, no había forma de ver el
        // resto sin ensanchar el panel. El globo del sistema es lo único que
        // funciona acá sin código de posicionamiento: el panel tiene scroll, y
        // cualquier cosa nuestra habría que acotarla a la pantalla.
        <span className={styles.name} title={carpeta.nombre}>
          {carpeta.nombre}
        </span>
      )}
    </div>
  );
}

function NoteRow({
  nota,
  nivel,
  active,
  onOpen,
  onOpenBackground,
  onContextMenu,
  onDoubleClick,
  ...rename
}: {
  nota: TreeNota;
  /** Profundidad en el árbol, desde 1 (`aria-level`). */
  nivel: number;
  active: boolean;
  onOpen: () => void;
  onOpenBackground: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
} & RowRenameProps) {
  const drag = useDraggable({ id: `nota:${nota.id}` });
  // Un ícono por tipo de archivo: markdown, dibujo y base se distinguen de un
  // vistazo en el árbol (antes una base se veía igual que una nota). El mapa
  // vive en `lib/iconosDeTipo` porque la pestaña contesta lo mismo (`FUN-S-11`).
  const Icon = ICONO_POR_TIPO[nota.tipo];

  // Lo que se lee en la fila, extensión incluida (`FUN-S-03`). Se calcula una
  // vez para que el texto y su `title` no puedan decir cosas distintas.
  const ext = EXTENSION_POR_TIPO[nota.tipo];
  const nombreVisible = ext !== undefined ? `${nota.titulo}.${ext}` : nota.titulo;

  const className = [
    styles.row,
    styles.rowHoja,
    active ? styles.rowActive : "",
    drag.isDragging ? styles.rowDragging : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={drag.setNodeRef}
      className={className}
      onClick={onOpen}
      // Evita el auto-scroll del navegador al pulsar la rueda sobre la fila.
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          onOpenBackground();
        }
      }}
      onContextMenu={onContextMenu}
      onDoubleClick={onDoubleClick}
      {...drag.listeners}
      {...drag.attributes}
      {...atributosDeFila(nivel)}
      aria-selected={active}
      aria-current={active ? "page" : undefined}
      data-arbol-id={`nota:${nota.id}`}
    >
      <Icon size={15} className={styles.noteIcon} aria-hidden />
      {rename.renaming ? (
        <RenameInput {...rename} />
      ) : (
        // FUN-S-03: un `.excalidraw`, un `.base` y un `.canvas` se veian iguales
        // que un markdown, porque el titulo va sin extension. Va PEGADA al
        // nombre y no en un `<span>` aparte: el usuario lee `nota.md`, un solo
        // texto, y no dos cosas separadas. El renombrado sigue editando solo el
        // titulo —la extension la decide el tipo de archivo, no el usuario— y
        // este texto no identifica nada: los ids y las rutas salen del indice.
        // `title` con el MISMO texto que se muestra, extensión incluida
        // (`DEF-081`): un globo que dijera otra cosa que la fila confundiría
        // más de lo que ayuda.
        <span className={styles.name} title={nombreVisible}>
          {nombreVisible}
        </span>
      )}
    </div>
  );
}

/**
 * Un archivo del vault que Mycelium lista (`FUN-S-03`) y sabe abrir en un visor
 * de solo lectura (`FUN-L-11`).
 *
 * Se muestra atenuado para que se distinga de una nota de un vistazo. Al hacer
 * clic abre una **pestaña del workspace** con el visor que le corresponda a su
 * tipo; no se abre una nota, porque esto no es una nota: no está en el índice,
 * no aparece en la búsqueda del vault, ni en el autocompletado de `[[`, ni en
 * el grafo.
 */
function OtroRow({
  otro,
  nivel,
  onOpen,
  onContextMenu,
  onDoubleClick,
  onDragEnd,
  ...rename
}: {
  otro: OtroArchivo;
  nivel: number;
  onOpen: () => void;
  onDragEnd: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
} & RowRenameProps) {
  return (
    <div
      className={`${styles.row} ${styles.rowHoja} ${styles.rowOtro}`}
      title={otro.ruta}
      // Arrastrarlo a una consola escribe su ruta (`FUN-S-43`): una imagen para
      // la IA es el caso de uso. Y a una carpeta, lo mueve (`FUN-S-56`). Arrastre
      // HTML5 con un tipo propio: el editor no lo inserta como texto.
      draggable={!rename.renaming}
      onDragStart={(e) => {
        e.dataTransfer.setData(MIME_RUTA_VAULT, otro.ruta);
        e.dataTransfer.effectAllowed = "copyMove";
      }}
      // Soltado fuera de todo destino, el resaltado de la carpeta no queda puesto.
      onDragEnd={onDragEnd}
      {...atributosDeFila(nivel)}
      data-arbol-id={`otro:${otro.ruta}`}
      onClick={() => !rename.renaming && onOpen()}
      onContextMenu={onContextMenu}
      onDoubleClick={onDoubleClick}
      // Evita el auto-scroll del navegador al pulsar la rueda sobre la fila.
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      onAuxClick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          useTabsStore.getState().openNoteBackground(tabIdDeArchivo(otro.ruta));
        }
      }}
    >
      <ICONO_OTRO_ARCHIVO size={15} className={styles.noteIcon} aria-hidden />
      {rename.renaming ? (
        // Se edita el nombre SIN la extensión (`FUN-S-27`), como en Obsidian: la
        // extensión se conserva al confirmar (`renombrarOtro`).
        <RenameInput {...rename} />
      ) : (
        // `otro.nombre` ya viene con la extensión: se lee `captura.png` de una
        // pieza, igual que las notas. El `title` deja leerlo entero (`DEF-081`).
        <span className={styles.name} title={otro.nombre}>
          {otro.nombre}
        </span>
      )}
    </div>
  );
}

/**
 * Teclado del árbol (patrón de árbol de WAI-ARIA). Trabaja sobre el DOM porque
 * lo visible ES el DOM: una rama plegada no se renderiza, así que las filas en
 * orden de documento son exactamente las filas en pantalla.
 * - Arriba/abajo, Inicio/Fin: fila anterior/siguiente, primera/última.
 * - Derecha: abre la carpeta; si ya está abierta, baja a su primer hijo.
 * - Izquierda: cierra la carpeta; si no, sube a la carpeta que la contiene.
 * - Enter/Espacio: lo mismo que el clic (abrir el archivo o plegar la carpeta).
 * - Tecla Menú o Shift+F10: el menú contextual de la fila, como el clic
 *   derecho (renombrar, borrar, nueva nota adentro…). Sin esto, esas acciones
 *   no existían para el teclado.
 * - F2: renombrar, como el doble clic.
 */
function navegarArbol(e: React.KeyboardEvent<HTMLElement>) {
  const fila = e.target as HTMLElement;
  // Solo cuando el foco está en la FILA: dentro del campo de renombrar, las
  // flechas y el Enter son del campo.
  if (fila.getAttribute("role") !== "treeitem") return;
  // Ctrl+flechas es moverse en la sección: desde la primera fila, Ctrl+↑ sube
  // a los botones de arriba (`niveles.ts`). Con Alt, nada: Alt solo sale un
  // nivel. Ctrl+Z, deshacer.
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  const filas = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  const i = filas.indexOf(fila);
  const nivel = Number(fila.getAttribute("aria-level"));
  const expandida = fila.getAttribute("aria-expanded");
  const ir = (j: number) => filas[Math.max(0, Math.min(filas.length - 1, j))]?.focus();

  switch (e.key) {
    case "ArrowDown":
      ir(i + 1);
      break;
    case "ArrowUp":
      ir(i - 1);
      break;
    case "Home":
      ir(0);
      break;
    case "End":
      ir(filas.length - 1);
      break;
    case "ArrowRight":
      if (expandida === "false") fila.click();
      else if (expandida === "true" && Number(filas[i + 1]?.getAttribute("aria-level")) === nivel + 1) ir(i + 1);
      break;
    case "ArrowLeft":
      if (expandida === "true") {
        fila.click();
      } else {
        for (let j = i - 1; j >= 0; j--) {
          if (Number(filas[j].getAttribute("aria-level")) === nivel - 1) {
            ir(j);
            break;
          }
        }
      }
      break;
    case "Enter":
    case " ":
      fila.click();
      break;
    case "ContextMenu":
    case "F10": {
      if (e.key === "F10" && !e.shiftKey) return;
      // Se dispara el mismo evento que el clic derecho, anclado bajo la fila:
      // el manejador de la fila arma el menú de siempre.
      const r = fila.getBoundingClientRect();
      fila.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 24, clientY: r.bottom }),
      );
      break;
    }
    case "F2":
      fila.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      break;
    default:
      return;
  }
  e.preventDefault();
}

/**
 * Una sola parada de Tab para todo el árbol (tabindex itinerante). Las filas
 * nacen con `tabIndex=-1` (`atributosDeFila`); acá se le da 0 a UNA: la que
 * tiene el foco, si no la última que lo tuvo, si no la nota abierta, si no la
 * primera. Corre después de cada render porque las ramas se abren y cierran:
 * la fila elegida puede haber dejado de existir.
 */
function useFocoItineranteArbol(arbolRef: React.MutableRefObject<HTMLDivElement | null>) {
  const ultimaRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    const filas = [...(arbolRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])];
    if (!filas.length) return;
    const elegida =
      filas.find((f) => f === document.activeElement) ??
      filas.find((f) => f.dataset.arbolId === ultimaRef.current) ??
      filas.find((f) => f.getAttribute("aria-selected") === "true") ??
      filas[0];
    for (const f of filas) f.tabIndex = f === elegida ? 0 : -1;
  });

  // Se engancha como `onFocus` del árbol (en React burbujea, como `focusin`):
  // la fila que recibe el foco —por teclado o por clic— pasa a ser la parada.
  const onFocusFila = useCallback(
    (e: React.FocusEvent<HTMLElement>) => {
      const fila = e.target as HTMLElement;
      if (fila.getAttribute("role") !== "treeitem") return;
      ultimaRef.current = fila.dataset.arbolId ?? null;
      for (const f of arbolRef.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? []) {
        f.tabIndex = f === fila ? 0 : -1;
      }
    },
    [arbolRef],
  );
  // La última fila que tuvo el foco es también el «elemento seleccionado» de
  // los comandos del explorador (`FUN-XL-04`, Parte 4).
  return { onFocusFila, ultimaFilaRef: ultimaRef };
}

/** Zona raíz: soltar aquí mueve a la raíz del vault; clic limpia la carpeta activa. */
function RootDropZone({
  children,
  onClearActive,
  arbolRef,
  onFocusFila,
}: {
  children: React.ReactNode;
  onClearActive: () => void;
  arbolRef: React.MutableRefObject<HTMLDivElement | null>;
  onFocusFila: (e: React.FocusEvent<HTMLElement>) => void;
}) {
  const drop = useDroppable({ id: "root" });
  return (
    <div
      ref={(el) => {
        drop.setNodeRef(el);
        arbolRef.current = el;
      }}
      role="tree"
      aria-label="Archivos del vault"
      className={drop.isOver ? `${styles.tree} ${styles.treeDropTarget}` : styles.tree}
      onKeyDown={navegarArbol}
      onFocus={onFocusFila}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClearActive();
      }}
    >
      {children}
    </div>
  );
}
