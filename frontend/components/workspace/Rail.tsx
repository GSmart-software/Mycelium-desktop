"use client";

import {
  Bot,
  CalendarDays,
  CircleDot,
  Files,
  HeartPulse,
  Search,
  Settings,
  Terminal,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { usePanelLayoutStore, type RailSection } from "@/stores/panelLayoutStore";
import { GRAPH_TAB_ID } from "@/lib/pestanas";
import { useTabsStore } from "@/stores/tabsStore";
import { useUiStore } from "@/stores/uiStore";
import { useSesionesIaStore } from "@/stores/sesionesIaStore";
import { hayAvisoInstrucciones, useInstruccionesIaStore } from "@/stores/instruccionesIaStore";
import { IconoGrafo } from "./IconoGrafo";
import { enfocarOAbrirClaude } from "@/lib/claude/acciones";
import { filaEspera, queEspera } from "@/lib/claude/estado";
import { IconoClaude } from "@/lib/claude/icono";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import styles from "./Rail.module.css";

const TOP_ITEMS: { section: RailSection; icon: LucideIcon; label: string }[] = [
  { section: "explorer", icon: Files, label: "Explorador" },
  { section: "search", icon: Search, label: "Búsqueda global" },
  // Tags sale del rail hasta que la vista exista: era un aviso de «planificada
  // para una versión futura» en el tercer lugar del rail (critique 2026-09-19).
  // Plantillas de notas (FUN-M-03): un clic en una Espora crea la nota.
  { section: "esporas", icon: CircleDot, label: "Esporas" },
  // Calendario de recordatorios (FUN-L-22): el panel es la vista compacta; desde
  // ahí se abre como pestaña.
  { section: "calendario", icon: CalendarDays, label: "Calendario" },
  // Salud del vault (FUN-L-30): enlaces rotos, huérfanas y títulos duplicados,
  // cada uno con un clic a la nota y la línea. Junto a las herramientas de
  // contenido, antes del grafo: es otra forma de mirar la red.
  { section: "salud", icon: HeartPulse, label: "Salud del vault" },
];

// Registro de actividad de la IA (FUN-L-09): lo que hizo Claude Code por el
// MCP de control, con Deshacer, y el estado del canal. Va último del grupo, después
// de las consolas (pedido del usuario, 2026-10-03).
const ACTIVIDAD = { section: "actividad" as RailSection, icon: Bot, label: "Actividad de la IA" };

const BOTTOM_ITEMS: { section: RailSection; icon: LucideIcon; label: string }[] = [
  { section: "trash", icon: Trash2, label: "Papelera" },
];

/**
 * Rail de íconos persistente (HU-28): dos grupos separados por un spacer,
 * toggle del panel izquierdo, nunca colapsa.
 */
export function Rail() {
  const router = useRouter();
  const activeSection = usePanelLayoutStore((s) => s.activeSection);
  const toggleSection = usePanelLayoutStore((s) => s.toggleSection);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);

  // El grafo se abre como ventana en el área de panes (estilo Obsidian).
  const openGraph = () => {
    useTabsStore.getState().openNote(GRAPH_TAB_ID);
    router.replace(`/workspace?note=${GRAPH_TAB_ID}`);
  };

  // Cuántas sesiones de IA están conectadas (`FUN-L-31`): un número discreto
  // sobre el ícono de la actividad, y quiénes en el título.
  const sesionesIa = useSesionesIaStore((s) => s.sesiones);
  const conectadas = Object.values(sesionesIa);
  // Las instrucciones de IA del vault, más viejas que las de la app (`FUN-S-45`):
  // un punto en el ícono, para que se vea aunque el panel esté cerrado.
  const avisoInstrucciones = useInstruccionesIaStore(hayAvisoInstrucciones);
  const tituloActividad =
    (conectadas.length === 0
      ? ACTIVIDAD.label
      : `${ACTIVIDAD.label} · ${conectadas.length === 1 ? "1 sesión conectada" : `${conectadas.length} sesiones conectadas`}: ` +
        conectadas.map((s) => s.tarea ?? `${s.id} (sin tarea declarada)`).join("; ")) +
    (avisoInstrucciones ? " · Las instrucciones de IA de este vault están desactualizadas" : "");

  // Las sesiones de Claude que esperan al usuario (`FUN-XL-06`): un punto
  // ámbar en su botón, como el de las instrucciones viejas (`FUN-S-45`).
  // Sobre las filas (`filas`), que no cambian con cada evento de una sesión (`DEF-221`).
  const esperanClaude = usePanelClaude((s) => Object.values(s.filas).filter(filaEspera).length);
  const primeraQueEspera = usePanelClaude((s) => {
    const f = Object.values(s.filas).find(filaEspera);
    return f ? `${f.titulo} ${queEspera(f)}` : "";
  });
  const tituloClaude =
    "Claude (Ctrl+Shift+A)" +
    (esperanClaude === 1
      ? ` · ${primeraQueEspera}`
      : esperanClaude > 1
        ? ` · ${esperanClaude} sesiones esperan tu permiso`
        : "");

  // `.claude/` no pasa por el watcher: al volver a la ventana se relee, por si
  // las instrucciones se actualizaron desde otra ventana o a mano.
  useEffect(() => {
    let ultima = 0;
    const alEnfocar = () => {
      if (Date.now() - ultima < 10_000) return;
      ultima = Date.now();
      void useInstruccionesIaStore.getState().comprobar();
    };
    window.addEventListener("focus", alEnfocar);
    return () => window.removeEventListener("focus", alEnfocar);
  }, []);

  const renderButton = (
    { section, icon: Icon, label }: (typeof TOP_ITEMS)[number],
    titulo = label,
    insignia = 0,
    punto = false,
  ) => (
    <button
      key={section}
      type="button"
      className={styles.button}
      aria-pressed={activeSection === section}
      aria-label={titulo}
      title={titulo}
      onClick={() => toggleSection(section)}
    >
      <Icon size={20} aria-hidden />
      {insignia > 0 && (
        <span className={styles.insignia} aria-hidden>
          {insignia > 9 ? "9+" : insignia}
        </span>
      )}
      {punto && <span className={styles.puntoAviso} data-con-insignia={insignia > 0 || undefined} aria-hidden />}
    </button>
  );

  return (
    <nav className={styles.rail} aria-label="Navegación principal" data-zona="rail">
      <div className={styles.group}>
        {TOP_ITEMS.map((item) => renderButton(item))}
        <button
          type="button"
          className={styles.button}
          aria-label="Grafo de conexiones"
          title="Grafo de conexiones"
          onClick={openGraph}
        >
          <IconoGrafo size={20} />
        </button>
        {/* Panel de consolas (FUN-L-07): crear, reabrir o finalizar shells. */}
        <button
          type="button"
          className={styles.button}
          aria-pressed={activeSection === "terminal"}
          aria-label="Consolas"
          title="Consolas"
          onClick={() => toggleSection("terminal")}
        >
          <Terminal size={20} aria-hidden />
        </button>
        {/* El panel de Claude (`FUN-XL-06`): enfoca la última pestaña de Claude
            usada o abre una. */}
        <button
          type="button"
          className={styles.button}
          aria-label={tituloClaude}
          title={tituloClaude}
          onClick={() => enfocarOAbrirClaude((url) => router.replace(url))}
        >
          <IconoClaude size={20} aria-hidden />
          {esperanClaude > 0 && <span className={styles.puntoAviso} aria-hidden />}
        </button>
        {renderButton(ACTIVIDAD, tituloActividad, conectadas.length, avisoInstrucciones)}
      </div>
      <div className={styles.spacer} />
      <div className={styles.group}>
        {BOTTOM_ITEMS.map((item) => renderButton(item))}
        <button
          type="button"
          className={styles.button}
          aria-label="Configuración"
          title="Configuración (Ctrl+,)"
          onClick={() => setSettingsOpen(true)}
        >
          <Settings size={20} aria-hidden />
        </button>
      </div>
    </nav>
  );
}
