"use client";
/**
 * La conversación (`FUN-XL-06`, spec § 4.1–4.5): los elementos de la vista en
 * orden. Lo que se dice va en globos; lo que se hace, en el rastro sobre la
 * hifa del turno; un permiso es una compuerta. `role="log"`: se anuncia lo
 * nuevo (con `aria-busy` mientras un globo crece, así el streaming se anuncia
 * entero al terminar), los pasos no se anuncian uno por uno, y ↑ ↓ Inicio Fin
 * recorren los elementos.
 */
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CircleStop, FileText, GitFork, Check, ShieldAlert, SquareTerminal, TriangleAlert, X, Sprout, CircleCheck } from "lucide-react";
import type { Elemento, VistaSesion } from "@/lib/ia/sesion/modelo";
import { diaEnPalabras, horaCorta, horaEnPalabras, horaLarga, tituloDeRuta } from "@/lib/ia/sesion/formato";
import { PasoPermiso, HojaDiferencias, Rastro, type ContextoRastro } from "./Rastro";
import { Markdown, Objeto, type AbrirNota } from "./util";
import { alternarMensaje, FijarMensaje } from "./Fijar";
import s from "./Conversacion.module.css";

export type AccionesHilo = {
  abrir: AbrirNota;
  onAbrirAgente?: (agente: string) => void;
  onResponderPermiso?: (permiso: string, decision: "permitir" | "negar", opciones?: { siempre?: boolean; motivo?: string }) => void;
  onTerminalCruda?: () => void;
  onReintentar?: () => void;
  onNuevaSesion?: () => void;
  onRetomar?: () => void;
  onEnviarAviso?: (texto: string) => void;
};

type Bloque =
  | { tipo: "turno"; id: string; turno: string; elementos: Elemento[]; ts: number }
  | { tipo: "suelto"; el: Elemento };

/**
 * La hora de un elemento. Un rastro no tiene la suya: es la de su primer paso
 * (sin esto, un turno que empieza con pasos decía «Claude · 21:00», la hora 0).
 */
function horaDe(el: Elemento, pasos: VistaSesion["pasos"]): number {
  if ("ts" in el) return el.ts;
  if (el.tipo === "pasos") return pasos[el.pasos[0]]?.inicio ?? Date.now();
  return Date.now();
}

/** Junta los elementos seguidos de un mismo turno de la IA en una hifa. */
function enBloques(elementos: Elemento[], pasos: VistaSesion["pasos"]): Bloque[] {
  const bloques: Bloque[] = [];
  for (const el of elementos) {
    const deTurno = el.tipo === "ia" || el.tipo === "pasos" || el.tipo === "permiso";
    if (!deTurno) {
      bloques.push({ tipo: "suelto", el });
      continue;
    }
    const ultimo = bloques[bloques.length - 1];
    if (ultimo?.tipo === "turno" && ultimo.turno === el.turno) ultimo.elementos.push(el);
    else bloques.push({ tipo: "turno", id: `h:${el.id}`, turno: el.turno, elementos: [el], ts: horaDe(el, pasos) });
  }
  return bloques;
}

