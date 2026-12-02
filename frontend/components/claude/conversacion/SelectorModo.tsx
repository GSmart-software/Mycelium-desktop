"use client";
/**
 * El selector del modo de permisos de la cabecera del chat (`FUN-S-52`), al
 * lado del de modelo y con su misma forma: el modo de ahora siempre a la vista
 * («Plan» resaltado) y un menú con los cuatro que se pueden elegir. Elegir uno
 * manda la orden `modo_permisos`; el adaptador pulsa Shift+Tab en la terminal
 * oculta hasta llegar, así que se puede cambiar también con Claude trabajando
 * (como en la terminal), pero no con un permiso o una pregunta esperando.
 * Omitir permisos no se ofrece: Claude Code lo exige al lanzarse.
 */
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ShieldCheck } from "lucide-react";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import { MODOS_PERMISOS, nombreModoPermisos, type ModoCambiable } from "@/lib/ia/sesion/formato";
import { usePanelClaude, useVistaPor } from "@/stores/panelClaudeStore";
import type { VistaSesion } from "@/lib/ia/sesion/modelo";
import { navegarMenu, useCerrarFuera } from "./SelectorModelo";
import s from "./Conversacion.module.css";

export type PropsSelectorModo = {
  sesion: IdSesion;
  /** Angosto: solo el ícono, con el modo en el `title`. */
  compacto?: boolean;
};

/** Lo que el selector lee de la vista: se vuelve a dibujar solo cuando cambia (`DEF-221`). */
const CAMPOS: readonly (keyof VistaSesion)[] = ["capacidades", "estado", "modoPermisos", "permisosPendientes", "preguntasPendientes"];

/** Cuánto se muestra «Cambiando…» como mucho: el adaptador responde antes (o falla con el motivo). */
const TOPE_CAMBIANDO_MS = 16_000;

export default function SelectorModo({ sesion, compacto }: PropsSelectorModo) {
  const vista = useVistaPor(sesion, CAMPOS);
  const [abierto, setAbierto] = useState(false);
  const [cambiando, setCambiando] = useState<ModoCambiable | null>(null);
  const raiz = useRef<HTMLSpanElement>(null);
  useCerrarFuera(raiz, abierto, () => setAbierto(false));

  const modo = vista?.modoPermisos;
  // Llegó el modo pedido (o cambió a otro): deja de esperar.
  useEffect(() => {
    setCambiando(null);
  }, [modo]);
  useEffect(() => {
    if (!cambiando) return;
    const t = setTimeout(() => setCambiando(null), TOPE_CAMBIANDO_MS);
    return () => clearTimeout(t);
  }, [cambiando]);

  if (!vista || !vista.capacidades.includes("modo_permisos") || !modo) return null;
  const nombre = nombreModoPermisos(modo);
  const espera = vista.permisosPendientes.length > 0 || vista.preguntasPendientes.length > 0;
  const motivo =
    vista.estado === "terminada"
      ? "La sesión terminó"
      : espera
        ? "Responde primero el permiso o la pregunta pendiente"
        : cambiando
          ? `Cambiando a ${nombreModoPermisos(cambiando)}…`
          : null;
  const deshabilitado = motivo !== null;

  return (
    <span ref={raiz} className={`${s.tokens} ${s.ancla}`}>
      <button
        className={`${s.modelo} ${s.modo}`}
        data-modo={modo}
        aria-haspopup="menu"
        aria-expanded={abierto}
        aria-disabled={deshabilitado}
        aria-label={`Modo de permisos: ${nombre}`}
        title={motivo ?? `Modo de permisos: ${nombre} (en la terminal, Shift+Tab)`}
        onClick={() => !deshabilitado && setAbierto(!abierto)}
      >
        <ShieldCheck className={s.ico} aria-hidden="true" />
        {!compacto && <span>{cambiando ? `${nombreModoPermisos(cambiando)}…` : nombre}</span>}
        <ChevronDown className={s.ico} aria-hidden="true" />
      </button>
      {abierto && (
        <div className={s.menu} role="menu" aria-label="Modo de permisos" onKeyDown={(e) => navegarMenu(e, () => setAbierto(false))}>
          <h4>Modo de permisos</h4>
          {MODOS_PERMISOS.map((m, i) => {
            const actual = m.id === modo;
            return (
              <button
                key={m.id}
                className={s.mi}
                role="menuitemradio"
                aria-checked={actual}
                autoFocus={actual || (i === 0 && !MODOS_PERMISOS.some((x) => x.id === modo))}
                onClick={() => {
                  setAbierto(false);
                  if (actual) return;
                  setCambiando(m.id);
                  void usePanelClaude
                    .getState()
                    .cambiarModoPermisos(sesion, m.id)
                    .then(() => setCambiando(null));
                }}
              >
                {actual ? <Check className={s.ico} aria-hidden="true" /> : <span className={s.miVacio} />}
                <span className={s.miTx}>
                  {m.nombre}
                  <span>{m.descripcion}</span>
                </span>
              </button>
            );
          })}
          {!MODOS_PERMISOS.some((x) => x.id === modo) && (
            <p className={s.notaM}>
              Ahora: {nombre}. No se elige desde aquí.
            </p>
          )}
          <p className={s.notaM}>
            Es Shift+Tab en la terminal: puede pasar por los modos intermedios.
          </p>
        </div>
      )}
    </span>
  );
}
