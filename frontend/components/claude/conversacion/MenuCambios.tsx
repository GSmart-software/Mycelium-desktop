"use client";
/**
 * «Cambios n» de la cabecera del chat (`FUN-XL-06`, spec § 3.4 y § 4.4): las
 * notas que la sesión modificó, con su balance. Lo monta el cascarón; un clic
 * en una nota la abre (Ctrl+clic: al lado). Se puede controlar desde afuera
 * (`abierto`/`onCambiarAbierto`) para el atajo Ctrl+Shift+D.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { FileDiff, FileText } from "lucide-react";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import { cambiosDeSesion } from "@/lib/ia/sesion/reductor";
import { tituloDeRuta } from "@/lib/ia/sesion/formato";
import { dondeAbrirClic } from "@/lib/enlacesExternos";
import { usePanelClaude, useVista } from "@/stores/panelClaudeStore";
import { useAbrirNota } from "./util";
import { navegarMenu, useCerrarFuera } from "./SelectorModelo";
import s from "./Conversacion.module.css";

export type PropsMenuCambios = {
  sesion: IdSesion;
  /** El panel de la pestaña (para abrir las notas en otro, o al lado). */
  paneId?: string;
  abierto?: boolean;
  onCambiarAbierto?: (abierto: boolean) => void;
};

export default function MenuCambios({ sesion, paneId, abierto: controlado, onCambiarAbierto }: PropsMenuCambios) {
  // Solo lo que dibuja: «Cambios n» se recalcula cuando cambia un paso de editar
  // o escribir (`versionCambios`), no con cada paso de la sesión (`DEF-221`).
  const hay = useVista(sesion, () => true) ?? false;
  const conCambios = useVista(sesion, (v) => v.capacidades.includes("cambios")) ?? false;
  const version = useVista(sesion, (v) => v.versionCambios ?? 0);
  const creada = useVista(sesion, (v) => v.creada);
  const [propio, setPropio] = useState(false);
  const abierto = controlado ?? propio;
  const fijar = useCallback(
    (v: boolean) => {
      setPropio(v);
      onCambiarAbierto?.(v);
    },
    [onCambiarAbierto],
  );
  const raiz = useRef<HTMLSpanElement>(null);
  const cerrar = useCallback(() => fijar(false), [fijar]);
  useCerrarFuera(raiz, abierto, cerrar);
  const abrir = useAbrirNota(sesion, paneId);
  const cambios = useMemo(() => {
    const vista = usePanelClaude.getState().sesiones[sesion];
    return vista ? cambiosDeSesion(vista) : [];
  }, [sesion, version, creada]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!hay || (!conCambios && cambios.length === 0)) return null;
  const n = cambios.length;

  return (
    <span ref={raiz} className={`${s.tokens} ${s.ancla}`}>
      <button
        className={s.cambios}
        aria-haspopup="menu"
        aria-expanded={abierto}
        aria-label={`Cambios de la sesión: ${n} ${n === 1 ? "nota" : "notas"}`}
        title={`Cambios de la sesión: ${n} ${n === 1 ? "nota" : "notas"} (Ctrl+Shift+D)`}
        onClick={() => fijar(!abierto)}
      >
        <FileDiff className={s.ico} aria-hidden="true" />
        <b>{n}</b>
      </button>
      {abierto && (
        <div className={s.menu} role="menu" aria-label="Cambios de la sesión" onKeyDown={(e) => navegarMenu(e, cerrar)}>
          <h4>Cambios de la sesión</h4>
          {n === 0 && <p className={s.vacio}>Claude no cambió ninguna nota todavía.</p>}
          {cambios.map((c, i) => (
            <button
              key={c.ruta}
              className={s.mi}
              role="menuitem"
              autoFocus={i === 0}
              title={`${c.ruta} · Ctrl+clic: al lado`}
              onClick={(e) => {
                cerrar();
                abrir({ ruta: c.ruta }, dondeAbrirClic(e));
              }}
            >
              <FileText className={s.ico} aria-hidden="true" />
              <span className={s.miTx}>{tituloDeRuta(c.ruta)}</span>
              <small>
                <span className={s.mas}>+{c.agregadas}</span> <span className={s.menos}>−{c.quitadas}</span>
              </small>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