export function Hilo({
  vista,
  acciones,
  sub,
  etiqueta,
  encargo,
}: {
  vista: VistaSesion;
  acciones: AccionesHilo;
  /** Viendo un subagente: hifa punteada, encargo en vez de globo del usuario, sin compuertas. */
  sub?: { tipoAgente: string; tarea: string; inicio: number };
  etiqueta: string;
  encargo?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const alFondo = useRef(true);
  const bloques = useMemo(() => enBloques(vista.elementos, vista.pasos), [vista.elementos, vista.pasos]);
  const escribiendo = vista.elementos.some((e) => e.tipo === "ia" && !e.completo);

  // Lo que ya estaba al montar no se anima; lo que llega después, sí (una vez: la
  // clase queda, pero la animación de entrada no se repite).
  const [montado] = useState(() => Date.now());

  const primerasEdiciones = useMemo(() => {
    const vistos = new Set<string>();
    const ids = new Set<string>();
    for (const el of vista.elementos) {
      if (el.tipo !== "pasos" || vistos.has(el.turno)) continue;
      for (const id of el.pasos) {
        const p = vista.pasos[id];
        if (p && (p.clase === "editar" || p.clase === "escribir") && p.diferencia) {
          ids.add(id);
          vistos.add(el.turno);
          break;
        }
      }
    }
    return ids;
  }, [vista.elementos, vista.pasos]);

  const ctx: ContextoRastro = {
    vista,
    abrir: acciones.abrir,
    onAbrirAgente: acciones.onAbrirAgente,
    primerasEdiciones,
    onEnviarAviso: acciones.onEnviarAviso,
  };

  // Seguir el final mientras el usuario esté abajo; si subió a leer, no moverlo.
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && alFondo.current) el.scrollTop = el.scrollHeight;
  });

  const onScroll = () => {
    const el = ref.current;
    if (el) alFondo.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) || e.altKey || e.ctrlKey) return;
    const objetivo = e.target as HTMLElement;
    if (objetivo.closest("input, textarea, pre, .mic-preview")) return;
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("[data-nav]") ?? [])];
    if (!items.length) return;
    const i = items.findIndex((x) => x === objetivo || x.contains(objetivo));
    let j = i;
    if (e.key === "ArrowDown") j = i < 0 ? 0 : Math.min(items.length - 1, i + 1);
    if (e.key === "ArrowUp") j = i < 0 ? items.length - 1 : Math.max(0, i - 1);
    if (e.key === "Home") j = 0;
    if (e.key === "End") j = items.length - 1;
    e.preventDefault();
    items[j].focus();
    items[j].scrollIntoView({ block: "nearest" });
  };

  return (
    <div
      ref={ref}
      className={s.hilo}
      role="log"
      aria-live="polite"
      aria-busy={escribiendo}
      aria-label={etiqueta}
      tabIndex={0}
      onScroll={onScroll}
      onKeyDown={onKeyDown}
    >
      {sub && (
        <>
          <div className={s.marca} data-nav="" tabIndex={-1}>
            <GitFork className={s.ico} aria-hidden="true" />
            Subagente · encargado a las {horaLarga(sub.inicio)}
          </div>
          {encargo !== undefined && <Encargo texto={encargo} />}
        </>
      )}
      {bloques.map((b) => {
        const k = claveDe(b);
        const ts = b.tipo === "turno" ? b.ts : "ts" in b.el ? b.el.ts : 0;
        const entra = ts > montado ? s.entra : "";
        if (b.tipo === "turno") {
          return (
            <Turno key={k} bloque={b} vista={vista} ctx={ctx} acciones={acciones} clase={entra} sub={sub} />
          );
        }
        return <Suelto key={k} el={b.el} acciones={acciones} clase={entra} sub={!!sub} vista={vista} />;
      })}
      {bloques.length === 0 && !sub && <p className={s.vacioHilo}>Escribe abajo para empezar. Cada nota que Claude toque será un enlace, y nada se ejecuta sin tu permiso.</p>}
    </div>
  );
}

const claveDe = (b: Bloque) => (b.tipo === "turno" ? b.id : b.el.id);

/** El encargo que Claude le dio a un subagente: a la derecha, punteado, sin ser del usuario (§ 4.11). */
function Encargo({ texto }: { texto: string }) {
  return (
    <div className={s.encargo} data-nav="" tabIndex={-1} aria-label="Encargo de Claude, desde la sesión">
      <span className={s.de}>Encargo de Claude, desde la sesión</span>
      <p>{texto}</p>
    </div>
  );
}

