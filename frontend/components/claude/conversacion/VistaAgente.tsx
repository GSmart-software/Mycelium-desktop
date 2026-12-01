"use client";
/**
 * Ver un subagente (`FUN-XL-06`, spec § 4.11): su conversación reemplaza a la de
 * la sesión en el área central, en solo lectura. Cabecera con matiz de glow y
 * «← <sesión>», el encargo punteado, la hifa punteada, su línea de actividad y,
 * en lugar del compositor, «Solo lectura…». Si la sesión pide permiso mientras
 * tanto, una franja ámbar arriba; nunca se cambia de vista sola.
 *
 * La conversación sale de su transcripción (`panelClaude.agente`), que se vuelve
 * a leer cuando el agente da un paso o termina; sin transcripción, de lo que la
 * sesión sabe de él en vivo.
 */
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Columns2, Eye, MessageCircleQuestion, ShieldAlert } from "lucide-react";
import type { EventoSesion } from "@/lib/ia/sesion/protocolo";
import { vistaVacia, type VistaSesion } from "@/lib/ia/sesion/modelo";
import { panelClaude } from "@/lib/ia/sesion/comandos";
import { horaLarga } from "@/lib/ia/sesion/formato";
import { vistaDeAgente } from "@/lib/ia/sesion/reductor";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import { useVaultSessionStore } from "@/stores/vaultSessionStore";
import { Hilo, type AccionesHilo } from "./Hilo";
import { LineaActividad } from "./LineaActividad";
import { FondoMicelio } from "./util";
import s from "./Conversacion.module.css";

export function VistaAgente({
  vista,
  agente,
  acciones,
  onVolver,
  onIrAlPaso,
  onAbrirAlLado,
}: {
  vista: VistaSesion;
  agente: string;
  acciones: AccionesHilo;
  onVolver?: () => void;
  onIrAlPaso: (destino: unknown) => void;
  onAbrirAlLado?: (agente: string) => void;
}) {
  const a = vista.agentes[agente];
  const demo = usePanelClaude((x) => !!x.demos[vista.id]);
  const vault = useVaultSessionStore((x) => x.rutaActual);
  const [eventos, setEventos] = useState<EventoSesion[]>([]);

  // Se lee al abrirlo y se vuelve a leer cuando el agente avanza.
  useEffect(() => {
    if (demo || !vault) return;
    let vigente = true;
    panelClaude
      .agente(vault, vista.id, agente)
      .then((ev) => vigente && setEventos(Array.isArray(ev) ? ev : []))
      .catch(() => vigente && setEventos([]));
    return () => {
      vigente = false;
    };
  }, [demo, vault, vista.id, agente, a?.pasos, a?.estado]);

  // Solo lo que `vistaDeAgente` lee de la sesión: así un delta de la conversación
  // principal no vuelve a reducir la transcripción entera del subagente.
  const { id, creada, pasos } = vista;
  const sub = useMemo(
    () => vistaDeAgente({ ...vistaVacia(id, creada), pasos, agentes: a ? { [agente]: a } : {} }, agente, eventos),
    [id, creada, pasos, a, agente, eventos],
  );
  const accionesSub = useMemo(() => ({ ...acciones, onResponderPermiso: undefined }), [acciones]);
  const datosSub = useMemo(() => (a ? { tipoAgente: a.tipoAgente, tarea: a.tarea, inicio: a.inicio } : undefined), [a]);
  // El encargo: el primer mensaje de la transcripción; si no hay, la tarea que se anunció.
  const tieneEncargo = sub.elementos.some((e) => e.tipo === "usuario");

  if (!a) {
    return (
      <div className={s.raiz}>
        <div className={s.lectura}>
          <span>Este subagente ya no está en la sesión.</span>
          <button className={`${s.btn} ${s.chico}`} onClick={onVolver}>
            Volver a la sesión
          </button>
        </div>
      </div>
    );
  }
  const trabaja = a.estado === "trabajando" || a.estado === "esperando_permiso" || a.estado === "esperando_respuesta";
  const estado = trabaja ? "Trabajando" : a.estado === "error" ? "Falló" : `Terminó ${a.fin ? horaLarga(a.fin) : ""}`.trim();
  const pendiente = vista.permisosPendientes[0];
  const pedido = pendiente ? vista.elementos.find((e) => e.tipo === "permiso" && e.id === pendiente) : undefined;
  // La pregunta de este subagente se responde en la conversación de la sesión (`DEF-229`).
  const preguntaSuya = (vista.preguntasPendientes ?? []).some((id) => vista.elementos.some((e) => e.tipo === "pregunta" && e.id === id && e.agente === agente));
  const actividad = a.actividad ?? { verbo: trabaja ? "Trabajando" : "Terminó", desde: a.inicio, tono: "quieta" as const };

  return (
    <>
      <header className={s.agCab}>
        <button className={s.volver} title="Volver a la sesión (Esc)" onClick={onVolver}>
          <ArrowLeft className={s.ico} aria-hidden="true" />
          <span>{vista.titulo}</span>
        </button>
        <div className={s.tt}>
          <b>
            {a.tipoAgente} · {a.tarea}
          </b>
          <small className={trabaja ? s.trabaja : undefined} role="status">
            <span className={`${s.pt} ${trabaja ? s.ptTrabaja : ""}`} aria-hidden="true" />
            Subagente · {estado} <span className={s.sl}>solo lectura</span>
          </small>
        </div>
        {onAbrirAlLado && (
          <button className={s.icoBtn} title="Abrir al lado, en una división de Mycelium" aria-label="Abrir al lado" onClick={() => onAbrirAlLado(agente)}>
            <Columns2 className={s.ico} aria-hidden="true" />
          </button>
        )}
      </header>
      {pedido && pedido.tipo === "permiso" && (
        <div className={s.franja} role="alert">
          <ShieldAlert className={s.ico} aria-hidden="true" />
          <span>
            La sesión espera tu permiso para <code>{pedido.pedido.resumen}</code>
          </span>
          <button className={`${s.btn} ${s.chico}`} onClick={onVolver}>
            Ir a la sesión
          </button>
        </div>
      )}
      {!pedido && preguntaSuya && (
        <div className={s.franja} role="alert">
          <MessageCircleQuestion className={s.ico} aria-hidden="true" />
          <span>{a.tipoAgente} te hace una pregunta: se responde en la sesión.</span>
          <button className={`${s.btn} ${s.chico}`} onClick={onVolver}>
            Ir a la sesión
          </button>
        </div>
      )}
      <div className={s.hiloWrap}>
        <FondoMicelio />
        <Hilo
          vista={sub}
          acciones={accionesSub}
          sub={datosSub}
          encargo={tieneEncargo ? undefined : a.tarea}
          etiqueta="Conversación del subagente (solo lectura)"
        />
      </div>
      <LineaActividad
        actividad={actividad}
        abrir={acciones.abrir}
        onIr={onIrAlPaso}
        quien={`el subagente ${a.tipoAgente}`}
      />
      <div className={s.lectura}>
        <Eye className={s.ico} aria-hidden="true" />
        <span>Solo lectura: los subagentes no reciben mensajes. Para pedir algo, habla con Claude en la sesión.</span>
        <button className={`${s.btn} ${s.chico}`} onClick={onVolver}>
          Volver a la sesión
        </button>
      </div>
    </>
  );
}
