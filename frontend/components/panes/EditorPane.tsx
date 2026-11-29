"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { BaseView } from "@/components/bases/BaseView";
import { CanvasView } from "@/components/canvas/CanvasView";
import { DrawioView } from "@/components/drawio/DrawioView";
import { RelinkView } from "@/components/enlaces/RelinkView";
import { CalendarioVista } from "@/components/recordatorios/CalendarioVista";
import { SaludVista } from "@/components/salud/SaludVista";
import { ExcalidrawFileEditor } from "@/components/editor/ExcalidrawFileEditor";
import { NoteEditor } from "@/components/editor/NoteEditor";
import { GraphView } from "@/components/graph/GraphView";
import { VisorArchivo } from "@/components/visor/VisorArchivo";
import { rutaDeTabArchivo } from "@/lib/otrosArchivos";
import { tipoDePestana } from "@/lib/pestanas";
import { termIdDe } from "@/lib/terminalBase";
import { sesionDeTab } from "@/lib/claude/pestana";
import { useTabsStore, type LeafPane, type SplitEdge } from "@/stores/tabsStore";
import { useSidebarViewerStore } from "@/stores/sidebarViewerStore";
import { useVaultStore } from "@/stores/vaultStore";
import { LinkedPreviewPane } from "./LinkedPreviewPane";
import { TabBar } from "./TabBar";
import styles from "./panes.module.css";

// La consola se carga cuando se muestra una: TerminalView trae xterm, y este
// componente está siempre montado (ver lib/terminalBase.ts).
const TerminalView = dynamic(
  async () => (await import("@/components/terminal/TerminalView")).TerminalView,
  { ssr: false },
);

// La pestaña de Claude (`FUN-XL-06`) también se carga cuando se muestra una.
const PestanaClaude = dynamic(async () => (await import("@/components/claude/PestanaClaude")).default, {
  ssr: false,
});