/** Un turno de la IA: una hifa con sus globos, sus rastros y su compuerta. */
const Turno = memo(function Turno({
  bloque,
  vista,
  ctx,
  acciones,
  clase,
  sub,
}: {
  bloque: Extract<Bloque, { tipo: "turno" }>;
  vista: VistaSesion;
  ctx: ContextoRastro;
  acciones: AccionesHilo;
  clase: string;
  sub?: { tipoAgente: string };
}) {
  const quien = sub ? sub.tipoAgente : "Claude";
  const pendientes = vista.permisosPendientes;
  return (
    <div className={`${s.turno} ${sub ? s.turnoSub : ""} ${clase}`}>
      <div className={s.quien}>
        {quien} <span>· {horaCorta(bloque.ts)}</span>
      </div>
      {bloque.elementos.map((el) => {
        if (el.tipo === "ia") {
          return (
            <div
              key={el.id}
              className={s.globo}
              data-nav=""
              tabIndex={-1}
              aria-label={`${quien}, ${horaCorta(el.ts)}`}
              onKeyDown={(e) => {
                // `F` fija o desfija el globo en el tablero (spec § 5.5).
                if (sub || !el.completo || e.target !== e.currentTarget) return;
                if ((e.key === "f" || e.key === "F") && !e.ctrlKey && !e.altKey && !e.metaKey) {
                  e.preventDefault();
                  alternarMensaje(vista.id, el.id, el.texto);
                }
              }}
            >
              <Markdown texto={el.texto} abrir={acciones.abrir} escribiendo={!el.completo} />
              {!sub && el.completo && <FijarMensaje sesion={vista.id} mensaje={el.id} texto={el.texto} />}
            </div>
          );
        }
        if (el.tipo === "pasos") {
          if (!vista.capacidades.includes("herramientas") && vista.capacidades.length > 0) return null;
          return (
            <div key={el.id} aria-live="off">
              <Rastro pasos={el.pasos} ctx={ctx} />
            </div>
          );
        }
        if (el.tipo === "permiso") {
          if (el.estado !== "pendiente") return <PasoPermiso key={el.id} el={el} abrir={acciones.abrir} />;
          if (sub) return null;
          const i = pendientes.indexOf(el.id);
          return (
            <Compuerta
              key={el.id}
              el={el}
              orden={i + 1}
              total={pendientes.length}
              vista={vista}
              acciones={acciones}
            />
          );
        }
        return null;
      })}
    </div>
  );
});

/** Lo que va fuera de una hifa: marcas, globos del usuario, mensajes del sistema. */
const Suelto = memo(function Suelto({
  el,
  acciones,
  clase,
  sub,
  vista,
}: {
  el: Elemento;
  acciones: AccionesHilo;
  clase: string;
  sub: boolean;
  vista: VistaSesion;
}) {
  if (el.tipo === "marca") return <Marca el={el} clase={clase} />;
  if (el.tipo === "usuario") {
    if (sub) return <Encargo texto={el.texto} />;
    return (
      <div className={`${s.tu} ${clase}`} data-nav="" tabIndex={-1} aria-label={`Tú, ${horaCorta(el.ts)}`}>
        <p>{el.texto}</p>
        {el.adjuntos.length > 0 && (
          <div className={s.chips}>
            {el.adjuntos.map((r) => (
              <span key={r} className={`${s.chip} ${s.chipFijo}`} title={r} onClick={() => acciones.abrir({ ruta: r }, "aqui")}>
                <FileText className={s.ico} aria-hidden="true" />
                <span>{tituloDeRuta(r)}</span>
              </span>
            ))}
          </div>
        )}
        <span className={s.hora}>{horaCorta(el.ts)}</span>
      </div>
    );
  }
  if (el.tipo === "sistema") return <Sistema el={el} acciones={acciones} clase={clase} vista={vista} />;
  return null;
});

