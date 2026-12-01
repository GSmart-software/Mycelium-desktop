"use client";

/**
 * Las preguntas de Claude en la conversación (`DEF-229`): cuando Claude usa
 * AskUserQuestion, una tarjeta en la hifa, al estilo de la compuerta de un
 * permiso, con cada pregunta, sus opciones (botones de radio si se elige una,
 * casillas si se eligen varias), «Otro» con su campo de texto y la vista
 * previa de lo elegido. Respondida, queda como un paso: «Respondiste: …».
 *
 * Teclado: ↑ ↓ entre las opciones (de una pregunta a la siguiente), Espacio
 * marca, Enter responde cuando todas tienen respuesta. La tarjeta entera es
 * una parada de ↑ ↓ de la conversación (`data-nav`); Enter sobre ella entra a
 * la primera opción.
 */
import { memo, useId, useState } from "react";
import { MessageCircleQuestion, Send } from "lucide-react";
import type { Elemento } from "@/lib/ia/sesion/modelo";
import type { PreguntaClaude } from "@/lib/ia/sesion/protocolo";
import { ELECCION_VACIA, elegir, esLibre, escribirOtro, respuestasDe, resumenRespuestas, type Eleccion } from "@/lib/ia/sesion/preguntas";
import s from "./Conversacion.module.css";

type ElPregunta = Extract<Elemento, { tipo: "pregunta" }>;

/** Las paradas de ↑ ↓ dentro de la tarjeta: cada opción y cada campo de texto. */
const PARADA = "[data-parada]";

export const TarjetaPregunta = memo(function TarjetaPregunta({
  el,
  orden,
  total,
  agente,
  puede,
  responder,
}: {
  el: ElPregunta;
  orden: number;
  total: number;
  /** El tipo del subagente que pregunta, si no es Claude en la sesión. */
  agente?: string;
  puede: boolean;
  responder?: (pregunta: string, respuestas: Record<string, string>) => Promise<boolean> | void;
}) {
  const [elecciones, setElecciones] = useState<Eleccion[]>(() => el.preguntas.map(() => ELECCION_VACIA));
  const [enviando, setEnviando] = useState(false);
  const base = useId();
  const respuestas = respuestasDe(el.preguntas, elecciones);
  const lista = puede && !!respuestas && !enviando;
  const varias = el.preguntas.length > 1;

  const cambiar = (i: number, f: (e: Eleccion) => Eleccion) =>
    setElecciones((xs) => xs.map((x, j) => (j === i ? f(x) : x)));

  const enviar = async () => {
    if (!lista || !respuestas || !responder) return;
    setEnviando(true);
    const ok = await responder(el.id, respuestas);
    // Si el servicio no la aceptó, se puede volver a intentar (el motivo sale como mensaje del sistema).
    if (ok === false) setEnviando(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const objetivo = e.target as HTMLElement;
    const raiz = e.currentTarget;
    // Enter sobre la tarjeta (una parada de la conversación): entra a la primera opción.
    if (e.key === "Enter" && objetivo === raiz) {
      e.preventDefault();
      raiz.querySelector<HTMLElement>(PARADA)?.focus();
      return;
    }
    if (!objetivo.matches(PARADA)) return;
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !e.altKey && !e.ctrlKey) {
      e.preventDefault();
      e.stopPropagation();
      const paradas = [...raiz.querySelectorAll<HTMLElement>(PARADA)].filter((x) => !(x as HTMLInputElement).disabled);
      const i = paradas.indexOf(objetivo);
      const j = e.key === "ArrowDown" ? Math.min(paradas.length - 1, i + 1) : Math.max(0, i - 1);
      const sig = paradas[j];
      sig?.focus();
      // En una pregunta de una sola respuesta, moverse es elegir (como un grupo de radio).
      if (sig instanceof HTMLInputElement && sig.type === "radio" && sig.name === (objetivo as HTMLInputElement).name && !sig.checked) sig.click();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      // En una opción o un campo de texto: responde si ya está todo.
      e.preventDefault();
      void enviar();
    }
  };

  return (
    <section
      className={`${s.compuerta} ${s.tarjetaPregunta}`}
      data-pregunta={el.id}
      data-paso={el.id}
      data-nav=""
      tabIndex={-1}
      aria-labelledby={`${base}-t`}
      onKeyDown={onKeyDown}
    >
      <h3 id={`${base}-t`}>
        <MessageCircleQuestion className={s.ico} aria-hidden="true" />
        {agente ? `${agente} te ${varias ? `hace ${el.preguntas.length} preguntas` : "pregunta"}` : varias ? `Claude te hace ${el.preguntas.length} preguntas` : "Claude te pregunta"}
        {total > 1 && <small>{`${orden} de ${total}`}</small>}
      </h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void enviar();
        }}
      >
        {el.preguntas.map((p, i) => (
          <UnaPregunta
            key={p.pregunta}
            p={p}
            id={`${base}-${i}`}
            e={elecciones[i] ?? ELECCION_VACIA}
            deshabilitada={!puede || enviando}
            onElegir={(op) => cambiar(i, (x) => elegir(p, x, op))}
            onTexto={(t) => cambiar(i, (x) => escribirOtro(p, x, t))}
          />
        ))}
        {puede ? (
          <div className={s.acc}>
            <button type="submit" className={s.btn} disabled={!lista} aria-disabled={!lista}>
              <Send className={s.ico} aria-hidden="true" />
              {enviando ? "Respondiendo…" : "Responder"}
            </button>
            {!respuestas && <span className={s.que}>{varias ? "Responde todas las preguntas." : "Elige una respuesta."}</span>}
            <span className={s.atajo} aria-hidden="true">
              <kbd>↑</kbd>
              <kbd>↓</kbd>
              <kbd>Espacio</kbd>
              <kbd>Enter</kbd>
            </span>
          </div>
        ) : (
          <p className={s.que}>Responde esta pregunta en la terminal.</p>
        )}
      </form>
    </section>
  );
});

