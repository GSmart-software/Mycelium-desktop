"use client";
/**
 * El selector de modelo de la cabecera del chat (`FUN-XL-06`, spec § 4.6). Lo
 * monta el cascarón. Una gema en el color de la hifa y el nombre; el menú lista
 * los modelos (los del adaptador; si no manda, `MODELOS_CONOCIDOS`) con una
 * marca en el actual. Elegir uno corre `/model <id>`; solo con la sesión
 * quieta (ocupada, atenuado con el motivo en el `title`).
 */
import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import { MODELOS_CONOCIDOS, esModeloActual } from "@/lib/ia/sesion/modelosConocidos";
import { usePanelClaude, useVistaPor } from "@/stores/panelClaudeStore";
import type { VistaSesion } from "@/lib/ia/sesion/modelo";
import s from "./Conversacion.module.css";

export type PropsSelectorModelo = {
  sesion: IdSesion;
  /** Angosto (< 680px): solo la gema, con el nombre en el `title`. */
  compacto?: boolean;
};

/** Lo que el selector lee de la vista: se vuelve a dibujar solo cuando cambia (`DEF-221`). */
const CAMPOS: readonly (keyof VistaSesion)[] = ["capacidades", "estado", "modelos", "modelo"];

export default function SelectorModelo({ sesion, compacto }: PropsSelectorModelo) {
  const vista = useVistaPor(sesion, CAMPOS);
  const [abierto, setAbierto] = useState(false);
  const raiz = useRef<HTMLSpanElement>(null);
  useCerrarFuera(raiz, abierto, () => setAbierto(false));
  if (!vista || !vista.capacidades.includes("modelo")) return null;
  const quieta = vista.estado === "quieta";
  const lista = vista.modelos.length ? vista.modelos : MODELOS_CONOCIDOS;
  const nombre = vista.modelo ?? "Modelo";

  return (
    <span ref={raiz} className={`${s.tokens} ${s.ancla}`}>
      <button
        className={s.modelo}
        aria-haspopup="menu"
        aria-expanded={abierto}
        aria-disabled={!quieta}
        aria-label={`Modelo: ${nombre}`}
        title={quieta ? "Modelo (corre /model)" : "Se cambia con la sesión quieta"}
        onClick={() => quieta && setAbierto(!abierto)}
      >
        <span className={s.gema} aria-hidden="true" />
        {!compacto && <span>{nombre}</span>}
        <ChevronDown className={s.ico} aria-hidden="true" />
      </button>
      {abierto && (
        <div className={s.menu} role="menu" aria-label="Modelo" onKeyDown={(e) => navegarMenu(e, () => setAbierto(false))}>
          <h4>Modelo</h4>
          {lista.map((m, i) => {
            const actual = esModeloActual(m, vista.modelo);
            return (
              <button
                key={m.id}
                className={s.mi}
                role="menuitemradio"
                aria-checked={actual}
                autoFocus={actual || (i === 0 && !lista.some((x) => esModeloActual(x, vista.modelo)))}
                onClick={() => {
                  setAbierto(false);
                  if (!actual) void usePanelClaude.getState().cambiarModelo(sesion, m.id);
                }}
              >
                {actual ? <Check className={s.ico} aria-hidden="true" /> : <span className={s.miVacio} />}
                <span className={s.miTx}>
                  {m.nombre}
                  {m.descripcion && <span>{m.descripcion}</span>}
                </span>
              </button>
            );
          })}
          <p className={s.notaM}>
            Corre <code>/model</code> en la sesión.
          </p>
        </div>
      )}
    </span>
  );
}

/** Cierra un menú al hacer clic fuera o con Esc. */
export function useCerrarFuera(ref: React.RefObject<HTMLElement | null>, abierto: boolean, cerrar: () => void) {
  useEffect(() => {
    if (!abierto) return;
    const fuera = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) cerrar();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        cerrar();
      }
    };
    document.addEventListener("mousedown", fuera);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("mousedown", fuera);
      document.removeEventListener("keydown", esc, true);
    };
  }, [ref, abierto, cerrar]);
}

/** ↑ ↓ Inicio Fin entre los ítems de un menú. */
export function navegarMenu(e: React.KeyboardEvent, cerrar: () => void) {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>("[role^='menuitem']")];
  const i = items.indexOf(document.activeElement as HTMLElement);
  let j = -1;
  if (e.key === "ArrowDown") j = (i + 1) % items.length;
  else if (e.key === "ArrowUp") j = (i - 1 + items.length) % items.length;
  else if (e.key === "Home") j = 0;
  else if (e.key === "End") j = items.length - 1;
  else if (e.key === "Tab") cerrar();
  if (j >= 0) {
    e.preventDefault();
    items[j]?.focus();
  }
}
