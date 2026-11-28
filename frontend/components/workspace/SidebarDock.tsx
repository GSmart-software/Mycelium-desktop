"use client";

import { Maximize2, Minimize2, X, type LucideIcon } from "lucide-react";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { SidebarNoteView } from "@/components/explorer/SidebarNoteView";
import { cerrarPestanaSinPerder } from "@/lib/conflictosAbiertos";
import { iconoDePestana, tituloDePestana } from "@/lib/pestanas";
import { esTabTerminal, termIdDe } from "@/lib/terminalBase";
import { findLeaf, useTabsStore } from "@/stores/tabsStore";
import { EXPLORER_TAB, useSidebarViewerStore } from "@/stores/sidebarViewerStore";
import { usePreferencesStore } from "@/stores/preferencesStore";
import { useTituloClaude } from "@/lib/claude/useNombresClaude";
import { useTerminalStore, varColorConsola } from "@/stores/terminalStore";
import { useVaultStore } from "@/stores/vaultStore";
import { propsDeSeparador } from "./separador";
import styles from "./SidebarDock.module.css";

/**
 * Dock del panel lateral (DEF-023 P3 generalizado): el panel izquierdo es,
 * además de la sección activa (explorador, búsqueda, tags, consolas…), un
 * ESPACIO DE PESTAÑAS: cualquier pestaña del workspace (nota, excalidraw, grafo,
 * terminal) puede arrastrarse aquí y anclarse, sin importar qué sección esté
 * activa. Dos disposiciones:
 * - `split`: la sección SIEMPRE arriba + las pestañas ancladas en una región
 *   inferior redimensionable.
 * - `full`: barra de pestañas arriba donde la sección ES una pestaña (su ícono)
 *   junto a las ancladas; la seleccionada ocupa todo el panel.
 * El contenido de la sección se mantiene MONTADO en ambos modos (se oculta, no
 * se desmonta) para no perder su estado.
 */
