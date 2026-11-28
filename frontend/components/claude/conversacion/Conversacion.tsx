"use client";
/**
 * El área central de la pestaña de Claude (`FUN-XL-06`): conversación (o un
 * subagente, § 4.11), Tareas, la cola, la línea de actividad y el compositor.
 * La cabecera del chat es del cascarón: de acá monta `SelectorModelo` y
 * `MenuCambios`.
 *
 * Teclado con el foco dentro (§ 8): Esc interrumpe (o vuelve de un subagente);
 * Alt+P / Alt+N permiten o niegan el primer permiso pendiente; Ctrl+Shift+T
 * abre o cierra Tareas; Ctrl+L va al compositor. Un permiso nuevo se anuncia
 * en una región `assertive` sin mover el foco.
 *
 * El cascarón lo monta con estas props; se pueden AGREGAR props opcionales.
 */
import { useCallback, useMemo, useRef } from "react";
import type { IdAgente, IdSesion } from "@/lib/ia/sesion/protocolo";
import type { Actividad } from "@/lib/ia/sesion/modelo";
import { estaOcupada } from "@/lib/ia/sesion/formato";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import { useTablero } from "@/stores/tableroStore";
import { Hilo, type AccionesHilo } from "./Hilo";
import { LineaActividad } from "./LineaActividad";
import { FranjaMods } from "@/components/claude/mods/FranjaMods";
import { Tareas } from "./Tareas";
import { Cola } from "./Cola";
import { Compositor } from "./Compositor";
import { VistaAgente } from "./VistaAgente";
import { FondoMicelio, useAbrirNota } from "./util";
import s from "./Conversacion.module.css";

export type PropsConversacion = {
  sesion: IdSesion;
  /** Si se está viendo un subagente en lugar de la sesión. */
  agente?: IdAgente | null;
  /** Volver de un subagente a la sesión. */
  onVolver?: () => void;
  /** Abrir la mitad de subagentes del panel izquierdo (clic en la línea de actividad). */
  onMostrarAgentes?: () => void;
  /** Abrir un subagente (desde una rama del rastro). */
  onAbrirAgente?: (agente: IdAgente) => void;

  // ── Opcionales agregadas por la conversación ──
  /** El panel que muestra la pestaña (para abrir notas en otro panel o al lado). Si falta, se busca. */
  paneId?: string;
  /** «Ver la terminal cruda» / «Responder en la terminal». */
  onTerminalCruda?: () => void;
  /** «Nueva sesión» del mensaje de sesión terminada. */
  onNuevaSesion?: () => void;
  /** «Retomar esta sesión» del mensaje de sesión terminada. */
  onRetomar?: () => void;
  /** «Abrir al lado» un subagente (pestaña `claude:<uuid>/agente:<id>`). Sin ella no aparece. */
  onAbrirAgenteAlLado?: (agente: IdAgente) => void;
  /** Angosto (< 680px de pestaña): Tareas apila sus columnas. */
  angosto?: boolean;
};