function UnaPregunta({
  p,
  id,
  e,
  deshabilitada,
  onElegir,
  onTexto,
}: {
  p: PreguntaClaude;
  id: string;
  e: Eleccion;
  deshabilitada: boolean;
  onElegir: (opcion: string | null) => void;
  onTexto: (texto: string) => void;
}) {
  const tipo = p.multiple ? "checkbox" : "radio";
  const leyenda = `${id}-l`;
  const libre = esLibre(p);
  return (
    <fieldset className={s.pq} role={libre ? "group" : p.multiple ? "group" : "radiogroup"} aria-labelledby={leyenda} disabled={deshabilitada}>
      <legend id={leyenda} className={s.pqLeyenda}>
        {p.encabezado && <span className={s.pqChip}>{p.encabezado}</span>}
        <span>{p.pregunta}</span>
        {p.multiple && !libre && <small> · puedes elegir varias</small>}
      </legend>
      {p.ayuda && <p className={s.que}>{p.ayuda}</p>}
      {libre ? (
        <input
          className={s.pqCampo}
          data-parada=""
          type={p.forma === "numero" ? "number" : "text"}
          min={p.min}
          max={p.max}
          step={p.incremento}
          value={e.texto}
          onChange={(x) => onTexto(x.target.value)}
          placeholder={p.forma === "numero" && p.min !== undefined && p.max !== undefined ? `Entre ${p.min} y ${p.max}${p.unidad ? ` ${p.unidad}` : ""}` : "Escribe tu respuesta"}
          aria-label={p.encabezado ?? p.pregunta}
        />
      ) : (
        <ul className={s.pqOpciones}>
          {p.opciones.map((o, k) => {
            const marcada = e.elegidas.includes(o.etiqueta);
            const desc = `${id}-d${k}`;
            return (
              <li key={o.etiqueta}>
                <label className={`${s.pqOpcion} ${marcada ? s.pqMarcada : ""}`}>
                  <input
                    type={tipo}
                    name={id}
                    data-parada=""
                    checked={marcada}
                    onChange={() => onElegir(o.etiqueta)}
                    aria-describedby={o.descripcion ? desc : undefined}
                  />
                  <span className={s.pqTx}>
                    <b>{o.etiqueta}</b>
                    {o.descripcion && <small id={desc}>{o.descripcion}</small>}
                  </span>
                </label>
                {marcada && o.vista_previa && (
                  <pre className={`${s.desplazable} ${s.pqPrevia}`} tabIndex={0} aria-label={`Vista previa de ${o.etiqueta}`}>
                    {o.vista_previa}
                  </pre>
                )}
              </li>
            );
          })}
          <li>
            <label className={`${s.pqOpcion} ${e.otro ? s.pqMarcada : ""}`}>
              <input type={tipo} name={id} data-parada="" checked={e.otro} onChange={() => onElegir(null)} />
              <span className={s.pqTx}>
                <b>Otro</b>
              </span>
            </label>
            {/* Siempre a la vista: escribir en él marca «Otro». */}
            <input
              className={`${s.pqCampo} ${s.pqOtro}`}
              data-parada=""
              type="text"
              value={e.texto}
              onChange={(x) => onTexto(x.target.value)}
              placeholder="Escribe otra respuesta…"
              aria-label={`Otra respuesta para «${p.encabezado ?? p.pregunta}»`}
            />
          </li>
        </ul>
      )}
    </fieldset>
  );
}

/** Una pregunta que ya no espera: un paso sobre la hifa con lo que se respondió. */
export function PasoPregunta({ el }: { el: ElPregunta }) {
  const verbo =
    el.estado === "respondida"
      ? el.por === "terminal"
        ? "Respondiste en la terminal:"
        : "Respondiste:"
      : el.por === "terminal"
        ? "La pregunta se respondió en la terminal"
        : "La pregunta quedó sin responder";
  const resumen = el.respuestas ? resumenRespuestas(el.preguntas, el.respuestas) : "";
  return (
    <div className={s.rastro}>
      <div className={`${s.paso} ${s.nodoAmbar}`} data-paso={el.id}>
        <div data-nav="" className={s.lin} tabIndex={-1} title={el.preguntas.map((p) => p.pregunta).join("\n")}>
          <MessageCircleQuestion className={s.ico} aria-hidden="true" />
          <span className={s.verbo}>{verbo}</span>
          {resumen && <span className={s.obj}>{resumen}</span>}
        </div>
      </div>
    </div>
  );
}
