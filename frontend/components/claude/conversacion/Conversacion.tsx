"use client";
/**
 * El área central de la pestaña de Claude (`FUN-XL-06`): conversación (o un
 * subagente, § 4.11) —con los subagentes que trabajan y la cola al final—,
 * Tareas, la línea de actividad y el compositor.
 * La cabecera del chat es del cascarón: de acá monta `SelectorModelo` y
 * `MenuCambios`.
 *
 * Teclado con el foco dentro (§ 8): Esc interrumpe (o vuelve de un subagente);
 * Alt+P / Alt+N permiten o niegan el permiso de la compuerta enfocada o a la
 * vista (si no se ve ninguna, llevan a la primera sin responder); Ctrl+Shift+T
 * abre o cierra Tareas; Ctrl+L va al compositor. Un permiso nuevo se anuncia
 * en una región `assertive` sin mover el foco.
 *
 * El cascarón lo monta con estas props; se pueden AGREGAR props opcionales.
 */
import { memo, useCallback, useMemo, useRef, useState } from "react";
import type { IdAgente, IdSesion } from "@/lib/ia/sesion/protocolo";
import type { Actividad, Elemento, VistaSesion } from "@/lib/ia/sesion/modelo";
import { estaOcupada } from "@/lib/ia/sesion/formato";
import { usePanelClaude, useVista, useVistaPor } from "@/stores/panelClaudeStore";
import { useTablero } from "@/stores/tableroStore";
import { Hilo, type AccionesHilo } from "./Hilo";
import { LineaActividad } from "./LineaActividad";
import { FranjaMods } from "@/components/claude/mods/FranjaMods";
import { Tareas } from "./Tareas";
import { Cola } from "./Cola";
import { Compositor } from "./Compositor";
import { VistaAgente } from "./VistaAgente";
import { Subagentes } from "./Subagentes";
import { crearAccionesEstables } from "./accionesEstables";
import { cargarHastaEnHilo } from "./ventanaHilo";
import { FondoMicelio, useAbrirNota } from "./util";
import s from "./Conversacion.module.css";

