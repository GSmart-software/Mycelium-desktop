"use client";
/**
 * «Para comprobar» (`FUN-M-62`): lo que Claude deja con `mycelium_tablero
 * comprobar` para que el usuario lo pruebe — lo que solo él puede verificar —.
 * Va debajo de «Por decidir». Los pasos de una llamada van juntos, bajo su
 * título si Claude lo dio.
 *
 * El usuario marca cada uno **✓ Funciona** o **✗ No funciona** (✗ pide antes un
 * comentario opcional, «¿Qué pasó?»). **Solo queda anotado**: no se le manda
 * nada a Claude, que lo ve al leer el tablero. Las comprobadas se pliegan en
 * «n comprobadas», donde se comentan o se reabren.
 */
import { Check, ClipboardCheck, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import type { Comprobacion } from "@/lib/ia/sesion/tablero";
import { horaConDia } from "@/lib/ia/sesion/formato";
import { useTablero } from "@/stores/tableroStore";
import { useVistoAlVer } from "./comun";
import styles from "./Tablero.module.css";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
const vivo = <T extends { descartado?: number }>(x: T) => x.descartado === undefined;

/** Las abiertas, agrupadas por la llamada que las dejó (en orden de llegada). */
function agrupar(abiertas: Comprobacion[]): { grupo: string; titulo?: string; items: Comprobacion[] }[] {
  const grupos: { grupo: string; titulo?: string; items: Comprobacion[] }[] = [];
  for (const c of abiertas) {
    const g = grupos.find((x) => x.grupo === c.grupo);
    if (g) g.items.push(c);
    else grupos.push({ grupo: c.grupo, titulo: c.titulo, items: [c] });
  }
  return grupos;
}

/**
 * Al marcar una, el elemento sale de la lista: el foco pasa a la siguiente que
 * espera (o a la anterior), y si no queda ninguna, al botón de las comprobadas.
 */
function enfocarVecina(li: HTMLElement | null) {
  const sec = li?.closest("section");
  if (!li || !sec) return;
  const todas = Array.from(sec.querySelectorAll<HTMLElement>("li[data-comprobar]"));
  const i = todas.indexOf(li);
  const destino = todas[i + 1] ?? todas[i - 1] ?? sec.querySelector<HTMLElement>("[data-ver-comprobadas]");
  requestAnimationFrame(() => destino?.focus());
}

export function SeccionParaComprobar({
  sesion,
  items,
  cabecera,
  plegada,
}: {
  sesion: IdSesion;
  items: Comprobacion[];
  /** La cabecera de la sección (la arma el tablero, con su chevrón). */
  cabecera: (titulo: ReactNode, numero: number, nuevos: number) => ReactNode;
  plegada: boolean;
}) {
  const [verComprobadas, setVerComprobadas] = useState(false);
  const vivas = items.filter(vivo);
  const abiertas = vivas.filter((c) => !c.resultado);
  const comprobadas = vivas.filter((c) => c.resultado).sort((a, b) => (b.marcadaEn ?? 0) - (a.marcadaEn ?? 0));
  const nuevos = abiertas.filter((c) => !c.visto).length;
  const grupos = agrupar(abiertas);
  const textoComprobadas = comprobadas.length === 1 ? "1 comprobada" : `${comprobadas.length} comprobadas`;
  const fallan = comprobadas.filter((c) => c.resultado === "falla").length;

  return (
    <section className={cx(styles.sec, styles.secPc, plegada && styles.secPlegada)} aria-labelledby={`tb-pc-${sesion}`}>
      {cabecera(
        <>
          <ClipboardCheck size={14} aria-hidden /> Para comprobar
        </>,
        abiertas.length,
        nuevos,
      )}
      {!plegada && (
        <div id={`tb-pc-${sesion}-cuerpo`} className={styles.secCuerpo}>
          {abiertas.length === 0 && <p className={styles.vacio}>Lo que Claude deje para que pruebes aparece aquí.</p>}
          {grupos.map((g) => (
            <div key={g.grupo} className={styles.pcGrupo}>
              {g.titulo && <p className={styles.sub}>{g.titulo}</p>}
              <ul className={styles.lista} aria-label={g.titulo ? `Para comprobar: ${g.titulo}` : "Para comprobar"}>
                {g.items.map((c) => (
                  <ItemAbierta key={c.id} sesion={sesion} c={c} />
                ))}
              </ul>
            </div>
          ))}
          {comprobadas.length > 0 && (
            <>
              <button
                type="button"
                data-ver-comprobadas
                className={styles.verCerradas}
                aria-expanded={verComprobadas}
                onClick={() => setVerComprobadas(!verComprobadas)}
              >
                {verComprobadas ? "Ocultar" : "Ver"} {textoComprobadas}
                {fallan > 0 && ` · ${fallan === 1 ? "1 no funciona" : `${fallan} no funcionan`}`}
              </button>
              {verComprobadas && (
                <ul className={cx(styles.lista, styles.cerradas, styles.pcHechas)} aria-label="Comprobadas">
                  {comprobadas.map((c) => (
                    <ItemComprobada key={c.id} sesion={sesion} c={c} />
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

/** El campo del comentario: Enter guarda, Escape cancela. */
function CampoComentario({
  etiqueta,
  inicial,
  boton,
  onGuardar,
  onCancelar,
}: {
  etiqueta: string;
  inicial?: string;
  boton: ReactNode;
  onGuardar: (comentario: string) => void;
  onCancelar: () => void;
}) {
  const [texto, setTexto] = useState(inicial ?? "");
  return (
    <form
      className={styles.responder}
      onSubmit={(e) => {
        e.preventDefault();
        onGuardar(texto);
      }}
    >
      <input
        autoFocus
        value={texto}
        maxLength={1000}
        onChange={(e) => setTexto(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancelar();
          }
        }}
        placeholder="¿Qué pasó? (opcional)"
        aria-label={etiqueta}
      />
      <div className={styles.acc}>
        <button type="submit" className={styles.pildora}>
          {boton}
        </button>
        <button type="button" className={cx(styles.pildora, styles.pildoraTenue)} onClick={onCancelar}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

function ItemAbierta({ sesion, c }: { sesion: IdSesion; c: Comprobacion }) {
  const [comentandoFalla, setComentandoFalla] = useState(false);
  const nuevo = !c.visto;
  const { ref, onFocus } = useVistoAlVer<HTMLLIElement>(nuevo, () => useTablero.getState().marcarVisto(sesion, c.id));
  const marcar = (resultado: "ok" | "falla", comentario?: string) => {
    enfocarVecina(ref.current);
    useTablero.getState().marcarComprobacion(sesion, c.id, resultado, comentario);
  };
  const volverAlItem = () => {
    setComentandoFalla(false);
    requestAnimationFrame(() => ref.current?.focus());
  };

  return (
    <li
      ref={ref}
      tabIndex={0}
      data-comprobar
      onFocus={onFocus}
      className={cx(styles.it, nuevo && styles.nuevo)}
      aria-label={`Para comprobar${nuevo ? ", nuevo" : ""}: ${c.texto}`}
      onKeyDown={(e) => {
        if (e.key === "Delete" && e.target === e.currentTarget) {
          enfocarVecina(e.currentTarget);
          useTablero.getState().descartar(sesion, c.id);
        }
      }}
    >
      <ClipboardCheck aria-hidden />
      <div className={styles.tx}>
        <span>{c.texto}</span>
        <span className={styles.por}>
          <span className={styles.porIa}>Claude</span> · {horaConDia(c.creado)}
          {c.reabierta && " · la reabriste"}
          {nuevo && <span className={styles.nv}> · nuevo</span>}
        </span>
        {comentandoFalla ? (
          <CampoComentario
            etiqueta={`Qué pasó al comprobar: ${c.texto}`}
            boton={
              <>
                <X size={12} aria-hidden /> Anotar que no funciona
              </>
            }
            onGuardar={(comentario) => marcar("falla", comentario)}
            onCancelar={volverAlItem}
          />
        ) : (
          <div className={styles.acc} role="group" aria-label="Resultado">
            <button type="button" className={cx(styles.pildora, styles.pcOk)} onClick={() => marcar("ok")} aria-label={`Funciona: ${c.texto}`}>
              <Check size={12} aria-hidden /> Funciona
            </button>
            <button
              type="button"
              className={cx(styles.pildora, styles.pcFalla)}
              onClick={() => setComentandoFalla(true)}
              aria-label={`No funciona: ${c.texto}`}
            >
              <X size={12} aria-hidden /> No funciona
            </button>
          </div>
        )}
      </div>
      <button
        type="button"
        className={styles.quitar}
        onClick={(e) => {
          enfocarVecina(e.currentTarget.closest("li"));
          useTablero.getState().descartar(sesion, c.id);
        }}
        title="Descartar (queda en el historial)"
        aria-label={`Descartar: ${c.texto}`}
      >
        <X size={12} aria-hidden />
      </button>
    </li>
  );
}

function ItemComprobada({ sesion, c }: { sesion: IdSesion; c: Comprobacion }) {
  const [comentando, setComentando] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  const ok = c.resultado === "ok";
  const que = ok ? "Funciona" : "No funciona";
  const volver = () => {
    setComentando(false);
    requestAnimationFrame(() => ref.current?.focus());
  };

  return (
    <li ref={ref} tabIndex={0} className={styles.it} aria-label={`${que}: ${c.texto}${c.comentario ? `. Comentario: ${c.comentario}` : ""}`}>
      {ok ? <Check aria-hidden className={styles.pcIconoOk} /> : <X aria-hidden className={styles.pcIconoFalla} />}
      <div className={styles.tx}>
        <span>{c.texto}</span>
        {c.titulo && <span className={styles.porque}>{c.titulo}</span>}
        {c.comentario && !comentando && <span className={styles.porque}>«{c.comentario}»</span>}
        <span className={styles.por}>
          <span className={ok ? styles.pcTxOk : styles.pcTxFalla}>{que}</span> · <span className={styles.porTu}>Tú</span>
          {c.marcadaEn ? ` · ${horaConDia(c.marcadaEn)}` : ""}
          {c.leidoPorIa ? " · Claude lo vio" : ""}
        </span>
        {comentando ? (
          <CampoComentario
            etiqueta={`Comentario sobre: ${c.texto}`}
            inicial={c.comentario}
            boton="Guardar"
            onGuardar={(comentario) => {
              useTablero.getState().marcarComprobacion(sesion, c.id, c.resultado ?? "ok", comentario);
              volver();
            }}
            onCancelar={volver}
          />
        ) : (
          <div className={styles.acc}>
            <button type="button" className={cx(styles.pildora, styles.pildoraTenue)} onClick={() => setComentando(true)}>
              {c.comentario ? "Editar el comentario" : "Comentar"}
            </button>
            <button
              type="button"
              className={cx(styles.pildora, styles.pildoraTenue)}
              onClick={() => {
                enfocarVecina(ref.current);
                useTablero.getState().reabrirComprobacion(sesion, c.id);
              }}
            >
              Reabrir
            </button>
          </div>
        )}
      </div>
    </li>
  );
}
