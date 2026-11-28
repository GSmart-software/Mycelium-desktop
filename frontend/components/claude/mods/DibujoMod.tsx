"use client";
/**
 * El dibujo de un mod en la pestaña de Claude (`FUN-XL-06`, spec § 10.1): el
 * árbol que llega del adaptador, traducido por `traducir.ts`, como React.
 *
 * - En fuente monoespaciada: las medidas de un mod son columnas de terminal.
 * - **En un panel** (`sitio="panel"`) conserva la disposición de la terminal:
 *   mide al menos las `columnas` con las que dibujó el mod, las palabras no se
 *   cortan y lo que no entra se desplaza a lo ancho dentro de la caja del
 *   panel (`.lienzo`). **En la franja** se acomoda al lugar y recorta, como
 *   antes: es una línea de estado, no algo que se recorre.
 * - **Botones**: con `onPulsar` (la sesión sabe pulsarlos, capacidad
 *   `mods_pulsar`) se habilitan y un clic manda `mods_pulsar`. El que se está
 *   pulsando (`pulsando`, su clave) queda marcado, sin animación, y mientras
 *   tanto ningún otro responde (una pulsación a la vez). Sin `onPulsar`, se
 *   dibujan deshabilitados, con `motivo` (o «Se pulsa en la terminal cruda»).
 * - Lo que la pestaña no sabe mostrar (`Client`, `Raster`…) deja un aviso
 *   discreto en su lugar, una sola vez por dibujo.
 */
import { memo, useMemo, type CSSProperties, type ReactNode } from "react";
import type { ArbolMod } from "@/lib/ia/sesion/protocolo";
import { desconocidos, traducir, type NodoDibujo } from "./traducir";
import s from "./Mods.module.css";

export type PulsarMod = (mod: string, sitio: "banda" | "panel", boton: string, panel?: string) => void;

export const AVISO_DESCONOCIDO = "Este mod dibuja algo que Mycelium todavía no sabe mostrar";
export const TITULO_BOTON = "Se pulsa en la terminal cruda";

type Contexto = { sitio: "banda" | "panel"; panel?: string; onPulsar?: PulsarMod; pulsando?: string; motivo?: string };

function dibujar(nodos: NodoDibujo[], ctx: Contexto): ReactNode[] {
  // Un botón se identifica por su clave, no por su lugar: si el mod cambia el
  // dibujo al pulsarlo, el mismo botón sigue montado y no pierde el foco.
  const claves = new Set<string>();
  return nodos.map((n, i) => {
    switch (n.k) {
      case "texto":
        return n.texto;
      case "caja":
        return (
          <span key={i} className={s.caja} style={n.estilo as CSSProperties}>
            {dibujar(n.hijos, ctx)}
          </span>
        );
      case "letra":
        return (
          <span key={i} className={n.corta ? `${s.letra} ${s.corta}` : s.letra} style={n.estilo as CSSProperties}>
            {dibujar(n.hijos, ctx)}
          </span>
        );
      case "boton": {
        const pulsar = n.clave ? ctx.onPulsar : undefined;
        const atajo = n.atajo ? ` (en la terminal, tecla ${n.atajo})` : "";
        const esEste = ctx.pulsando !== undefined && ctx.pulsando === n.clave;
        const espera = ctx.pulsando !== undefined;
        const id = n.clave && !claves.has(n.clave) ? `b:${n.clave}` : i;
        if (n.clave) claves.add(n.clave);
        return (
          <button
            key={id}
            type="button"
            className={n.plano ? `${s.boton} ${s.plano}` : s.boton}
            style={n.estilo as CSSProperties}
            disabled={!pulsar}
            aria-disabled={pulsar && espera ? true : undefined}
            aria-busy={esEste || undefined}
            data-pulsando={esEste ? "" : undefined}
            title={pulsar ? (esEste ? "Pulsando…" : [n.etiqueta, n.atajo && ctx.sitio === "panel" ? `tecla ${n.atajo}` : ""].filter(Boolean).join(" · ") || undefined) : (ctx.motivo ?? `${TITULO_BOTON}${atajo}`)}
            aria-label={n.etiqueta || undefined}
            onClick={pulsar && !espera ? () => pulsar(n.mod, ctx.sitio, n.clave, ctx.panel) : undefined}
          >
            {dibujar(n.hijos, ctx)}
          </button>
        );
      }
      case "enlace":
        return (
          <span key={i} className={s.enlace} title={n.destino}>
            {dibujar(n.hijos, ctx)}
          </span>
        );
      case "codigo":
        return (
          <code key={i} className={s.codigo}>
            {n.texto}
          </code>
        );
      case "desconocido":
        return null;
    }
  });
}

export type PropsDibujoMod = {
  arbol: ArbolMod | undefined;
  mod: string;
  sitio: "banda" | "panel";
  panel?: string;
  onPulsar?: PulsarMod;
  /**
   * Con una pulsación en curso en la sesión: la clave del botón, si es de este
   * dibujo, o `""` si es de otro. `undefined`: ninguna en curso.
   */
  pulsando?: string;
  /** Por qué los botones no se pueden pulsar desde aquí (sin `onPulsar`). */
  motivo?: string;
  /** El ancho, en columnas de terminal, con el que dibujó el mod (en un panel, el mínimo). */
  columnas?: number;
  className?: string;
};

/** Un árbol de un mod. Memorizado: solo se vuelve a dibujar si su árbol cambió. */
export const DibujoMod = memo(function DibujoMod({ arbol, mod, sitio, panel, onPulsar, pulsando, motivo, columnas, className }: PropsDibujoMod) {
  const rigido = sitio === "panel";
  const nodos = useMemo(() => traducir(arbol, mod, { rigido }), [arbol, mod, rigido]);
  const raros = useMemo(() => desconocidos(nodos), [nodos]);
  const clases = [s.dibujo, rigido ? s.terminal : "", className ?? ""].filter(Boolean).join(" ");
  const estilo = rigido && columnas && columnas > 0 ? ({ minWidth: `${Math.round(columnas)}ch` } as CSSProperties) : undefined;
  return (
    <div className={clases} style={estilo}>
      {dibujar(nodos, { sitio, panel, onPulsar, pulsando, motivo })}
      {raros.length > 0 && (
        <p className={s.raro} title={raros.join(", ")}>
          {AVISO_DESCONOCIDO}.
        </p>
      )}
    </div>
  );
});
