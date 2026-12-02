"use client";
/**
 * El panel izquierdo de la pestaña de Claude (`FUN-XL-06`, spec § 3.3): las
 * sesiones, una red que nace del vault. Los subagentes ya no van aquí sino al
 * final de la conversación (`DEF-222`, `conversacion/Subagentes.tsx`); una
 * sesión que no es la actual los cuenta en su línea de estado («Esperando a 2
 * agentes»).
 *
 * - Se oculta entero a una tira de 48px (◂, o Ctrl+Shift+E) con un nodo por
 *   sesión. En angosto (< 680px) es esa columna.
 * - Abrir una sesión: clic (aquí), Ctrl+clic o clic medio (pestaña nueva),
 *   Ctrl+Alt+clic (al lado) y el menú contextual. La misma sesión no se abre
 *   dos veces: si ya tiene pestaña, se enfoca.
 */
import { ChevronLeft, ChevronRight, Plus, RefreshCw } from "lucide-react";
import { useMemo, useState, type KeyboardEvent, type MouseEvent } from "react";
import { ContextMenu, type MenuItem } from "@/components/explorer/ContextMenu";
import {
  abiertaEnOtra,
  abrirSesion,
  borrarSesion,
  nuevaSesion,
  renombrarSesion,
  retomar,
  refrescarSesiones,
  terminarSesion,
  textoBorrarSesion,
  textoListaRecargada,
  type ModoAbrir,
  type Navegar,
  type Origen,
} from "@/lib/claude/acciones";
import { alMinuto, estaViva, filaConReloj, lineaDeFila, type FilaSesion, type Tono } from "@/lib/claude/estado";
import { haceCuanto } from "@/lib/ia/sesion/formato";
import { esBorrador } from "@/lib/claude/pestana";
import { tituloElegido } from "@/lib/claude/titulo";
import type { IdAgente, IdSesion } from "@/lib/ia/sesion/protocolo";
import { useClaudeUi } from "@/stores/claudeUiStore";
import { avisar } from "@/stores/avisosStore";
import { useConfirmarStore } from "@/stores/confirmarStore";
import { porDecidirAbiertas } from "@/lib/ia/sesion/tableroLogica";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import { useTablero } from "@/stores/tableroStore";
import { useTabsStore } from "@/stores/tabsStore";
import styles from "./PanelSesiones.module.css";
import { useMinuto } from "./useMinuto";

type Props = {
  sesion: IdSesion;
  origen: Origen;
  /** El subagente que se está viendo en el centro, o `null`. */
  agente: IdAgente | null;
  onAbrirAgente: (agente: IdAgente | null) => void;
  /** Oculto a la tira (por el usuario o por el ancho). */
  tira: boolean;
  /** < 680px: la tira no se puede desplegar. */
  angosto: boolean;
  onPlegar: (plegado: boolean) => void;
  navegar?: Navegar;
  /** En una ventana desprendida no hay pestañas: abrir otra sesión la desprende. */
  ventanaPropia?: boolean;
};

/** Lo que tarda la vuelta del ícono de Recargar (la misma que en el CSS). */
const VUELTA_MS = 600;

/** Una sesión como la dibuja la red. */
type Fila = {
  id: IdSesion;
  titulo: string;
  linea: string;
  tono: Tono;
  permisos: number;
  viva: boolean;
  dondeMas: "" | "pestana" | "ventana";
  /** La línea cambia con la hora («hace X», lo que lleva, «sin novedades»): se renueva con el reloj (`useMinuto`). */
  relativa?: boolean;
};

function filaDeVista(v: FilaSesion, ahora: number): Omit<Fila, "dondeMas" | "viva"> {
  return { id: v.id, titulo: v.titulo, linea: lineaDeFila(v, ahora), tono: v.tono, permisos: v.permisos, relativa: filaConReloj(v) };
}