export function SidebarDock({
  icon: Icon,
  label,
  children,
}: {
  /** Ícono y nombre de la sección activa (para su pestaña en modo full). */
  icon: LucideIcon;
  label: string;
  children: ReactNode;
}) {
  const notas = useVaultStore((s) => s.notas);
  const tabs = useSidebarViewerStore((s) => s.tabs);
  const activeTab = useSidebarViewerStore((s) => s.activeTab);
  const docsHeight = useSidebarViewerStore((s) => s.docsHeight);
  const mode = useSidebarViewerStore((s) => s.mode);
  const activar = useSidebarViewerStore((s) => s.activar);
  const cerrar = useSidebarViewerStore((s) => s.cerrar);
  const toggleMode = useSidebarViewerStore((s) => s.toggleMode);
  const [dropActivo, setDropActivo] = useState(false);

  // Descartar pestañas ancladas cuyas notas ya no existen (borradas).
  useEffect(() => {
    if (notas.length > 0) {
      useSidebarViewerStore.getState().reconcile(new Set(notas.map((n) => n.id)));
    }
  }, [notas]);

  const sesionesTerminal = useTerminalStore((s) => s.sesiones);
  const iconosEnPestanas = usePreferencesStore((s) => s.prefs.iconosEnPestanas);
  // Título e ícono por tipo de pestaña, los mismos que en la barra de pestañas
  // del área de trabajo (`FUN-S-11`): salen de la misma tabla (`lib/pestanas.ts`).
  const tituloClaude = useTituloClaude();
  const tituloDe = (notaId: string) => tituloDePestana(notaId, notas, sesionesTerminal, tituloClaude);
  const iconoDe = (notaId: string) => iconoDePestana(notaId, notas);

  /** El color de la consola, atenuado si esta pestaña no es la que se ve. */
  const colorDe = (notaId: string, activa: boolean) => {
    if (!esTabTerminal(notaId)) return null;
    const color = varColorConsola(sesionesTerminal[termIdDe(notaId)]?.color);
    if (color === null) return null;
    return activa ? color : `color-mix(in srgb, ${color} 60%, transparent)`;
  };

  const hayDocs = tabs.length > 0;
  const activeEsDoc = tabs.includes(activeTab);
  const activeDoc = activeEsDoc ? activeTab : tabs[tabs.length - 1] ?? "";
  // Pestaña mostrada: en split, siempre la activa; en full, solo si la activa es
  // una anclada (si es la de la sección, se muestra la sección).
  const docMostrado = mode === "split" ? activeDoc : activeEsDoc ? activeTab : "";
  const seccionVisible = mode === "split" || !activeEsDoc;
  const mostrarDocFull = mode === "full" && activeEsDoc;

  // Ancla la pestaña del workspace que se esté arrastrando (drag nativo de la TabBar).
  function onDrop(e: React.DragEvent) {
    e.preventDefault();
    setDropActivo(false);
    const drag = useTabsStore.getState().dragging;
    if (!drag) return;
    const leaf = findLeaf(useTabsStore.getState().root, drag.srcPaneId);
    const tab = leaf?.tabs.find((t) => t.id === drag.tabId);
    useTabsStore.getState().setDragging(null);
    if (!tab) return;
    // Anclarla cierra la pestaña: si estaba en conflicto con el disco, primero
    // se pone a salvo lo del usuario (`DEF-138`).
    void cerrarPestanaSinPerder(drag.srcPaneId, drag.tabId).then((cerrada) => {
      if (cerrada) useSidebarViewerStore.getState().dock(tab.notaId);
    });
  }

  // Divisor (solo en split): arrastrar hacia ARRIBA agranda la región anclada.
  function onDivisorDown(e: React.PointerEvent) {
    e.preventDefault();
    const startY = e.clientY;
    const startH = useSidebarViewerStore.getState().docsHeight;
    function onMove(ev: PointerEvent) {
      useSidebarViewerStore.getState().setDocsHeight(startH + (startY - ev.clientY));
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  const botonModo = (
    <button
      type="button"
      className={styles.modeToggle}
      onClick={toggleMode}
      title={mode === "full" ? `Dividir con ${label}` : "Pantalla completa"}
      aria-label={mode === "full" ? "Dividir" : "Pantalla completa"}
    >
      {mode === "full" ? <Minimize2 size={13} aria-hidden /> : <Maximize2 size={13} aria-hidden />}
    </button>
  );

  const pestañaDoc = (notaId: string) => {
    const Icono = iconoDe(notaId);
    const color = colorDe(notaId, docMostrado === notaId);
    return (
    <div
      key={notaId}
      role="tab"
      aria-selected={docMostrado === notaId}
      draggable
      style={color ? ({ "--mic-tab-color": color } as CSSProperties) : undefined}
      className={[
        styles.tab,
        docMostrado === notaId ? styles.tabActive : "",
        color ? styles.tabConColor : "",
      ]
        .filter(Boolean)
        .join(" ")}
      title={tituloDe(notaId)}
      // Con el teclado (`FUN-XL-04`, Parte 5): se enfoca —con Tab la mostrada,
      // las demás con las pistas (F10)— y Enter o Espacio la muestran.
      tabIndex={docMostrado === notaId ? 0 : -1}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        activar(notaId);
      }}
      onClick={() => activar(notaId)}
      // Arrastrar la pestaña de vuelta al área de trabajo (DEF-023 P3).
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", notaId);
        e.dataTransfer.effectAllowed = "move";
        useTabsStore.getState().setDraggingSidebarNota(notaId);
      }}
      onDragEnd={() => useTabsStore.getState().setDraggingSidebarNota(null)}
    >
      {iconosEnPestanas && <Icono size={12} className={styles.tabIcono} aria-hidden />}
      <span className={styles.tabTitulo}>{tituloDe(notaId)}</span>
      <button
        type="button"
        className={styles.tabClose}
        aria-label={`Cerrar ${tituloDe(notaId)}`}
        onClick={(e) => {
          e.stopPropagation();
          cerrar(notaId);
        }}
      >
        <X size={12} aria-hidden />
      </button>
    </div>
    );
  };

  return (
    <div
      className={styles.dock}
      onDragOver={(e) => {
        if (!useTabsStore.getState().dragging) return;
        e.preventDefault();
        setDropActivo(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDropActivo(false);
      }}
      onDrop={onDrop}
    >
      {/* Modo full: barra de pestañas arriba con la sección como pestaña. */}
      {hayDocs && mode === "full" && (
        <div className={styles.tabBar} role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={!activeEsDoc}
            className={`${styles.tab} ${styles.tabSection} ${!activeEsDoc ? styles.tabActive : ""}`}
            title={label}
            onClick={() => activar(EXPLORER_TAB)}
          >
            <Icon size={15} aria-hidden />
          </button>
          {tabs.map(pestañaDoc)}
          {botonModo}
        </div>
      )}

      {/* Sección activa: siempre montada; oculta si no toca mostrarla. */}
      {/* `data-seccion-izquierda`: donde los comandos que abren una sección
          ponen el foco (`FUN-XL-04`, Parte 4). `data-titulo-seccion`: el
          nombre de la pista de F10 de esta sección («Explorador»). */}
      <div
        className={`${styles.sectionRegion} ${seccionVisible ? "" : styles.sectionOculta}`}
        data-seccion-izquierda
        data-titulo-seccion={label}
      >
        {children}
      </div>

      {/* Modo split: divisor + región de pestañas ancladas abajo. */}
      {hayDocs && mode === "split" && (
        <>
          <div
            className={styles.divisor}
            // Con el teclado (`FUN-XL-04`, Parte 7): ↑ agranda el visor, como
            // arrastrar hacia arriba. El máximo deja lugar a la sección.
            {...propsDeSeparador({
              etiqueta: "Ajustar el tamaño del visor",
              valor: docsHeight,
              min: 120,
              max: Math.max(120, (typeof window === "undefined" ? 800 : window.innerHeight) - 200),
              orientacion: "horizontal",
              invertido: true,
              paso: 10,
              pasoGrande: 50,
              alCambiar: (v) => useSidebarViewerStore.getState().setDocsHeight(v),
            })}
            onPointerDown={onDivisorDown}
          />
          <div className={styles.docsRegion} style={{ height: `${docsHeight}px` }}>
            <div className={styles.tabBar} role="tablist">
              {tabs.map(pestañaDoc)}
              {botonModo}
            </div>
            <div className={styles.docBody}>
              {docMostrado && <SidebarNoteView key={docMostrado} notaId={docMostrado} />}
            </div>
          </div>
        </>
      )}

      {/* Modo full: cuerpo de la pestaña anclada (en lugar de la sección). */}
      {mostrarDocFull && (
        <div className={styles.docBody}>
          <SidebarNoteView key={docMostrado} notaId={docMostrado} />
        </div>
      )}

      {dropActivo && <div className={styles.dropHint}>Suelta para abrir aquí</div>}
    </div>
  );
}
