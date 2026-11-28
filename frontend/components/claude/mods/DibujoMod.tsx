"use client";
/**
 * El dibujo de un mod en la pestaña de Claude (`FUN-XL-06`, spec § 10.1): el
 * árbol que llega del adaptador, traducido por `traducir.ts`, como React.
 *
 * - En fuente monoespaciada: las medidas de un mod son columnas de terminal.
 * - **Solo lectura** por ahora: un botón se dibuja deshabilitado, con «Se pulsa
 *   en la terminal cruda por ahora». Si llega `onPulsar` (cuando haya forma de
 *   pulsar el botón de otro mod, la orden `mods_pulsar`), se habilita.
 * - Lo que la pestaña no sabe mostrar (`Client`, `Raster`…) deja un aviso
 *   discreto en su lugar, una sola vez por dibujo.
 */
import { memo, useMemo, type CSSProperties, type ReactNode } from "react";
import type { ArbolMod } from "@/lib/ia/sesion/protocolo";
import { desconocidos, traducir, type NodoDibujo } from "./traducir";
import s from "./Mods.module.css";

export type PulsarMod = (mod: string, sitio: "banda" | "panel", boton: string, panel?: string) => void;

export const AVISO_DESCONOCIDO = "Este mod dibuja algo que Mycelium todavía no sabe mostrar";
export const TITULO_BOTON = "Se pulsa en la terminal cruda por ahora";

type Contexto = { sitio: "banda" | "panel"; panel?: string; onPulsar?: PulsarMod };

function dibujar(nodos: NodoDibujo[], ctx: Contexto): ReactNode[] {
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
        const pulsar = ctx.onPulsar;
        const atajo = n.atajo ? ` (en la terminal, tecla ${n.atajo})` : "";
        return (
          <button
            key={i}
            type="button"
            className={n.plano ? `${s.boton} ${s.plano}` : s.boton}
            style={n.estilo as CSSProperties}
            disabled={!pulsar}
            title={pulsar ? n.etiqueta : `${TITULO_BOTON}${atajo}`}
            aria-label={n.etiqueta || undefined}
            onClick={pulsar ? () => pulsar(n.mod, ctx.sitio, n.clave, ctx.panel) : undefined}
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
  className?: string;
};

/** Un árbol de un mod. Memorizado: solo se vuelve a dibujar si su árbol cambió. */
export const DibujoMod = memo(function DibujoMod({ arbol, mod, sitio, panel, onPulsar, className }: PropsDibujoMod) {
  const nodos = useMemo(() => traducir(arbol, mod), [arbol, mod]);
  const raros = useMemo(() => desconocidos(nodos), [nodos]);
  return (
    <div className={className ? `${s.dibujo} ${className}` : s.dibujo}>
      {dibujar(nodos, { sitio, panel, onPulsar })}
      {raros.length > 0 && (
        <p className={s.raro} title={raros.join(", ")}>
          {AVISO_DESCONOCIDO}.
        </p>
      )}
    </div>
  );
});