/** Pane hoja: tab bar propio + editor de la pestaña activa (HU-25 CA2). */
export function EditorPane({ pane }: { pane: LeafPane }) {
  const router = useRouter();
  const activePaneId = useTabsStore((s) => s.activePaneId);
  const dragging = useTabsStore((s) => s.dragging);
  const draggingNota = useTabsStore((s) => s.draggingNota);
  const notaDropTarget = useTabsStore((s) => s.notaDropTarget);
  const draggingSidebarNota = useTabsStore((s) => s.draggingSidebarNota);
  const setActivePane = useTabsStore((s) => s.setActivePane);
  const splitWithTab = useTabsStore((s) => s.splitWithTab);

  const isActive = activePaneId === pane.id;
  const activeTab = pane.tabs.find((t) => t.id === pane.activeTabId) ?? null;
  const activeTipo = useVaultStore((s) =>
    activeTab ? s.notas.find((n) => n.id === activeTab.notaId)?.tipo ?? "markdown" : null,
  );
  // Qué pestaña es (`lib/pestanas.ts`): los sentinela se resuelven antes que el
  // tipo de nota, porque ninguno tiene fila en `notas`.
  const pestana = activeTab ? tipoDePestana(activeTab.notaId) : null;

  return (
    <section
      className={isActive ? `${styles.pane} ${styles.paneActive}` : styles.pane}
      // Cada panel de la división es una zona del teclado (`FUN-XL-04`): F6
      // la recorre y lleva el borde cuando tiene el foco.
      data-zona="panel"
      onPointerDownCapture={() => {
        if (!isActive) setActivePane(pane.id);
      }}
      // El panel activo sigue al foco, no solo al puntero (`FUN-XL-04`): llegar
      // con Tab, F6 o Ctrl+Alt+←/→ a otro panel lo activa, y Ctrl+W, Ctrl+Tab
      // y compañía actúan sobre él. Un `focus` no interrumpe un arrastre.
      onFocusCapture={() => {
        if (useTabsStore.getState().activePaneId !== pane.id) setActivePane(pane.id);
      }}
    >
      <TabBar pane={pane} />
      {/* data-pane-id: el explorador ubica este cuerpo por geometría al arrastrar
          una nota (DEF-023 P2), usando el tracking de puntero de dnd-kit.
          data-documento + tabIndex=-1: el documento del panel (`FUN-XL-04`).
          Con el foco en él mismo está SELECCIONADO (modo navegar: Enter entra a
          escribir); con el foco adentro, se está escribiendo (Esc sale). */}
      <div
        className={styles.paneBody}
        data-pane-id={pane.id}
        data-documento=""
        tabIndex={-1}
        role="group"
        aria-label={activeTab ? "Documento" : "Panel vacío"}
      >
        {pane.linkedTo !== null ? (
          <LinkedPreviewPane pane={pane} />
        ) : activeTab && pestana === "grafo" ? (
          <GraphView key={activeTab.id} />
        ) : activeTab && pestana === "enlaces" ? (
          <RelinkView key={activeTab.id} />
        ) : activeTab && pestana === "calendario" ? (
          <CalendarioVista key={activeTab.id} />
        ) : activeTab && pestana === "salud" ? (
          <SaludVista key={activeTab.id} />
        ) : activeTab && pestana === "bandeja" ? (
          // La Bandeja personal (`FUN-L-33`): el editor de notas, que lee y
          // guarda por los comandos de Rust de ese archivo (`lib/api.ts`).
          <NoteEditor
            key={activeTab.id}
            notaId={activeTab.notaId}
            instanceId={activeTab.id}
            paneId={pane.id}
            isActivePane={isActive}
          />
        ) : activeTab && pestana === "terminal" ? (
          <TerminalView key={activeTab.notaId} termId={termIdDe(activeTab.notaId)} />
        ) : activeTab && pestana === "claude" ? (
          // Cerrarla no termina la sesión, como la consola. `key` por pestaña:
          // cambiar de sesión en la misma pestaña («Abrir aquí») la redibuja.
          <PestanaClaude
            key={activeTab.id}
            sesion={sesionDeTab(activeTab.notaId)}
            tabId={activeTab.id}
            paneId={pane.id}
          />
        ) : activeTab && pestana === "archivo" ? (
          <VisorArchivo
            key={activeTab.notaId}
            ruta={rutaDeTabArchivo(activeTab.notaId)}
            isActivePane={isActive}
          />
        ) : activeTab && activeTipo === "excalidraw" ? (
          <ExcalidrawFileEditor key={activeTab.id} notaId={activeTab.notaId} />
        ) : activeTab && activeTipo === "base" ? (
          // `instanceId` es la PESTAÑA, no el archivo (`DEF-085`): dos pestañas del
          // mismo `.base` pueden estar mirando vistas distintas.
          <BaseView key={activeTab.id} notaId={activeTab.notaId} instanceId={activeTab.id} />
        ) : activeTab && activeTipo === "canvas" ? (
          <CanvasView key={activeTab.id} notaId={activeTab.notaId} />
        ) : activeTab && activeTipo === "drawio" ? (
          // `instanceId` es la PESTAÑA, no el archivo: es la clave con la que el
          // editor sobrevive a cambiar de pestaña y muere al cerrarla.
          <DrawioView key={activeTab.id} notaId={activeTab.notaId} instanceId={activeTab.id} />
        ) : activeTab ? (
          <NoteEditor
            key={activeTab.id}
            notaId={activeTab.notaId}
            instanceId={activeTab.id}
            paneId={pane.id}
            isActivePane={isActive}
          />
        ) : (
          <div className={styles.emptyState}>
            <p className={styles.emptyTitle}>Abre una nota desde el explorador</p>
            <p className={styles.emptyHint}>
              Tu red de conocimiento crece desde el panel izquierdo.
            </p>
          </div>
        )}

        {/* Zonas de drop en los bordes para crear splits al arrastrar una PESTAÑA
            (drag nativo HTML5, HU-25 CA9 / HU-26 CA1-2). */}
        {dragging && (
          <DropZones
            onDrop={(edge) => {
              const drag = useTabsStore.getState().dragging;
              if (!drag) return;
              splitWithTab(drag.srcPaneId, drag.tabId, pane.id, edge);
              const nid = useTabsStore.getState().activeNotaId();
              router.replace(nid ? `/workspace?note=${nid}` : "/workspace");
            }}
          />
        )}

        {/* Al arrastrar una NOTA del explorador (DEF-023 P2): previo visual de la
            zona objetivo (mitad para dividir, todo para abrir como pestaña). Es
            solo visual (pointer-events:none); el explorador calcula la zona por
            geometría con el tracking de dnd-kit y la publica en `notaDropTarget`. */}
        {draggingNota && notaDropTarget?.paneId === pane.id && (
          <div className={`${styles.noteDropHint} ${styles[`nd_${notaDropTarget.edge}`]}`} />
        )}

        {/* Devolver al workspace un documento anclado en el explorador (DEF-023 P3):
            zona nativa que cubre el pane; al soltar, abre la nota aquí y la quita del
            explorador. */}
        {draggingSidebarNota && (
          <div
            className={styles.sidebarReturnZone}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const nid = useTabsStore.getState().draggingSidebarNota;
              useTabsStore.getState().setDraggingSidebarNota(null);
              if (!nid) return;
              useTabsStore.getState().openNotaInPane(nid, pane.id);
              useSidebarViewerStore.getState().cerrar(nid);
              router.replace(`/workspace?note=${nid}`);
            }}
          >
            Abrir aquí
          </div>
        )}
      </div>
    </section>
  );
}

const EDGES: SplitEdge[] = ["top", "bottom", "left", "right"];

function DropZones({ onDrop }: { onDrop: (edge: SplitEdge) => void }) {
  const [hover, setHover] = useState<SplitEdge | null>(null);

  return (
    <>
      {EDGES.map((edge) => (
        <div
          key={edge}
          data-edge={edge}
          className={`${styles.dropZone} ${styles[`dropZone_${edge}`]} ${
            hover === edge ? styles.dropZoneHover : ""
          }`}
          onDragOver={(e) => {
            e.preventDefault();
            setHover(edge);
          }}
          onDragLeave={() => setHover(null)}
          onDrop={(e) => {
            e.preventDefault();
            setHover(null);
            onDrop(edge);
          }}
        />
      ))}
    </>
  );
}
