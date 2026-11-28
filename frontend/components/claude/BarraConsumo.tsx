"use client";
/**
 * La barra de consumo de la pestaña de Claude (`FUN-XL-06`, spec § 6): contexto,
 * límite de 5 horas, semana, tokens y dólares, al pie, con cifras tabulares.
 *
 * - La hora de reinicio va en hora local y en palabras («a las 17:00», «el jue
 *   09:00»); el `title` agrega cuánto falta.
 * - ≥ 80 %: ámbar y «queda poco» (en el contexto, «se compactará pronto»).
 *   ≥ 100 %: rojo y «alcanzado · vuelve a las 17:00».
 * - Sin lectura todavía (el servicio no respondió nada aún): barras punteadas
 *   y «—». Nunca un 0 % inventado.
 * - Lo que el adaptador no da (el costo con suscripción) no aparece.
 * - Cada medida es enfocable y dice su texto completo.
 *
 * El contexto es de la sesión; 5 h y semana son de la cuenta y dicen lo mismo
 * en todas las pestañas.
 */
import type { Consumo, LimiteUso } from "@/lib/ia/sesion/protocolo";
import { dolares, nivelDe, reinicioEnPalabras, tokensEnPalabras } from "@/lib/claude/estado";
import styles from "./BarraConsumo.module.css";

type Medida = {
  clave: string;
  nombre: string;
  pct: number | undefined;
  /** Texto largo: «se reinicia a las 17:00». */
  largo: string;
  /** Texto corto para el ancho mediano: «↻ 17:00». */
  corto: string;
  /** Extra del `title`: «faltan 2 h». */
  extra: string;
};

const NOMBRE_VENTANA: Record<string, string> = { cinco_horas: "5 h", semana: "Semana" };

function medidaDeLimite(nombre: string, l: LimiteUso | undefined, ahora: number): Medida {
  if (!l) return { clave: nombre, nombre, pct: undefined, largo: "", corto: "", extra: "sin lectura todavía" };
  const r = l.reinicia ? reinicioEnPalabras(l.reinicia, ahora) : null;
  const nivel = nivelDe(l.usado);
  let largo = "";
  let corto = "";
  if (r) {
    if (nivel === "tope") {
      largo = `alcanzado · vuelve ${r.largo}`;
      corto = `hasta ${r.corto}`;
    } else {
      largo = `${nivel === "alto" ? "queda poco · " : ""}se reinicia ${r.largo}`;
      corto = `↻ ${r.corto}`;
    }
  } else if (nivel === "tope") {
    largo = "alcanzado";
    corto = "alcanzado";
  }
  return { clave: l.ventana, nombre, pct: l.usado, largo, corto, extra: r ? r.falta : "" };
}

export function BarraConsumo({ consumo }: { consumo: Consumo }) {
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
    extra: ctx === undefined ? "sin lectura todavía" : "",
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
    <footer className={`${styles.consumo} mic-claude-consumo`} aria-label="Consumo" data-seccion-claude="consumo">
      {medidas.map((m, i) => {
        const nivel = nivelDe(m.pct);
        const valor = m.pct === undefined ? "—" : `${Math.round(m.pct)} %`;
        const completo = `${m.nombre}: ${m.pct === undefined ? "sin lectura todavía" : `${Math.round(m.pct)} %`}${
          m.largo ? ` · ${m.largo}` : ""
        }${m.extra && m.pct !== undefined ? ` · ${m.extra}` : ""}`;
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
              aria-label={`${tokensEnPalabras(tokens)} tokens`}
            >
              {tokensEnPalabras(tokens)} tokens
            </span>
          )}
          {tokens !== undefined && costo !== undefined && <span className={`${styles.sepv} ${styles.tok}`} aria-hidden />}
          {costo !== undefined && (
            <span
              className={`${styles.med} ${styles.costo}`}
              tabIndex={0}
              title={`${tokens !== undefined ? `${tokensEnPalabras(tokens)} tokens · ` : ""}costo estimado ${dolares(costo)}`}
              aria-label={`Costo estimado ${dolares(costo)}`}
            >
              <b>{dolares(costo)}</b>
            </span>
          )}
        </span>
      )}
    </footer>
  );
}
