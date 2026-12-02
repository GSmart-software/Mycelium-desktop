"use client";
/**
 * La cabecera del chat de la pestaña de Claude (`FUN-XL-06`, spec § 3.4):
 * título y estado (`role="status"`, lo único que se anuncia), selectores de
 * modelo y de modo de permisos (`FUN-S-52`), «Cambios n», «Tablero» con su número (cuando el tablero está oculto
 * por el ancho), Desprender o Volver, y «⋯» (renombrar, terminal cruda,
 * exportar a una nota, copiar id, terminar).
 */
import { ExternalLink, MoreHorizontal, PanelRight, PanelTopClose } from "lucide-react";
import { useRef, useState } from "react";
import { ContextMenu, type MenuItem } from "@/components/explorer/ContextMenu";
import SelectorModelo from "@/components/claude/conversacion/SelectorModelo";
import SelectorModo from "@/components/claude/conversacion/SelectorModo";
import MenuCambios from "@/components/claude/conversacion/MenuCambios";
import {
  borrarSesion,
  copiarIdSesion,
  exportarSesion,
  renombrarSesion,
  terminarSesion,
  textoBorrarSesion,
  verTerminalCruda,
  type Navegar,
  type Origen,
} from "@/lib/claude/acciones";
import { estadoEnPalabras } from "@/lib/claude/estado";
import type { VistaSesion } from "@/lib/ia/sesion/modelo";
import { useConfirmarStore } from "@/stores/confirmarStore";
import { useVistasPreviasStore } from "@/stores/vistasPreviasStore";
import styles from "./PestanaClaude.module.css";

type Props = {
  vista: VistaSesion;
  origen: Origen;
  /** El botón «Tablero»: solo cuando el tablero no es columna (ancho < 900px). */
  tablero: { visible: boolean; nuevos: number; abierto: boolean; alternar: () => void; porDecidir?: number } | null;
  ventanaPropia: boolean;
  onDesprender: () => void;
  onVolver: () => void;
  navegar?: Navegar;
  /** Es una sesión de ejemplo: sin proceso detrás. */
  demo: boolean;
};

/** «3 nuevos · 2 por decidir», con su separador delante (o nada). */
function textoTablero(nuevos: number, porDecidir: number, sep: string): string {
  const partes = [nuevos ? `${nuevos} ${nuevos === 1 ? "nuevo" : "nuevos"}` : "", porDecidir ? `${porDecidir} por decidir` : ""].filter(Boolean);
  return partes.length ? `${sep}${partes.join(" · ")}` : "";
}