export type PropsConversacion = {
  sesion: IdSesion;
  /** Si se está viendo un subagente en lugar de la sesión. */
  agente?: IdAgente | null;
  /** Volver de un subagente a la sesión. */
  onVolver?: () => void;
  /**
   * Abrir un subagente (desde el bloque «Subagentes» del final, una rama o un
   * «Terminó …» del rastro). Puede llegar en línea: a los turnos les llega
   * envuelta en una función estable (`accionesEstables.ts`).
   */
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

/**
 * Lo que la conversación (los turnos, los rastros, las compuertas) lee de la
 * vista. `HiloDeSesion` se vuelve a dibujar solo cuando cambia alguno: una
 * lectura de consumo no lo toca, y la cola ni siquiera está en la vista (`DEF-221`). Un campo
 * nuevo que lea un turno tiene que estar acá (ver también `turnoIgual`).
 */
const CAMPOS_HILO: readonly (keyof VistaSesion)[] = [
  "id",
  "elementos",
  "pasos",
  "agentes",
  "permisosPendientes",
  "preguntasPendientes",
  "capacidades",
  "estado",
  "reintento",
];

/** El último mensaje de la persona (para «Reintentar el último mensaje»): recorre desde el final. */
function ultimoDelUsuario(v: VistaSesion): Extract<Elemento, { tipo: "usuario" }> | undefined {
  for (let i = v.elementos.length - 1; i >= 0; i--) {
    const e = v.elementos[i];
    if (e.tipo === "usuario") return e;
  }
  return undefined;
}

/** Lo que dice la región `assertive` cuando hay un permiso o una pregunta pendiente. */
function anuncioDePermiso(v: VistaSesion): string {
  const pendiente = v.permisosPendientes[0];
  if (!pendiente) {
    const pregunta = v.preguntasPendientes?.[0];
    const el = pregunta ? v.elementos.find((e) => e.tipo === "pregunta" && e.id === pregunta) : undefined;
    if (!el || el.tipo !== "pregunta") return "";
    return el.clase === "plan" ? "Claude pide aprobar su plan." : `Claude te pregunta: ${el.preguntas.map((p) => p.pregunta).join(" ")}`;
  }
  const pedido = v.elementos.find((e) => e.tipo === "permiso" && e.id === pendiente);
  return pedido && pedido.tipo === "permiso" ? `Claude pide permiso: ${pedido.pedido.resumen}. Alt+P permite, Alt+N niega.` : "";
}

export default function Conversacion({
  sesion,
  agente,
  onVolver,
  onAbrirAgente,
  paneId,
  onTerminalCruda,
  onNuevaSesion,
  onRetomar,
  onAbrirAgenteAlLado,
  angosto,
}: PropsConversacion) {
  // Cada parte de la vista por separado: la conversación se dibuja en
  // `HiloDeSesion`, y esto solo cuando cambia lo que se lee acá (`DEF-221`).
  const hay = useVista(sesion, () => true) ?? false;
  const estado = useVista(sesion, (v) => v.estado);
  const capacidades = useVista(sesion, (v) => v.capacidades);
  const plan = useVista(sesion, (v) => v.plan);
  const actividad = useVista(sesion, (v) => v.actividad);
  const conPermiso = useVista(sesion, (v) => v.permisosPendientes.length > 0) ?? false;
  const anuncio = useVista(sesion, anuncioDePermiso) ?? "";
  const ultimoMensaje = useVista(sesion, ultimoDelUsuario);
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

  const responderPregunta = useCallback<NonNullable<AccionesHilo["onResponderPregunta"]>>(
    (pregunta, respuesta) => st().responderPregunta(sesion, pregunta, respuesta),
    [sesion, st],
  );

  // Estables: el objeto conserva su identidad entre lotes aunque una prop
  // llegue en línea, así no rompe el `memo` de cada turno (`DEF-221`).
  const [estables] = useState(crearAccionesEstables);
  const acciones = estables.fijar({
    abrir,
    onAbrirAgente,
    onResponderPermiso: responderPermiso,
    onResponderPregunta: responderPregunta,
    onTerminalCruda,
    onNuevaSesion,
    onRetomar,
    onReintentar: ultimoMensaje ? () => void st().enviarTexto(sesion, ultimoMensaje.texto, ultimoMensaje.adjuntos) : undefined,
    // Un aviso se manda como mensaje, nunca como comando: si empieza con `!` o
    // `/` entraría en el modo `!` o correría un comando.
    onEnviarAviso: (texto: string) =>
      void st().enviarTexto(sesion, /^\s*[!/]/.test(texto) ? `Te dejé este aviso y no llegaste a verlo: ${texto.trim()}` : texto),
  });
  const abrirAgente = acciones.onAbrirAgente;

  /** Un clic en la línea de actividad lleva al paso, a la compuerta o al bloque «Subagentes» del final. */
  const irA = useCallback((destino: Actividad["destino"] | unknown) => {
    const d = destino as Actividad["destino"];
    if (!d) return;
    // Si es de un turno que todavía no se cargó (se montan los últimos), se carga.
    if (d.tipo !== "agentes") cargarHastaEnHilo(raiz.current, { paso: d.id });
    const el =
      d.tipo === "agentes"
        ? raiz.current?.querySelector<HTMLElement>("[data-subagentes]")
        : raiz.current?.querySelector<HTMLElement>(`[data-paso="${CSS.escape(d.id)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: d.tipo === "agentes" ? "end" : "center" });
    const foco = el.matches("[data-nav]") ? el : el.querySelector<HTMLElement>("[data-nav]");
    foco?.focus({ preventScroll: true });
  }, []);

  const terminada = estado === "terminada";
  const puedeAvisar = !terminada && !!capacidades?.includes("avisar");
  const conPermisoVivo = !terminada && conPermiso;
  // Lo del final del hilo, estable mientras no cambie: no vuelve a dibujar la conversación.
  const final = useMemo(
    () => (
      <>
        <Subagentes sesion={sesion} onAbrirAgente={abrirAgente} />
        {/* La cola, debajo de los subagentes: lo último del chat (`DEF-224`). */}
        <Cola sesion={sesion} puedeAvisar={puedeAvisar} conPermiso={conPermisoVivo} />
      </>
    ),
    [sesion, abrirAgente, puedeAvisar, conPermisoVivo],
  );
  const onTareas = useCallback(() => st().alternarTareas(), [st]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Lo que hace falta de la vista se lee al apretar: no hace falta suscribirse.
    const vista = st().sesiones[sesion];
    if (!vista) return;
    const pendiente = vista.permisosPendientes[0];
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
      // Solo el permiso que se ve: el de la compuerta enfocada o, si no, el de
      // la que está a la vista. Si no se ve ninguna, se lleva a la primera y se
      // enfoca, sin responder: se responde lo que se leyó.
      const objetivo = compuertaAtendible(raiz.current, vista.permisosPendientes);
      if (objetivo) responderPermiso(objetivo, k === "p" ? "permitir" : "negar");
      else {
        cargarHastaEnHilo(raiz.current, { compuerta: pendiente });
        const el = raiz.current?.querySelector<HTMLElement>(`[data-compuerta="${CSS.escape(pendiente)}"]`);
        el?.scrollIntoView({ block: "center" });
        el?.focus({ preventScroll: true });
      }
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

  if (!hay || !estado || !actividad || !plan) {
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

  const conTareas = !agente && !terminada && tareasAbiertas;

  return (
    <div ref={raiz} className={`${s.tokens} ${s.raiz}`} data-sesion={sesion} onKeyDown={onKeyDown}>
      <div className={s.sr} aria-live="assertive" role="alert">
        {anuncio}
      </div>
      {agente ? (
        <VistaAgenteDeSesion
          sesion={sesion}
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
            <HiloDeSesion sesion={sesion} acciones={acciones} final={final} />
          </div>
          {conTareas && <Tareas sesion={sesion} plan={plan} vivo={estaOcupada(estado)} angosto={angosto} />}
          {!terminada && <FranjaMods sesion={sesion} />}
          {!terminada && (
            <LineaActividad
              actividad={actividad}
              abrir={acciones.abrir}
              plan={plan}
              pendientes={pendientes}
              tareasAbiertas={tareasAbiertas}
              onTareas={onTareas}
              onIr={irA}
              onResponderTerminal={acciones.onTerminalCruda}
            />
          )}
          {!terminada && <Compositor sesion={sesion} campoRef={campo} />}
        </>
      )}
    </div>
  );
}


/** La conversación de la sesión: se suscribe a lo que dibuja (`CAMPOS_HILO`) y a nada más. */
const HiloDeSesion = memo(function HiloDeSesion({
  sesion,
  acciones,
  final,
}: {
  sesion: IdSesion;
  acciones: AccionesHilo;
  final: React.ReactNode;
}) {
  const vista = useVistaPor(sesion, CAMPOS_HILO);
  if (!vista) return null;
  return <Hilo vista={vista} acciones={acciones} etiqueta="Conversación" final={final} />;
});

/** Un subagente en el centro: solo mientras se lo ve, con la vista entera. */
function VistaAgenteDeSesion({
  sesion,
  ...props
}: { sesion: IdSesion } & Omit<React.ComponentProps<typeof VistaAgente>, "vista">) {
  const vista = usePanelClaude((x) => x.sesiones[sesion]);
  if (!vista) return null;
  return <VistaAgente vista={vista} {...props} />;
}

/**
 * El permiso que Alt+P / Alt+N pueden responder: el de la compuerta que tiene el
 * foco (o lo contiene) o, si no, el de la primera pendiente que se ve casi
 * entera en el hilo. `null` si no se ve ninguna.
 */
function compuertaAtendible(raiz: HTMLElement | null, pendientes: readonly string[]): string | null {
  if (!raiz) return null;
  const activo = document.activeElement;
  const enfocada = activo instanceof HTMLElement ? activo.closest<HTMLElement>("[data-compuerta]") : null;
  if (enfocada && raiz.contains(enfocada) && pendientes.includes(enfocada.dataset.compuerta ?? "")) return enfocada.dataset.compuerta!;
  for (const el of raiz.querySelectorAll<HTMLElement>("[data-compuerta]")) {
    const id = el.dataset.compuerta ?? "";
    if (!pendientes.includes(id)) continue;
    const r = el.getBoundingClientRect();
    const c = contenedorVisible(el);
    const alto = Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top);
    if (r.height > 0 && alto >= Math.min(r.height, c.bottom - c.top) * 0.9) return id;
  }
  return null;
}

/** Lo visible del primer antepasado que se desplaza (o la ventana). */
function contenedorVisible(el: HTMLElement): { top: number; bottom: number } {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) {
      const r = p.getBoundingClientRect();
      return { top: Math.max(r.top, 0), bottom: Math.min(r.bottom, window.innerHeight) };
    }
  }
  return { top: 0, bottom: window.innerHeight };
}

export { default as SelectorModelo } from "./SelectorModelo";
export { default as SelectorModo } from "./SelectorModo";
export { default as MenuCambios } from "./MenuCambios";
