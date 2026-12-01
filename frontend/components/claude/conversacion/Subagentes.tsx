"use client";
/**
 * Los subagentes que trabajan, al final de la conversación (`FUN-XL-06`,
 * `DEF-222`): un bloque «Subagentes» con uno por fila —tipo, su tarea en una
 * línea, qué hace ahora y el nodo de su estado—. Lo nuevo de la sesión aparece
 * arriba y el bloque se queda abajo. Cuando un agente termina sale de acá y
 * queda en la conversación, donde terminó, como «Terminó …» (el paso
 * `agente_fin` del rastro). Si Claude lo retoma (`SendMessage`), vuelve a
 * trabajar y vuelve acá (`DEF-228`). Sin ninguno trabajando no se dibuja.
 *
 * Barato por evento: lee del store solo los agentes de la sesión (su objeto
 * cambia únicamente con un evento de un agente) y cada fila es un `memo` que
 * se vuelve a dibujar solo si cambió su agente. No anuncia cada cambio
 * (`aria-live="off"`): lo que hace cada agente cambia a cada paso.
 */
import { memo, useMemo } from "react";
import { GitFork } from "lucide-react";
import type { VistaAgente } from "@/lib/ia/sesion/modelo";
import type { IdAgente, IdSesion } from "@/lib/ia/sesion/protocolo";
import { fraseDeActividad } from "@/lib/ia/sesion/formato";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import s from "./Conversacion.module.css";

const trabaja = (a: VistaAgente | undefined): a is VistaAgente => !!a && (a.estado === "trabajando" || a.estado === "esperando_permiso" || a.estado === "esperando_respuesta");

export function Subagentes({ sesion, onAbrirAgente }: { sesion: IdSesion; onAbrirAgente?: (agente: IdAgente) => void }) {
  const agentes = usePanelClaude((x) => x.sesiones[sesion]?.agentes);
  const orden = usePanelClaude((x) => x.sesiones[sesion]?.ordenAgentes);
  const vivos = useMemo(() => (orden ?? []).map((id) => agentes?.[id]).filter(trabaja), [orden, agentes]);
  if (vivos.length === 0) return null;
  const cuantos = vivos.length === 1 ? "1 trabajando" : `${vivos.length} trabajando`;
  return (
    <section className={s.subagentes} data-subagentes="" aria-label={`Subagentes, ${cuantos}`} aria-live="off">
      <h3 className={s.subagentesCab}>
        <GitFork className={s.ico} aria-hidden="true" />
        Subagentes <span>· {cuantos}</span>
      </h3>
      <ul className={s.subagentesLista}>
        {vivos.map((a) => (
          <FilaSubagente key={a.id} a={a} onAbrir={onAbrirAgente} />
        ))}
      </ul>
    </section>
  );
}

const FilaSubagente = memo(function FilaSubagente({ a, onAbrir }: { a: VistaAgente; onAbrir?: (agente: IdAgente) => void }) {
  const espera = a.estado === "esperando_permiso" || a.estado === "esperando_respuesta";
  const estado = a.estado === "esperando_permiso" ? "Espera tu permiso" : a.estado === "esperando_respuesta" ? "Te hace una pregunta" : "Trabajando";
  const ahora = a.actividad ? fraseDeActividad(a.actividad) : "Empezando";
  const titulo = `${a.tipoAgente} · ${a.tarea} · ${estado} · ${ahora}`;
  return (
    <li>
      <button
        type="button"
        className={s.subagente}
        data-nav=""
        data-tono={espera ? "aviso" : "trabaja"}
        title={`${titulo}. Ver su conversación`}
        aria-label={titulo}
        disabled={!onAbrir}
        onClick={() => onAbrir?.(a.id)}
      >
        <span className={s.subagenteNodo} aria-hidden="true" />
        <span className={s.subagenteL1}>
          <b>{a.tipoAgente}</b>
          <small>{estado}</small>
        </span>
        {a.tarea && <span className={s.subagenteTarea}>{a.tarea}</span>}
        <span className={s.subagenteAhora}>{ahora}</span>
      </button>
    </li>
  );
});