export function CabeceraChat({ vista, tablero, ventanaPropia, onDesprender, onVolver, navegar, demo }: Props) {
  const estado = estadoEnPalabras(vista);
  const [renombrando, setRenombrando] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const masRef = useRef<HTMLButtonElement>(null);
  const tiene = (c: string) => vista.capacidades.includes(c as never);
  const terminada = vista.estado === "terminada";

  const abrirMenu = () => {
    const r = masRef.current?.getBoundingClientRect();
    if (!r) return;
    const items: MenuItem[] = [
      { label: "Renombrar sesión", disabled: demo, onClick: () => setRenombrando(true) },
      {
        label: "Ver la terminal cruda",
        title: "El mismo proceso que ve la pestaña: lo que escribas ahí llega a la sesión",
        disabled: demo || terminada,
        onClick: () => void verTerminalCruda(vista.id, navegar),
      },
      {
        label: "Exportar la sesión a una nota",
        disabled: ventanaPropia,
        title: ventanaPropia ? "Desde la ventana de Mycelium" : undefined,
        onClick: () => void exportarSesion(vista.id, navegar),
      },
      { label: "Copiar el id de la sesión", onClick: () => void copiarIdSesion(vista.id) },
      {
        // Las miniaturas de las imágenes y los PDF en la conversación (FUN-XL-06): vale para todas las sesiones.
        label: useVistasPreviasStore.getState().activas ? "Ocultar las vistas previas" : "Mostrar las vistas previas",
        title: "Las miniaturas de las imágenes y los PDF que Claude crea, lee o menciona",
        onClick: () => useVistasPreviasStore.getState().alternar(),
      },
      {
        label: "Terminar sesión",
        danger: true,
        separadorAntes: true,
        disabled: demo || terminada,
        onClick: () =>
          void useConfirmarStore
            .getState()
            .preguntar(`¿Terminar la sesión «${vista.titulo}»? Claude Code se cierra; la conversación queda.`, "Terminar")
            .then((ok) => { if (ok) void terminarSesion(vista.id); }),
      },
      {
        label: "Borrar sesión",
        danger: true,
        disabled: demo || ventanaPropia,
        title: ventanaPropia ? "Desde la ventana de Mycelium" : "Borra la conversación, su tablero y la sesión de Claude Code",
        onClick: () =>
          void useConfirmarStore
            .getState()
            .preguntar(textoBorrarSesion(vista.titulo), "Borrar")
            .then((ok) => { if (ok) void borrarSesion(vista.id); }),
      },
    ];
    setMenu({ x: r.right - 200, y: r.bottom + 4, items });
  };

  return (
    <header className={styles.cab} data-seccion-claude="cabecera">
      <div className={styles.tt}>
        {renombrando ? (
          <input
            autoFocus
            defaultValue={vista.titulo}
            aria-label="Nombre de la sesión"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void renombrarSesion(vista.id, e.currentTarget.value);
                setRenombrando(false);
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setRenombrando(false);
              }
            }}
            onBlur={() => setRenombrando(false)}
          />
        ) : (
          <b title={vista.titulo} onDoubleClick={() => !demo && setRenombrando(true)}>
            {vista.titulo}
          </b>
        )}
        <small role="status" data-tono={estado.tono}>
          <span className={styles.pt} data-tono={estado.tono} aria-hidden />
          {estado.texto}
          {demo && " · sesión de ejemplo"}
        </small>
      </div>
      {tiene("modelo") && <SelectorModelo sesion={vista.id} />}
      {tiene("modo_permisos") && <SelectorModo sesion={vista.id} />}
      {tiene("cambios") && (
        <span data-claude-cambios="" style={{ display: "contents" }}>
          <MenuCambios sesion={vista.id} />
        </span>
      )}
      {tablero?.visible && (
        <button
          type="button"
          className={styles.icbtn}
          aria-pressed={tablero.abierto}
          title={`Tablero de la sesión${textoTablero(tablero.nuevos, tablero.porDecidir ?? 0, ": ")} (Ctrl+Shift+B)`}
          aria-label={`Tablero${textoTablero(tablero.nuevos, tablero.porDecidir ?? 0, ", ")}`}
          onClick={tablero.alternar}
        >
          <PanelRight size={16} aria-hidden />
          {(tablero.porDecidir ?? 0) > 0 ? (
            <span className={`${styles.badge} ${styles.badgeDecidir}`}>{tablero.porDecidir! > 9 ? "9+" : tablero.porDecidir}</span>
          ) : (
            tablero.nuevos > 0 && <span className={styles.badge}>{tablero.nuevos > 9 ? "9+" : tablero.nuevos}</span>
          )}
        </button>
      )}
      <button
        type="button"
        className={`${styles.icbtn} ${styles.desp}`}
        title={ventanaPropia ? "Volver a Mycelium como pestaña" : "Desprender a una ventana propia"}
        aria-label={ventanaPropia ? "Volver a Mycelium" : "Desprender"}
        disabled={demo && !ventanaPropia}
        onClick={ventanaPropia ? onVolver : onDesprender}
      >
        {ventanaPropia ? <PanelTopClose size={16} aria-hidden /> : <ExternalLink size={16} aria-hidden />}
      </button>
      <button
        ref={masRef}
        type="button"
        className={styles.icbtn}
        aria-haspopup="menu"
        aria-expanded={menu !== null}
        title="Más acciones"
        aria-label="Más acciones"
        onClick={abrirMenu}
      >
        <MoreHorizontal size={16} aria-hidden />
      </button>
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
    </header>
  );
}
