"use client";
/**
 * «Por decidir» (`FUN-XL-06`): las decisiones que Claude deja para el usuario
 * con `mycelium_tablero preguntar` — preguntas de su respuesta que no pausan la
 * sesión y que, si no, quedarían perdidas en el historial. Va arriba de las
 * demás secciones del tablero.
 *
 * Responder (con una opción o con texto) la deja respondida, la anota como
 * Decisión del usuario y **se la manda a Claude** por el camino del compositor:
 * con la sesión quieta sale ya; ocupada, va a la cola (§ 4.9). Las cerradas
 * quedan tenues al final, plegadas en «n cerradas».
 */
import { MessageCircleQuestion } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import type { PorDecidir } from "@/lib/ia/sesion/tablero";
import { avisar, avisarFallo } from "@/stores/avisosStore";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import { useTablero } from "@/stores/tableroStore";
import { cargarHastaEnHilo } from "@/components/claude/conversacion/ventanaHilo";
import { useVistoAlVer } from "./comun";
import { horaConDia } from "@/lib/ia/sesion/formato";
import styles from "./Tablero.module.css";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** Un contexto más largo que esto se muestra recortado, con «Ver más». */
const CONTEXTO_CORTO = 180;

/**
 * Lleva al globo de la conversación donde Claude planteó la pregunta. Lo busca
 * en la pestaña de esta sesión por `data-globo` (cargando los turnos anteriores
 * si hace falta); si ya no está a la vista (otra vista, un subagente), lo dice.
 */
function irAlMensaje(desde: HTMLElement | null, mensaje: string) {
  const raiz = desde?.closest<HTMLElement>("[data-pestana-claude]") ?? document;
  // La conversación monta solo los últimos turnos: si es de antes, se carga (`DEF-221`).
  cargarHastaEnHilo(raiz, { globo: mensaje });
  const globo = raiz.querySelector<HTMLElement>(`[data-globo="${CSS.escape(mensaje)}"]`);
  if (!globo) {
    avisar("Ese mensaje no está a la vista en la conversación.");
    return;
  }
  globo.scrollIntoView({ block: "center" });
  globo.focus({ preventScroll: true });
}

/** Responde y se lo manda a Claude. */
async function responder(sesion: IdSesion, id: string, respuesta: string): Promise<boolean> {
  let mensaje: string;
  try {
    mensaje = useTablero.getState().responderPorDecidir(sesion, id, respuesta);
  } catch (e) {
    avisarFallo("responder la decisión")(e);
    return false;
  }
  const r = await usePanelClaude.getState().enviarTexto(sesion, mensaje);
  if (r === "en_cola") avisar("Claude está trabajando: tu respuesta quedó en la cola y le llega cuando termine.");
  else if (r === "no") avisar("No se pudo mandar tu respuesta a Claude: queda en el tablero y la verá cuando lo lea.");
  return true;
}