export default function Conversacion({
  sesion,
  agente,
  onVolver,
  onMostrarAgentes,
  onAbrirAgente,
  paneId,
  onTerminalCruda,
  onNuevaSesion,
  onRetomar,
  onAbrirAgenteAlLado,
  angosto,
}: PropsConversacion) {
  const vista = usePanelClaude((x) => x.sesiones[sesion]);
  const tareasAbiertas = usePanelClaude((x) => x.tareasAbiertas);
  const pendientes = useTablero((x) => x.pendientes.filter((p) => !p.hecho).length);
  const st = usePanelClaude.getState;
  const abrir = useAbrirNota(sesion, paneId);
  const raiz = useRef<HTMLDivElement>(null);
  const campo = useRef<HTMLTextAreaElement>(null);

  const responderPermiso = useCallback<NonNullable<AccionesHilo["onResponderPermiso"]>>(
    (permiso, decision, opciones) => void st().responderPermiso(sesion, permiso, decision, opciones),
    [sesion, st],
  );

  const ultimoMensaje = useMemo(() => {
    if (!vista) return undefined;
    for (let i = vista.elementos.length - 1; i >= 0; i--) {
      const e = vista.elementos[i];
      if (e.tipo === "usuario") return e;
    }
    return undefined;
  }, [vista]);

  const acciones: AccionesHilo = useMemo(
    () => ({
      abrir,
      onAbrirAgente,
      onResponderPermiso: responderPermiso,
      onTerminalCruda,
      onNuevaSesion,
      onRetomar,
      onReintentar: ultimoMensaje ? () => void st().enviarTexto(sesion, ultimoMensaje.texto, ultimoMensaje.adjuntos) : undefined,
      onEnviarAviso: (texto: string) => void st().enviarTexto(sesion, texto),
    }),
    [abrir, onAbrirAgente, responderPermiso, onTerminalCruda, onNuevaSesion, onRetomar, ultimoMensaje, sesion, st],
  );

  /** Un clic en la línea de actividad lleva al paso, a la compuerta o a los subagentes. */
  const irA = useCallback(
    (destino: Actividad["destino"] | unknown) => {
      const d = destino as Actividad["destino"];
      if (!d) return;
      if (d.tipo === "agentes") {
        onMostrarAgentes?.();
        return;
      }
      const el = raiz.current?.querySelector<HTMLElement>(`[data-paso="${CSS.escape(d.id)}"]`);
      if (!el) return;
      el.scrollIntoView({ block: "center" });
      const foco = el.matches("[data-nav]") ? el : el.querySelector<HTMLElement>("[data-nav]");
      foco?.focus({ preventScroll: true });
    },
    [onMostrarAgentes],
  );

  // Un permiso nuevo se anuncia sin mover el foco (§ 8): el texto de la región
  // `assertive` cambia cuando cambia el primer permiso pendiente.
  const pendiente = vista?.permisosPendientes[0];
  const pedido = pendiente ? vista?.elementos.find((e) => e.tipo === "permiso" && e.id === pendiente) : undefined;
  const anuncio = pedido && pedido.tipo === "permiso" ? `Claude pide permiso: ${pedido.pedido.resumen}. Alt+P permite, Alt+N niega.` : "";

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!vista) return;
    const k = e.key.toLowerCase();
    if (e.key === "Escape" && !e.defaultPrevented) {
      if (agente) {
        e.preventDefault();
        onVolver?.();
      } else if (vista.turnoActual && vista.capacidades.includes("interrumpir")) {
        e.preventDefault();
        void st().interrumpir(sesion);
      }
      return;
    }
    if (e.altKey && !e.ctrlKey && (k === "p" || k === "n") && pendiente && vista.capacidades.includes("permisos")) {
      e.preventDefault();
      responderPermiso(pendiente, k === "p" ? "permitir" : "negar");
      return;
    }
    if (e.ctrlKey && e.shiftKey && k === "t" && !agente) {
      e.preventDefault();
      st().alternarTareas();
      return;
    }
    if (e.ctrlKey && !e.shiftKey && k === "l" && !agente) {
      e.preventDefault();
      campo.current?.focus();
    }
  };

  if (!vista) {
    return (
      <div className={`${s.tokens} ${s.raiz}`} data-sesion={sesion}>
        <div className={s.hiloWrap}>
          <FondoMicelio />
          <div className={s.hilo}>
            <p className={s.vacioHilo}>Brotando una sesión en el vault…</p>
          </div>
        </div>
      </div>
    );
  }

  const terminada = vista.estado === "terminada";
  const conTareas = !agente && !terminada && tareasAbiertas;

  return (
    <div ref={raiz} className={`${s.tokens} ${s.raiz}`} data-sesion={sesion} onKeyDown={onKeyDown}>
      <div className={s.sr} aria-live="assertive" role="alert">
        {anuncio}
      </div>
      {agente ? (
        <VistaAgente
          vista={vista}
          agente={agente}
          acciones={acciones}
          onVolver={onVolver}
          onIrAlPaso={irA}
          onAbrirAlLado={onAbrirAgenteAlLado}
        />
      ) : (
        <>
          <div className={s.hiloWrap}>
            <FondoMicelio />
            <Hilo vista={vista} acciones={acciones} etiqueta="Conversación" />
          </div>
          {conTareas && <Tareas sesion={sesion} plan={vista.plan} vivo={estaOcupada(vista.estado)} angosto={angosto} />}
          {!terminada && (
            <Cola sesion={sesion} cola={vista.cola} puedeAvisar={vista.capacidades.includes("avisar")} conPermiso={vista.permisosPendientes.length > 0} />
          )}
          {terminada && vista.cola.length > 0 && (
            <Cola sesion={sesion} cola={vista.cola} puedeAvisar={false} conPermiso={false} />
          )}
          {!terminada && <FranjaMods sesion={sesion} />}
          {!terminada && (
            <LineaActividad
              actividad={vista.actividad}
              abrir={abrir}
              plan={vista.plan}
              pendientes={pendientes}
              tareasAbiertas={tareasAbiertas}
              onTareas={() => st().alternarTareas()}
              onIr={irA}
              onResponderTerminal={onTerminalCruda}
            />
          )}
          {!terminada && <Compositor vista={vista} campoRef={campo} />}
        </>
      )}
    </div>
  );
}

export { default as SelectorModelo } from "./SelectorModelo";
export { default as MenuCambios } from "./MenuCambios";
