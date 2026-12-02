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
 * Cada fila dice lo que lleva su actividad y si está sin novedades
 * («Ejecutando npm test · 4 min», `FUN-M-64`), con **un** reloj por minuto
 * para todo el bloque (`useMinuto`), que corre solo mientras hay algo.
 *
 * Debajo, si hay, **las tareas en segundo plano** de la sesión (`FUN-M-64`): los
 * comandos lanzados en segundo plano y los monitores, con desde cuándo corren.
 * Salen de la lista cuando el motor avisa que terminaron (ver
 * `mod-claude/hooks/fondo.js`).
 *
 * Barato por evento: lee del store solo los agentes y las tareas de la sesión
 * (sus objetos cambian únicamente con un evento suyo) y cada fila es un `memo`
 * que se vuelve a dibujar solo si cambió su agente o el minuto. No anuncia cada
 * cambio (`aria-live="off"`): lo que hace cada agente cambia a cada paso.
 */
import { memo, useMemo } from "react";
import { GitFork, Hourglass } from "lucide-react";
import type { VistaAgente } from "@/lib/ia/sesion/modelo";
import type { IdAgente, IdSesion, TareaFondo } from "@/lib/ia/sesion/protocolo";
import { cuantoLleva, fraseConTiempo, horaCorta } from "@/lib/ia/sesion/formato";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import { useMinuto } from "../useMinuto";
import s from "./Conversacion.module.css";

const trabaja = (a: VistaAgente | undefined): a is VistaAgente => !!a && (a.estado === "trabajando" || a.estado === "esperando_permiso" || a.estado === "esperando_respuesta");

export function Subagentes({ sesion, onAbrirAgente }: { sesion: IdSesion; onAbrirAgente?: (agente: IdAgente) => void }) {
  const agentes = usePanelClaude((x) => x.sesiones[sesion]?.agentes);
  const orden = usePanelClaude((x) => x.sesiones[sesion]?.ordenAgentes);
  const fondo = usePanelClaude((x) => x.sesiones[sesion]?.tareasFondo);
  const vivos = useMemo(() => (orden ?? []).map((id) => agentes?.[id]).filter(trabaja), [orden, agentes]);
  const reloj = useMinuto(vivos.length > 0 || !!fondo?.length);
  if (vivos.length === 0 && !fondo?.length) return null;
  const cuantos = vivos.length === 1 ? "1 trabajando" : `${vivos.length} trabajando`;
  return (
    <>
      {vivos.length > 0 && (
        <section className={s.subagentes} data-subagentes="" aria-label={`Subagentes, ${cuantos}`} aria-live="off">
          <h3 className={s.subagentesCab}>
            <GitFork className={s.ico} aria-hidden="true" />
            Subagentes <span>· {cuantos}</span>
          </h3>
          <ul className={s.subagentesLista}>
            {vivos.map((a) => (
              <FilaSubagente key={a.id} a={a} reloj={reloj} onAbrir={onAbrirAgente} />
            ))}
          </ul>
        </section>
      )}
      {fondo && fondo.length > 0 && <TareasFondo tareas={fondo} agentes={agentes} reloj={reloj} />}
    </>
  );
}

const FilaSubagente = memo(function FilaSubagente({ a, reloj, onAbrir }: { a: VistaAgente; reloj: number; onAbrir?: (agente: IdAgente) => void }) {
  const espera = a.estado === "esperando_permiso" || a.estado === "esperando_respuesta";
  const estado =
    a.estado === "esperando_permiso"
      ? "Espera tu permiso"
      : a.estado === "esperando_respuesta"
        ? "Te hace una pregunta"
        : a.actividad?.clase === "fondo"
          ? "Espera en segundo plano"
          : "Trabajando";
  // Lo que hace ahora y lo que lleva: «Ejecutando npm test · 4 min» (`FUN-M-64`).
  const ahora = a.actividad ? fraseConTiempo(a.actividad, reloj) : "Empezando";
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

/**
 * Las tareas en segundo plano (`FUN-M-64`): qué es («Comando», «Monitor»), lo
 * que dijo Claude que hace o su comando, y desde cuándo corre («desde 14:20 ·
 * 12 min»). No se abren: su salida la lee Claude cuando terminan.
 */
const TareasFondo = memo(function TareasFondo({
  tareas,
  agentes,
  reloj,
}: {
  tareas: TareaFondo[];
  agentes?: Record<IdAgente, VistaAgente>;
  reloj: number;
}) {
  const cuantas = tareas.length === 1 ? "1 sigue corriendo" : `${tareas.length} siguen corriendo`;
  return (
    <section className={s.subagentes} data-tareas-fondo="" aria-label={`En segundo plano, ${cuantas}`} aria-live="off">
      <h3 className={s.subagentesCab}>
        <Hourglass className={s.ico} aria-hidden="true" />
        En segundo plano <span>· {cuantas}</span>
      </h3>
      <ul className={s.subagentesLista}>
        {tareas.map((t) => {
          const que = t.clase === "comando" ? "Comando" : t.clase === "monitor" ? "Monitor" : "Tarea";
          const lleva = cuantoLleva(t.desde, reloj);
          const cuando = `desde ${horaCorta(t.desde)}${lleva ? ` · ${lleva}` : ""}`;
          const de = t.agente ? agentes?.[t.agente]?.tipoAgente : undefined;
          const principal = t.descripcion ?? t.comando ?? t.id;
          const conComando = !!t.descripcion && !!t.comando;
          const titulo = [que, principal, conComando ? t.comando : undefined, de ? `lo lanzó ${de}` : undefined, cuando].filter(Boolean).join(" · ");
          return (
            <li key={t.id}>
              <div className={`${s.subagente} ${s.fondo}`} data-nav="" tabIndex={-1} title={titulo} aria-label={titulo}>
                <span className={s.subagenteNodo} aria-hidden="true" />
                <span className={s.subagenteL1}>
                  <b>{que}</b>
                  <small>{cuando}</small>
                </span>
                <span className={s.subagenteTarea}>{principal}</span>
                {conComando && (
                  <span className={s.subagenteAhora}>
                    <code>{t.comando}</code>
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
});