export function SeccionPorDecidir({
  sesion,
  items,
  cabecera,
  plegada,
}: {
  sesion: IdSesion;
  items: PorDecidir[];
  /** La cabecera de la sección (la arma el tablero, con su chevrón). */
  cabecera: (titulo: ReactNode, numero: number, nuevos: number) => ReactNode;
  plegada: boolean;
}) {
  const [verCerradas, setVerCerradas] = useState(false);
  const abiertas = items.filter((p) => p.estado === "abierta");
  // Las descartadas no se muestran: el usuario ya dijo que no hacía falta.
  const cerradas = items.filter((p) => p.estado === "respondida" || p.estado === "resuelta").reverse();
  const nuevos = abiertas.filter((p) => !p.visto).length + cerradas.filter((p) => !p.visto).length;
  // Una que Claude cerró y todavía no viste se muestra, aunque las cerradas estén ocultas.
  const mostrarCerradas = verCerradas || cerradas.some((p) => !p.visto);

  return (
    <section className={cx(styles.sec, styles.secPd, plegada && styles.secPlegada)} aria-labelledby={`tb-pd-${sesion}`}>
      {cabecera(
        <>
          <MessageCircleQuestion size={14} aria-hidden /> Por decidir
        </>,
        abiertas.length,
        nuevos,
      )}
      {!plegada && (
        <div id={`tb-pd-${sesion}-cuerpo`} className={styles.secCuerpo}>
          {abiertas.length === 0 && <p className={styles.vacio}>Las decisiones que Claude deje para ti aparecen aquí.</p>}
          {abiertas.length > 0 && (
            <ul className={styles.lista}>
              {abiertas.map((p) => (
                <ItemAbierto key={p.id} sesion={sesion} p={p} />
              ))}
            </ul>
          )}
          {cerradas.length > 0 && (
            <>
              <button type="button" className={styles.verCerradas} aria-expanded={mostrarCerradas} onClick={() => setVerCerradas(!mostrarCerradas)}>
                {mostrarCerradas ? "Ocultar" : "Ver"} {cerradas.length === 1 ? "1 cerrada" : `${cerradas.length} cerradas`}
              </button>
              {mostrarCerradas && (
                <ul className={cx(styles.lista, styles.cerradas)}>
                  {cerradas.map((p) => (
                    <ItemCerrado key={p.id} sesion={sesion} p={p} />
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function ItemAbierto({ sesion, p }: { sesion: IdSesion; p: PorDecidir }) {
  const [borrador, setBorrador] = useState("");
  const [contextoEntero, setContextoEntero] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const nuevo = !p.visto;
  const { ref, onFocus } = useVistoAlVer<HTMLLIElement>(nuevo, () => useTablero.getState().marcarVisto(sesion, p.id));
  const recomendada = typeof p.recomendacion === "number" ? p.recomendacion : -1;
  const largo = (p.contexto?.length ?? 0) > CONTEXTO_CORTO;

  const contestar = async (respuesta: string) => {
    const t = respuesta.trim();
    if (!t || enviando) return;
    setEnviando(true);
    if (await responder(sesion, p.id, t)) setBorrador("");
    setEnviando(false);
  };

  return (
    <li
      ref={ref}
      tabIndex={0}
      onFocus={onFocus}
      className={cx(styles.it, styles.pd, nuevo && styles.nuevo)}
      aria-label={`Por decidir${nuevo ? ", nuevo" : ""}: ${p.pregunta}`}
    >
      <MessageCircleQuestion aria-hidden />
      <div className={styles.tx}>
        <span className={styles.pregunta}>{p.pregunta}</span>
        {p.contexto && (
          <span className={styles.porque}>
            {largo && !contextoEntero ? `${p.contexto.slice(0, CONTEXTO_CORTO).trimEnd()}…` : p.contexto}
            {largo && (
              <>
                {" "}
                <button type="button" className={styles.verMas} aria-expanded={contextoEntero} onClick={() => setContextoEntero(!contextoEntero)}>
                  {contextoEntero ? "Ver menos" : "Ver más"}
                </button>
              </>
            )}
          </span>
        )}
        <span className={styles.por}>
          <span className={styles.porIa}>Claude</span> · {horaConDia(p.creado)}
          {nuevo && <span className={styles.nv}> · nuevo</span>}
        </span>
        {p.opciones && p.opciones.length > 0 && (
          <div className={styles.opciones} role="group" aria-label="Opciones de Claude">
            {p.opciones.map((o, i) => (
              <button
                key={i}
                type="button"
                className={cx(styles.opcion, i === recomendada && styles.recomendada)}
                disabled={enviando}
                onClick={() => void contestar(o)}
                aria-label={`Responder: ${o}${i === recomendada ? " (recomendada por Claude)" : ""}`}
              >
                <span>{o}</span>
                {i === recomendada && <small>recomendada por Claude</small>}
              </button>
            ))}
          </div>
        )}
        {typeof p.recomendacion === "string" && (
          <span className={styles.porque}>
            Claude recomienda: <b>{p.recomendacion}</b>
          </span>
        )}
        <form
          className={styles.responder}
          onSubmit={(e) => {
            e.preventDefault();
            void contestar(borrador);
          }}
        >
          <input
            value={borrador}
            onChange={(e) => setBorrador(e.target.value)}
            placeholder="Escribe tu respuesta…"
            aria-label={`Tu respuesta a: ${p.pregunta}`}
            disabled={enviando}
          />
        </form>
        <div className={styles.acc}>
          <button type="button" className={styles.pildora} disabled={enviando || !borrador.trim()} onClick={() => void contestar(borrador)}>
            Responder
          </button>
          <button
            type="button"
            className={cx(styles.pildora, styles.pildoraTenue)}
            disabled={enviando}
            onClick={() => useTablero.getState().descartarPorDecidir(sesion, p.id)}
          >
            Descartar
          </button>
          {p.mensaje && (
            <button
              type="button"
              className={cx(styles.pildora, styles.pildoraTenue)}
              onClick={(e) => irAlMensaje(e.currentTarget, p.mensaje!)}
            >
              Ver en la conversación
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

function ItemCerrado({ sesion, p }: { sesion: IdSesion; p: PorDecidir }) {
  const nuevo = !p.visto;
  const { ref, onFocus } = useVistoAlVer<HTMLLIElement>(nuevo, () => useTablero.getState().marcarVisto(sesion, p.id));
  const que = p.estado === "respondida" ? "Respondiste" : "Claude la resolvió";
  return (
    <li ref={ref} tabIndex={0} onFocus={onFocus} className={cx(styles.it, styles.pd, nuevo && styles.nuevo)} aria-label={`${que}: ${p.pregunta}`}>
      <MessageCircleQuestion aria-hidden />
      <div className={styles.tx}>
        <span>{p.pregunta}</span>
        <span className={styles.porque}>
          {que}
          {p.respuesta ? `: ${p.respuesta}` : ""}
        </span>
        <span className={styles.por}>
          {p.respondidaEn ? horaConDia(p.respondidaEn) : horaConDia(p.creado)}
          {nuevo && <span className={styles.nv}> · nuevo</span>}
        </span>
      </div>
    </li>
  );
}