function Marca({ el, clase }: { el: Extract<Elemento, { tipo: "marca" }>; clase: string }) {
  let texto = el.texto;
  let Icono: typeof Check | null = null;
  switch (el.clase) {
    case "dia":
      texto = `${diaEnPalabras(el.texto)} · ${horaCorta(el.ts)}`;
      break;
    case "interrumpido":
      texto = `${el.texto} · ${horaCorta(el.ts)}`;
      Icono = CircleStop;
      break;
    case "interrumpido_enviar":
      texto = `${el.texto} · ${horaLarga(el.ts)}`;
      Icono = CircleStop;
      break;
    case "devolvio":
      texto = el.texto.replace("a la sesión", `a la sesión · ${horaLarga(el.ts)}`);
      Icono = CircleCheck;
      break;
    case "modelo":
      Icono = Sprout;
      break;
    default:
      break;
  }
  return (
    <div className={`${s.marca} ${clase}`} data-nav="" tabIndex={-1}>
      {Icono && <Icono className={s.ico} aria-hidden="true" />}
      {texto}
    </div>
  );
}

function Sistema({
  el,
  acciones,
  clase,
  vista,
}: {
  el: Extract<Elemento, { tipo: "sistema" }>;
  acciones: AccionesHilo;
  clase: string;
  vista: VistaSesion;
}) {
  const tono = el.nivel === "error" ? s.sistemaError : el.nivel === "aviso" ? s.sistemaAviso : "";
  const comun = { className: `${s.sistema} ${tono} ${clase}`, "data-nav": "", tabIndex: -1 } as const;
  if (el.clase === "error") {
    return (
      <div {...comun}>
        <h3>
          <TriangleAlert className={s.ico} aria-hidden="true" /> No se pudo completar el turno
        </h3>
        <p>La API respondió con un error. Tu mensaje no se perdió.</p>
        <details>
          <summary>Detalle técnico</summary>
          <code>{el.detalle ? `${el.detalle} · ${el.texto}` : el.texto}</code>
        </details>
        <div className={s.acc}>
          {acciones.onReintentar && vista.estado === "error" && (
            <button className={`${s.btn} ${s.prim}`} onClick={acciones.onReintentar}>
              Reintentar el último mensaje
            </button>
          )}
          {acciones.onTerminalCruda && (
            <button className={s.btn} onClick={acciones.onTerminalCruda}>
              Ver la terminal cruda
            </button>
          )}
        </div>
      </div>
    );
  }
  if (el.clase === "limite") {
    const vuelve = el.vuelve ? Date.parse(el.vuelve) : NaN;
    const hasta = Number.isNaN(vuelve) ? "que se reinicie" : horaEnPalabras(vuelve).replace(/^a las/, "las");
    return (
      <div {...comun}>
        <h3>
          <TriangleAlert className={s.ico} aria-hidden="true" /> {el.texto.replace(/\.$/, "")}
        </h3>
        <p>
          Claude no puede responder hasta <strong>{hasta}</strong>. La sesión queda abierta y tu borrador se conserva.
        </p>
      </div>
    );
  }
  if (el.clase === "terminal") {
    return (
      <div {...comun}>
        <h3>
          <SquareTerminal className={s.ico} aria-hidden="true" /> Claude te pregunta algo en la terminal
        </h3>
        <p>{el.texto}</p>
        {!el.resuelto && acciones.onTerminalCruda && (
          <div className={s.acc}>
            <button className={`${s.btn} ${s.prim}`} onClick={acciones.onTerminalCruda}>
              Responder en la terminal
            </button>
          </div>
        )}
      </div>
    );
  }
  if (el.clase === "terminada") {
    return (
      <div {...comun}>
        <h3>La sesión terminó</h3>
        <p>{el.texto ? `${el.texto} ` : ""}La conversación y el tablero quedan para consultar.</p>
        <div className={s.acc}>
          {acciones.onNuevaSesion && (
            <button className={`${s.btn} ${s.prim}`} onClick={acciones.onNuevaSesion}>
              Nueva sesión
            </button>
          )}
          {acciones.onRetomar && (
            <button className={s.btn} onClick={acciones.onRetomar}>
              Retomar esta sesión
            </button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div {...comun}>
      <p>{el.texto}</p>
    </div>
  );
}

/** El título de la compuerta según lo que se pide (§ 4.5 y § 9). */
function tituloPermiso(clase: string, herramienta: string): string {
  switch (clase) {
    case "ejecutar":
      return "Claude pide permiso para ejecutar un comando";
    case "editar":
      return "Claude pide permiso para editar una nota";
    case "escribir":
      return "Claude pide permiso para crear un archivo";
    case "web":
      return "Claude pide permiso para consultar la web";
    case "leer":
      return "Claude pide permiso para leer un archivo";
    default:
      return `Claude pide permiso para usar ${herramienta}`;
  }
}

/**
 * La compuerta (§ 4.5): corta la hifa donde Claude se detuvo. Permitir y Negar
 * del mismo peso; «Permitir siempre en esta sesión» y «Negar y explicar…».
 * Alt+P / Alt+N los atiende la conversación (con el foco en la pestaña).
 */
function Compuerta({
  el,
  orden,
  total,
  vista,
  acciones,
}: {
  el: Extract<Elemento, { tipo: "permiso" }>;
  orden: number;
  total: number;
  vista: VistaSesion;
  acciones: AccionesHilo;
}) {
  const [explicando, setExplicando] = useState(false);
  const [motivo, setMotivo] = useState("");
  const puede = vista.capacidades.includes("permisos") && !!acciones.onResponderPermiso;
  const agente = el.agente ? vista.agentes[el.agente] : undefined;
  const responder = (d: "permitir" | "negar", op?: { siempre?: boolean; motivo?: string }) =>
    acciones.onResponderPermiso?.(el.id, d, op);
  return (
    <section className={s.compuerta} data-compuerta={el.id} data-paso={el.id} data-nav="" tabIndex={-1} aria-labelledby={`cp-${el.id}`}>
      <h3 id={`cp-${el.id}`}>
        <ShieldAlert className={s.ico} aria-hidden="true" />
        {tituloPermiso(el.pedido.clase, el.pedido.herramienta)}
        {(total > 1 || agente) && (
          <small>
            {agente ? `desde ${agente.tipoAgente}` : ""}
            {agente && total > 1 ? " · " : ""}
            {total > 1 ? `${orden} de ${total}` : ""}
          </small>
        )}
      </h3>
      {el.pedido.clase === "ejecutar" && <p className={s.que}>En la carpeta del vault:</p>}
      {el.pedido.diferencia ? (
        <HojaDiferencias dif={el.pedido.diferencia} />
      ) : (
        <pre className={el.pedido.clase === "ejecutar" ? s.consola : undefined}>
          {el.pedido.clase === "ejecutar" ? el.pedido.resumen : <Objeto objeto={el.pedido.resumen} abrir={acciones.abrir} />}
        </pre>
      )}
      {puede ? (
        <>
          <div className={s.acc}>
            <button className={s.btn} onClick={() => responder("permitir")}>
              <Check className={s.ico} aria-hidden="true" />
              Permitir
            </button>
            <button className={s.btn} onClick={() => responder("negar")}>
              <X className={s.ico} aria-hidden="true" />
              Negar
            </button>
            <button className={s.btn} onClick={() => responder("permitir", { siempre: true })}>
              Permitir siempre en esta sesión
            </button>
            <button className={s.btn} aria-expanded={explicando} onClick={() => setExplicando(!explicando)}>
              Negar y explicar…
            </button>
            <span className={s.atajo} aria-hidden="true">
              <kbd>Alt+P</kbd>
              <kbd>Alt+N</kbd>
            </span>
          </div>
          {explicando && (
            <form
              className={s.motivo}
              onSubmit={(e) => {
                e.preventDefault();
                responder("negar", { motivo: motivo.trim() || undefined });
              }}
            >
              <input
                autoFocus
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                placeholder="Por qué no, o qué hacer en su lugar…"
                aria-label="Motivo para negar"
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setExplicando(false);
                  }
                }}
              />
              <button type="submit" className={`${s.btn} ${s.chico}`}>
                Negar
              </button>
            </form>
          )}
        </>
      ) : (
        <p className={s.que}>Responde este permiso en la terminal.</p>
      )}
    </section>
  );
}
