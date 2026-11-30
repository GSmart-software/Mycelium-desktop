"use client";
/**
 * La barra de consumo de la pestaña de Claude (`FUN-XL-06`, spec § 6): contexto,
 * límite de 5 horas, semana, tokens y dólares, al pie, con cifras tabulares.
 * Va debajo de la conversación (y del tablero), a la derecha del panel de
 * sesiones, que llega hasta abajo (`DEF-227`).
 *
 * - La hora de reinicio va en hora local, con cuánto falta, corto
 *   («reinicio 19:40 · 49m», «reinicio mar 22:00 · 3d 4h»); con la barra
 *   angosta, abreviado («↻ 19:40 · 49m»). El texto completo queda
 *   siempre en el `title` y en el nombre accesible. Lo que falta se renueva
 *   con un tic de un minuto, solo mientras la barra está a la vista
 *   (`useMinuto` + un `IntersectionObserver`).
 * - ≥ 80 %: ámbar (en el contexto, «se compactará pronto»). ≥ 100 %: rojo.
 *   El texto del reinicio no cambia: el porcentaje y el color ya lo dicen.
 * - Sin lectura todavía (el servicio no respondió nada aún): barras punteadas
 *   y «—». Nunca un 0 % inventado.
 * - Lo que el adaptador no da (el costo con suscripción) no aparece.
 * - Cada medida es enfocable y dice su texto completo.
 *
 * El contexto es de la sesión; 5 h y semana son de la cuenta y dicen lo mismo
 * en todas las pestañas.
 */
import { memo, useEffect, useRef, useState, type RefObject } from "react";
import type { Consumo, LimiteUso } from "@/lib/ia/sesion/protocolo";
import { dolares, nivelDe, reinicioDeLimite } from "@/lib/claude/estado";
import { miles } from "@/lib/ia/sesion/formato";
import styles from "./BarraConsumo.module.css";
import { useMinuto } from "./useMinuto";

type Medida = {
  clave: string;
  nombre: string;
  pct: number | undefined;
  /** Texto largo: «reinicio 17:00 · 49m». */
  largo: string;
  /** Texto corto para el ancho mediano: «↻ 17:00 · 49m». */
  corto: string;
};

const NOMBRE_VENTANA: Record<string, string> = { cinco_horas: "5 h", semana: "Semana" };

function medidaDeLimite(nombre: string, l: LimiteUso | undefined, ahora: number): Medida {
  if (!l) return { clave: nombre, nombre, pct: undefined, largo: "", corto: "" };
  return { clave: l.ventana, nombre, pct: l.usado, ...reinicioDeLimite(l, ahora) };
}

/** ¿Está el elemento a la vista? (Una pestaña de fondo no lo está.) */
function useALaVista(ref: RefObject<HTMLElement | null>): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver((e) => setVisible(e.some((x) => x.isIntersecting)));
    obs.observe(el);
    return () => obs.disconnect();
  }, [ref]);
  return visible;
}

/** Con `memo`: se vuelve a dibujar con una lectura nueva o con el tic del minuto, no con cada evento de la sesión. */
export const BarraConsumo = memo(function BarraConsumo({ consumo }: { consumo: Consumo }) {
  const raiz = useRef<HTMLElement>(null);
  const aLaVista = useALaVista(raiz);
  // El tic solo obliga a volver a dibujar cada minuto; la hora se toma al
  // dibujar, así una lectura nueva nunca se cuenta con una hora vieja.
  useMinuto(aLaVista && consumo.limites.some((l) => !!l.reinicia));
  const ahora = Date.now();
  const sinLectura = consumo.limites.length === 0;
  const limite = (v: string) => consumo.limites.find((l) => l.ventana === v);
  const medidas: Medida[] = [];

  const ctx = consumo.contexto;
  medidas.push({
    clave: "contexto",
    nombre: "Contexto",
    pct: ctx,
    largo: ctx !== undefined && ctx >= 80 ? "se compactará pronto" : "",
    corto: "",
  });
  // 5 h y semana: siempre que el servicio informe límites (o mientras no haya
  // lectura); otra ventana que informe, con su nombre.
  if (sinLectura || limite("cinco_horas")) medidas.push(medidaDeLimite("5 h", limite("cinco_horas"), ahora));
  if (sinLectura || limite("semana")) medidas.push(medidaDeLimite("Semana", limite("semana"), ahora));
  for (const l of consumo.limites) {
    if (l.ventana in NOMBRE_VENTANA) continue;
    medidas.push(medidaDeLimite(l.ventana, l, ahora));
  }

  const costo = consumo.costo_usd;
  const tokens = consumo.tokens;

  return (
    <footer ref={raiz} className={`${styles.consumo} mic-claude-consumo`} aria-label="Consumo" data-seccion-claude="consumo">
      {medidas.map((m, i) => {
        const nivel = nivelDe(m.pct);
        const valor = m.pct === undefined ? "—" : `${Math.round(m.pct)} %`;
        const completo = `${m.nombre}: ${m.pct === undefined ? "sin lectura todavía" : `${Math.round(m.pct)} %`}${
          m.largo ? ` · ${m.largo}` : ""
        }`;
        return (
          <span key={m.clave} className={styles.grupo}>
            {i > 0 && <span className={styles.sepv} aria-hidden />}
            <span className={styles.med} data-nivel={nivel} tabIndex={0} title={completo} aria-label={completo} role="group">
              <span>{m.nombre}</span>
              <span className={styles.barra} aria-hidden>
                <i style={{ width: `${Math.min(m.pct ?? 0, 100)}%` }} />
              </span>
              <b>{valor}</b>
              {m.largo && <span className={`${styles.rs} ${styles.rsL}`}>{m.largo}</span>}
              {m.corto && (
                <span className={`${styles.rs} ${styles.rsC}`} data-tope={nivel === "tope" ? "" : undefined}>
                  {m.corto}
                </span>
              )}
            </span>
          </span>
        );
      })}
      {(tokens !== undefined || costo !== undefined) && (
        <span className={styles.der}>
          {tokens !== undefined && (
            <span
              className={`${styles.med} ${styles.tok}`}
              tabIndex={0}
              aria-label={`${miles(tokens)} tokens`}
            >
              {miles(tokens)} tokens
            </span>
          )}
          {tokens !== undefined && costo !== undefined && <span className={`${styles.sepv} ${styles.tok}`} aria-hidden />}
          {costo !== undefined && (
            <span
              className={`${styles.med} ${styles.costo}`}
              tabIndex={0}
              title={`${tokens !== undefined ? `${miles(tokens)} tokens · ` : ""}costo estimado ${dolares(costo)}`}
              aria-label={`Costo estimado ${dolares(costo)}`}
            >
              <b>{dolares(costo)}</b>
            </span>
          )}
        </span>
      )}
    </footer>
  );
});
