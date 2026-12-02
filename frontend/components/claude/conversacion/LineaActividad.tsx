"use client";
/**
 * La línea de actividad (`FUN-XL-06`, spec § 4.3): el presente, armado por
 * Mycelium con los eventos (sin tokens). Fija sobre el compositor, siempre a la
 * vista mientras la sesión vive. Sin cronómetro: dice «desde 14:22:31» y, con
 * el reloj por minuto (`useMinuto`, solo mientras algo trabaja o espera), lo
 * que lleva y si está sin novedades (`FUN-M-64`: «Ejecutando `npm test` · 4
 * min»). No es una región viva (anunciaría cada herramienta); su nombre
 * accesible dice la frase entera.
 */
import { memo } from "react";
import { ChevronDown, ListTodo } from "lucide-react";
import type { ItemPlan } from "@/lib/ia/sesion/protocolo";
import type { Actividad } from "@/lib/ia/sesion/modelo";
import { actividadConTiempo, horaCorta, horaEnPalabras, horaLarga, textoActividad, tiempoDeActividad } from "@/lib/ia/sesion/formato";
import { pasoDelPlan } from "@/lib/ia/sesion/reductor";
import { Objeto, type AbrirNota } from "./util";
import { useMinuto } from "../useMinuto";
import s from "./Conversacion.module.css";

const TRABAJA = new Set(["pensando", "escribiendo", "paso", "agentes"]);
const AVISO = new Set(["permiso", "pregunta", "terminal", "reintento"]);
const ERROR = new Set(["error", "limite"]);
const QUIETA = new Set(["quieta", "interrumpido", "terminada", "terminado", "conectando"]);

export const LineaActividad = memo(function LineaActividad({
  actividad,
  abrir,
  plan,
  pendientes,
  tareasAbiertas,
  onTareas,
  onIr,
  onResponderTerminal,
  quien = "Claude",
}: {
  actividad: Actividad;
  abrir: AbrirNota;
  /** Sin plan (la vista de un subagente) no hay chip. */
  plan?: ItemPlan[];
  pendientes?: number;
  tareasAbiertas?: boolean;
  onTareas?: () => void;
  onIr: (destino: Actividad["destino"]) => void;
  onResponderTerminal?: () => void;
  quien?: string;
}) {
  const a = actividad;
  const clase = a.clase ?? "quieta";
  const tono = TRABAJA.has(clase) ? s.actTrabaja : AVISO.has(clase) || a.tono === "aviso" ? s.actAviso : ERROR.has(clase) || a.tono === "error" ? s.actError : "";
  const conHoraDesde = !QUIETA.has(clase) && clase !== "reintento" && clase !== "limite";
  const ahora = useMinuto(actividadConTiempo(clase));
  const tiempo = tiempoDeActividad(a, ahora);
  // Fuera del texto que se recorta, a la derecha: lo que lleva y desde cuándo
  // («4 min · desde 14:22»); en el primer minuto, «desde 14:22:31».
  const desde =
    QUIETA.has(clase) && clase !== "conectando"
      ? horaCorta(a.desde)
      : conHoraDesde
        ? tiempo.lleva
          ? `${tiempo.lleva} · desde ${horaCorta(a.desde)}`
          : `desde ${horaLarga(a.desde)}`
        : "";
  const frase = textoActividad(a, { conHora: true, conTiempo: true, ahora });

  let objeto: React.ReactNode = null;
  if (clase === "permiso" && a.objeto) objeto = <> para <code>{a.objeto}</code></>;
  else if (clase === "pregunta" && a.objeto) objeto = <>: {a.objeto}</>;
  else if (clase === "paso" && a.objeto) objeto = <> <Objeto objeto={a.objeto} abrir={abrir} codigo={a.clasePaso === "ejecutar"} /></>;
  else if (a.objeto) objeto = <> {a.objeto}</>;

  const p = plan ? pasoDelPlan(plan) : null;
  const trabajando = TRABAJA.has(clase) || AVISO.has(clase);

  return (
    <div className={`${s.actividad} ${tono}`} aria-label={`Actividad de ${quien}: ${frase}`} role="group">
      <button
        className={s.actPrin}
        title={a.destino?.tipo === "agentes" ? "Ver los subagentes que trabajan" : a.destino ? "Ir al paso en la conversación" : frase}
        aria-label={frase}
        onClick={() => onIr(a.destino)}
      >
        <span className={s.an} aria-hidden="true" />
        <span className={s.actTx}>
          <span className={s.v}>
            {a.verbo}
            {clase === "reintento" && a.hora ? ` a las ${horaLarga(a.hora)}` : ""}
          </span>
          {objeto}
          {a.agente && (
            <>
              {" · "}
              {a.agente.tipo} está {a.agente.verbo.toLowerCase()}
              {a.agente.objeto && (
                <>
                  {" "}
                  <Objeto objeto={a.agente.objeto} abrir={abrir} codigo={a.agente.clasePaso === "ejecutar"} />
                </>
              )}
            </>
          )}
          {clase === "limite" && a.hora ? ` · vuelve ${horaEnPalabras(a.hora)}` : ""}
          {a.detalle ? ` · ${a.detalle}` : ""}
        </span>
        {desde && <span className={s.actDesde}>{desde}</span>}
        {tiempo.sinNovedades && <span className={s.actDesde}>{tiempo.sinNovedades}</span>}
      </button>
      {clase === "permiso" && (
        <button className={s.actIr} onClick={() => onIr(a.destino)}>
          Ir al permiso
        </button>
      )}
      {clase === "pregunta" && (
        <button className={s.actIr} onClick={() => onIr(a.destino)}>
          Responder
        </button>
      )}
      {clase === "terminal" && onResponderTerminal && (
        <button className={s.actIr} onClick={onResponderTerminal}>
          Responder
        </button>
      )}
      {a.pasos !== undefined && !plan && <span className={s.actDesde}>{a.pasos} pasos</span>}
      {p && onTareas && (
        <button
          className={s.actChip}
          aria-expanded={tareasAbiertas}
          title={`${tareasAbiertas ? "Ocultar" : "Mostrar"} las tareas: el plan de Claude y los pendientes (Ctrl+Shift+T)`}
          onClick={onTareas}
        >
          <ListTodo className={s.ico} aria-hidden="true" />
          {trabajando && p.item ? (
            <>
              <b>
                {p.indice + 1}/{p.total}
              </b>
              <span className={s.pl}>{p.item.forma_activa ?? p.item.texto}</span>
            </>
          ) : (
            <>
              <span className={s.pl}>Plan</span>
              <b>
                {p.hechos}/{p.total}
              </b>
              {pendientes !== undefined && <span className={s.np}>· {pendientes} pendientes</span>}
            </>
          )}
          <ChevronDown className={`${s.ico} ${s.chv}`} aria-hidden="true" />
        </button>
      )}
    </div>
  );
});