export function PanelSesiones({
  sesion,
  origen,
  agente,
  onAbrirAgente,
  tira,
  angosto,
  onPlegar,
  navegar,
  ventanaPropia = false,
}: Props) {
  const resumenes = useClaudeUi((s) => s.resumenes);
  const desprendidas = useClaudeUi((s) => s.desprendidas);
  const lanzadas = useClaudeUi((s) => s.lanzadas);
  const demos = usePanelClaude((s) => s.demos);
  // El resumen de cada sesión, no la vista: cambia cuando cambia lo que dice la
  // red, no con cada evento (`DEF-221`).
  const vistas = usePanelClaude((s) => s.filas);
  // «2 por decidir» en la línea de estado: de los tableros cargados en esta ventana.
  const tableros = useTablero((s) => s.tableros);
  const porDecidir = useMemo(() => {
    const n: Record<IdSesion, number> = {};
    for (const [id, t] of Object.entries(tableros)) {
      const k = porDecidirAbiertas(t).length;
      if (k) n[id] = k;
    }
    return n;
  }, [tableros]);
  // Las pestañas, para «en otra pestaña»: basta con saber qué ids hay.
  const root = useTabsStore((s) => s.root);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [hayRelativas, setHayRelativas] = useState(false);
  // La lista no se vigila sola: se pide al abrir y con este botón (`DEF-230`,
  // decisión del usuario: nada de comprobaciones en segundo plano).
  // Mientras lee, el botón queda deshabilitado y su ícono da una vuelta; al
  // terminar, un aviso cuenta cuántas hay o por qué no se pudo (`DEF-235`).
  // La vuelta dura lo mismo aunque la lista llegue antes: si no, no se ve.
  const [recargando, setRecargando] = useState(false);
  const recargar = () => {
    if (recargando) return;
    setRecargando(true);
    void Promise.all([refrescarSesiones(), new Promise((r) => setTimeout(r, VUELTA_MS))]).then(([r]) => {
      setRecargando(false);
      avisar(textoListaRecargada(r));
    });
  };
  // El reloj de «hace X» y de lo que lleva cada sesión (`FUN-M-64`) corre solo
  // con las líneas a la vista (no plegado a la tira): uno para todas las filas.
  const ahora = useMinuto(hayRelativas && !tira);

  // ── Las sesiones ──
  const { vivas, anteriores } = useMemo(() => {
    const porId = new Map<IdSesion, Fila>();
    for (const r of resumenes) {
      const v = vistas[r.id];
      const base = v
        ? { ...filaDeVista(v, ahora), titulo: tituloElegido(v.titulo, r.titulo) }
        : { id: r.id, titulo: r.titulo, linea: r.viva ? "Lista" : haceCuanto(r.actualizada, ahora), tono: "quieta" as Tono, permisos: 0, relativa: !r.viva };
      porId.set(r.id, { ...base, viva: estaViva({ estado: v?.estado, lanzada: false, demo: false, enLista: r.viva }), dondeMas: "" });
    }
    for (const v of Object.values(vistas)) {
      const viva = estaViva({ estado: v.estado, lanzada: lanzadas[v.id] !== undefined, demo: demos[v.id] !== undefined, enLista: false });
      if (!porId.has(v.id)) porId.set(v.id, { ...filaDeVista(v, ahora), viva, dondeMas: "" });
      else if (viva) porId.set(v.id, { ...porId.get(v.id)!, viva: true });
    }
    if (esBorrador(sesion) && !porId.has(sesion)) {
      porId.set(sesion, { id: sesion, titulo: "Nueva sesión", linea: "Sin empezar", tono: "quieta", permisos: 0, viva: true, dondeMas: "" });
    }
    const filas = [...porId.values()].map((f) => ({
      ...f,
      dondeMas: (desprendidas[f.id] ? "ventana" : f.id !== sesion && abiertaEnOtra(f.id, origen) ? "pestana" : "") as Fila["dondeMas"],
    }));
    // Por el último evento, al minuto (`FilaSesion.orden`): dos sesiones que
    // trabajan a la vez no se turnan el primer lugar con cada evento.
    const ordenar = (a: Fila, b: Fila) =>
      (vistas[b.id]?.orden ?? alMinuto(resumenes.find((r) => r.id === b.id)?.actualizada ?? 0)) -
      (vistas[a.id]?.orden ?? alMinuto(resumenes.find((r) => r.id === a.id)?.actualizada ?? 0));
    return {
      vivas: filas.filter((f) => f.viva || f.id === sesion).sort(ordenar),
      anteriores: filas.filter((f) => !f.viva && f.id !== sesion).sort(ordenar),
    };
    // `origen` y las pestañas cambian el «en otra pestaña»; `ahora`, el «hace X».
  }, [resumenes, vistas, lanzadas, demos, desprendidas, sesion, origen, root, ahora]);

  // ¿Hay algo que cambie con la hora en lo que se muestra? (Las anteriores se muestran hasta 20.)
  const relativas = vivas.some((f) => f.relativa) || anteriores.slice(0, 20).some((f) => f.relativa);
  if (relativas !== hayRelativas) setHayRelativas(relativas);

  const modoDeClic = (e: MouseEvent): Exclude<ModoAbrir, "ventana"> =>
    e.ctrlKey && e.altKey ? "lado" : e.ctrlKey || e.metaKey || e.button === 1 ? "nueva" : "aqui";

  const abrir = (id: IdSesion, modo: ModoAbrir) => {
    if (id === sesion && modo === "aqui") {
      onAbrirAgente(null);
      return;
    }
    // En una ventana desprendida no hay pestañas: otra sesión va a su ventana.
    void abrirSesion(id, ventanaPropia ? "ventana" : modo, origen, navegar);
  };

  const itemsDeSesion = (f: Fila): MenuItem[] => {
    const items: MenuItem[] = [];
    if (f.dondeMas === "pestana" || f.dondeMas === "ventana") {
      items.push(
        { label: f.dondeMas === "ventana" ? "Ya está abierta en otra ventana" : "Ya está abierta en otra pestaña", disabled: true },
        { label: f.dondeMas === "ventana" ? "Ir a su ventana" : "Ir a su pestaña", onClick: () => abrir(f.id, "aqui") },
      );
    } else if (f.id !== sesion) {
      items.push(
        { label: "Abrir aquí", disabled: ventanaPropia, onClick: () => abrir(f.id, "aqui") },
        { label: "Abrir en una pestaña nueva", disabled: ventanaPropia, onClick: () => abrir(f.id, "nueva") },
        { label: "Abrir al lado", disabled: ventanaPropia, onClick: () => abrir(f.id, "lado") },
        { label: "Abrir en otra ventana", disabled: esBorrador(f.id), onClick: () => abrir(f.id, "ventana") },
      );
    }
    if (!esBorrador(f.id)) {
      if (!f.viva) items.push({ label: "Retomar", separadorAntes: items.length > 0, onClick: () => void retomar(f.id) });
      items.push({
        label: "Renombrar",
        separadorAntes: items.length > 0 && f.viva,
        onClick: () => {
          const titulo = window.prompt("Nombre de la sesión:", f.titulo);
          if (titulo) void renombrarSesion(f.id, titulo);
        },
      });
      if (f.viva) {
        items.push({
          label: "Terminar sesión",
          danger: true,
          onClick: () =>
            void useConfirmarStore
              .getState()
              .preguntar(`¿Terminar la sesión «${f.titulo}»? Claude Code se cierra; la conversación queda.`, "Terminar")
              .then((ok) => { if (ok) void terminarSesion(f.id); }),
        });
      }
      items.push({
        label: "Borrar sesión",
        danger: true,
        separadorAntes: !f.viva,
        disabled: ventanaPropia,
        title: ventanaPropia ? "Desde la ventana de Mycelium" : "Borra la conversación, su tablero y la sesión de Claude Code",
        onClick: () =>
          void useConfirmarStore
            .getState()
            .preguntar(textoBorrarSesion(f.titulo), "Borrar")
            .then((ok) => { if (ok) void borrarSesion(f.id); }),
      });
    }
    return items;
  };

  const tituloFila = (f: Fila) =>
    `${f.titulo} · ${f.linea}${f.dondeMas === "pestana" ? " · en otra pestaña" : f.dondeMas === "ventana" ? " · en otra ventana" : ""}${
      f.permisos ? ` · ${f.permisos === 1 ? "1 permiso pendiente" : `${f.permisos} permisos pendientes`}` : ""
    }`;

  const alClic = (f: Fila) => (e: MouseEvent) => {
    e.preventDefault();
    abrir(f.id, modoDeClic(e));
  };
  const alAux = (f: Fila) => (e: MouseEvent) => {
    if (e.button !== 1) return;
    e.preventDefault();
    abrir(f.id, "nueva");
  };
  const alMenu = (f: Fila) => (e: MouseEvent) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, items: itemsDeSesion(f) });
  };
  const alTeclaFila = (f: Fila) => (e: KeyboardEvent) => {
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      setMenu({ x: r.left + 12, y: r.bottom, items: itemsDeSesion(f) });
    }
  };

  const nueva = (e: MouseEvent) => {
    if (ventanaPropia) {
      // Una sesión nueva necesita una pestaña: va a la ventana de Mycelium.
      return;
    }
    nuevaSesion(e.ctrlKey || e.metaKey || e.button === 1 ? "nueva" : "aqui", origen, navegar);
  };

  const menuFlotante = menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />;

  // ── La tira (oculto, o angosto) ──
  if (tira) {
    return (
      <nav className={`${styles.red} ${styles.tira} mic-claude-sesiones`} aria-label="Sesiones (plegado)" data-seccion-claude="sesiones">
        {!angosto && (
          <button
            type="button"
            className={styles.icbtn}
            title="Mostrar las sesiones (Ctrl+Shift+E)"
            aria-label="Mostrar las sesiones"
            onClick={() => onPlegar(false)}
          >
            <ChevronRight size={14} aria-hidden />
          </button>
        )}
        <span className={styles.tiraSep} aria-hidden />
        {vivas.map((f) => (
          <button
            key={f.id}
            type="button"
            className={styles.tn}
            data-ses-fila=""
            data-tono={f.tono}
            data-actual={f.id === sesion && !agente ? "" : undefined}
            title={tituloFila(f)}
            aria-label={tituloFila(f)}
            aria-current={f.id === sesion && !agente ? "true" : undefined}
            onClick={alClic(f)}
            onAuxClick={alAux(f)}
            onMouseDown={(e) => e.button === 1 && e.preventDefault()}
            onContextMenu={alMenu(f)}
            onKeyDown={alTeclaFila(f)}
          >
            <span className={styles.nodo} />
            {f.permisos > 0 && <span className={styles.badgeAviso}>{f.permisos}</span>}
          </button>
        ))}
        <button type="button" className={`${styles.tn} ${styles.nuevaN}`} title={ventanaPropia ? "Nueva sesión: desde la ventana de Mycelium" : "Nueva sesión (Ctrl+N)"} aria-label="Nueva sesión" disabled={ventanaPropia} onClick={nueva} onAuxClick={nueva}>
          <Plus size={15} aria-hidden />
        </button>
        {menuFlotante}
      </nav>
    );
  }

  const filaSesion = (f: Fila, anterior = false) => (
    <div key={f.id} className={styles.filaSes}>
      <button
        type="button"
        className={styles.ses}
        data-ses-fila={anterior ? undefined : ""}
        data-tono={anterior ? "anterior" : f.tono}
        aria-current={f.id === sesion && !agente ? "true" : undefined}
        title={tituloFila(f)}
        onClick={alClic(f)}
        onAuxClick={alAux(f)}
        onMouseDown={(e) => e.button === 1 && e.preventDefault()}
        onContextMenu={alMenu(f)}
        onKeyDown={alTeclaFila(f)}
      >
        <span className={styles.nodo} />
        <b>{f.titulo}</b>
        {f.permisos > 0 && (
          <span className={styles.num} aria-label={f.permisos === 1 ? "1 permiso pendiente" : `${f.permisos} permisos pendientes`}>
            {f.permisos}
          </span>
        )}
        <small data-tono={f.tono}>
          {f.linea}
          {porDecidir[f.id] ? <span className={styles.porDecidir}> · {porDecidir[f.id]} por decidir</span> : null}
          {f.dondeMas === "pestana" ? " · en otra pestaña" : f.dondeMas === "ventana" ? " · en otra ventana" : ""}
        </small>
      </button>
      {anterior && (
        <button type="button" className={styles.retomar} onClick={() => void retomar(f.id).then(() => abrir(f.id, "aqui"))}>
          Retomar
        </button>
      )}
    </div>
  );

  return (
    <nav className={`${styles.red} mic-claude-sesiones`} aria-label="Sesiones" data-seccion-claude="sesiones">
      <div className={styles.cab}>
        <h2>Sesiones</h2>
        <button type="button" className={styles.nueva} title={ventanaPropia ? "Nueva sesión: desde la ventana de Mycelium" : "Nueva sesión (Ctrl+N)"} aria-label="Nueva sesión" disabled={ventanaPropia} onClick={nueva} onAuxClick={nueva}>
          <Plus size={15} aria-hidden />
        </button>
        <button
          type="button"
          className={`${styles.icbtn} ${recargando ? styles.recargando : ""}`}
          title={recargando ? "Leyendo la lista de sesiones…" : "Recargar la lista de sesiones del vault"}
          aria-label={recargando ? "Leyendo la lista de sesiones" : "Recargar la lista de sesiones"}
          aria-busy={recargando}
          disabled={recargando}
          onClick={recargar}
        >
          <RefreshCw size={14} aria-hidden />
        </button>
        <button
          type="button"
          className={styles.icbtn}
          title="Ocultar el panel (Ctrl+Shift+E)"
          aria-label="Ocultar el panel"
          onClick={() => onPlegar(true)}
        >
          <ChevronLeft size={14} aria-hidden />
        </button>
      </div>
      <div className={styles.raiz}>
        <span className={styles.nodoRaiz} />
        <span>Mycelium</span>
      </div>
      <div className={styles.lista}>
        {vivas.map((f) => filaSesion(f))}
        {anteriores.length > 0 && (
          <>
            <div className={styles.sep}>Anteriores</div>
            {anteriores.slice(0, 20).map((f) => filaSesion(f, true))}
          </>
        )}
      </div>
      {menuFlotante}
    </nav>
  );
}
