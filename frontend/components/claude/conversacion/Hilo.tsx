"use client";
/**
 * La conversación (`FUN-XL-06`, spec § 4.1–4.5): los elementos de la vista en
 * orden. Lo que se dice va en globos; lo que se hace, en el rastro sobre la
 * hifa del turno; un permiso es una compuerta. `role="log"`: se anuncia lo
 * nuevo (con `aria-busy` mientras un globo crece, así el streaming se anuncia
 * entero al terminar), los pasos no se anuncian uno por uno, y ↑ ↓ Inicio Fin
 * recorren los elementos.
 *
 * Se montan solo los últimos turnos; los anteriores, al subir (`ventanaHilo.ts`,
 * `DEF-221`). Lo cargado al subir no se anuncia: no es nuevo.
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ChevronsUp, CircleStop, FileText, GitFork, Check, ShieldAlert, ShieldCheck, SquareTerminal, TriangleAlert, X, Sprout, CircleCheck } from "lucide-react";
import type { Elemento, VistaSesion } from "@/lib/ia/sesion/modelo";
import type { PedidoPermiso, RespuestaATarjeta } from "@/lib/ia/sesion/protocolo";
import { diaEnPalabras, horaCorta, horaEnPalabras, horaLarga, tituloDeRuta } from "@/lib/ia/sesion/formato";
import { PasoPermiso, HojaDiferencias, Rastro, type ContextoRastro } from "./Rastro";
import { Markdown, Objeto, type AbrirNota } from "./util";
import { PreviasDeTexto } from "./VistasPrevias";
import { PasoPregunta, TarjetaPregunta } from "./Pregunta";
import { alternarMensaje, FijarMensaje } from "./Fijar";
import { enBloques, claveDe, clavesDeEdiciones, turnoIgual, type Bloque, type CacheEdiciones } from "./bloques";
import { bloqueDe, EVENTO_CARGAR, inicioDeVentana, TURNOS_MONTADOS, TURNOS_POR_CARGA, type DestinoHilo } from "./ventanaHilo";
import s from "./Conversacion.module.css";

export type AccionesHilo = {
  abrir: AbrirNota;
  onAbrirAgente?: (agente: string) => void;
  onResponderPermiso?: (permiso: string, decision: "permitir" | "negar", opciones?: { siempre?: boolean; motivo?: string }) => void;
  /** Responde una pregunta de Claude o un plan (`DEF-229`); la promesa dice si el servicio la aceptó. */
  onResponderPregunta?: (pregunta: string, respuesta: RespuestaATarjeta) => Promise<boolean> | void;
  onTerminalCruda?: () => void;
  onReintentar?: () => void;
  onNuevaSesion?: () => void;
  onRetomar?: () => void;
  onEnviarAviso?: (texto: string) => void;
};

export function Hilo({
  vista,
  acciones,
  sub,
  etiqueta,
  encargo,
  final,
}: {
  vista: VistaSesion;
  acciones: AccionesHilo;
  /**
   * Lo que va siempre al final, debajo de lo último de la conversación: el
   * bloque «Subagentes» (`DEF-222`) y la cola (`DEF-224`). Se dibuja solo; lo
   * nuevo entra arriba.
   */
  final?: React.ReactNode;
  /** Viendo un subagente: hifa punteada, encargo en vez de globo del usuario, sin compuertas. */
  sub?: { tipoAgente: string; tarea: string; inicio: number };
  etiqueta: string;
  encargo?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const alFondo = useRef(true);
  // Los bloques que no cambiaron conservan su objeto: un delta solo vuelve a dibujar su turno.
  const bloques = useMemo(() => enBloques(vista.elementos, vista.pasos), [vista.elementos, vista.pasos]);
  const escribiendo = vista.elementos.some((e) => e.tipo === "ia" && !e.completo);

  // Lo que ya estaba al montar no se anima; lo que llega después, sí (una vez: la
  // clase queda, pero la animación de entrada no se repite).
  const [montado] = useState(() => Date.now());

  // ── Qué se monta: los últimos turnos, y los anteriores al subir (`DEF-221`) ──
  // `primero`: la clave del primer bloque montado, o `null` para «los últimos
  // `TURNOS_MONTADOS`», que siguen al final a medida que llegan turnos nuevos.
  // Se fija en cuanto la persona sube a leer, para no quitarle nada de arriba.
  const [primero, setPrimero] = useState<string | null>(null);
  // Desde dónde lo montado es «en vivo»: lo de antes se cargó al subir y no se
  // anuncia (`aria-live="off"`), que no es nuevo.
  const [vivoDesde, setVivoDesde] = useState<string | null>(null);
  const porDefecto = inicioDeVentana(bloques, TURNOS_MONTADOS);
  const fijo = primero === null ? -1 : bloques.findIndex((b) => claveDe(b) === primero);
  const desde = fijo >= 0 ? Math.min(fijo, porDefecto) : porDefecto;
  const vivoIdx = vivoDesde === null ? -1 : bloques.findIndex((b) => claveDe(b) === vivoDesde);
  const corteVivo = vivoIdx > desde ? vivoIdx : desde;
  /** Al cargar lo anterior, dónde estaba el desplazamiento: para dejar a la vista lo mismo. */
  const ancla = useRef<{ alto: number; top: number } | null>(null);
  const actual = useRef({ bloques, desde, primero });
  actual.current = { bloques, desde, primero };

  /** Monta desde el bloque `i` (sin quitar nada de lo montado). `anclar`: sin mover lo que se ve. */
  const montarDesde = (i: number, anclar: boolean) => {
    const { bloques: bs, desde: d } = actual.current;
    if (i >= d || i < 0) return false;
    const el = ref.current;
    if (anclar && el) ancla.current = { alto: el.scrollHeight, top: el.scrollTop };
    flushSync(() => {
      if (vivoDesde === null) setVivoDesde(claveDe(bs[d]));
      setPrimero(claveDe(bs[i]));
    });
    return true;
  };
  const cargarMas = (anclar = true) => {
    const { bloques: bs, desde: d } = actual.current;
    return montarDesde(inicioDeVentana(bs, TURNOS_POR_CARGA, d), anclar);
  };

  // Lo piden de afuera: «Ir al paso», «Ir al mensaje», la compuerta de Alt+P.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const alPedir = (e: Event) => {
      const destino = (e as CustomEvent<DestinoHilo>).detail;
      if (!destino) return;
      const { bloques: bs, desde: d } = actual.current;
      const i = bloqueDe(bs, destino);
      if (i >= 0 && i < d) {
        alFondo.current = false;
        let j = i;
        while (j > 0 && bs[j - 1].tipo === "suelto") j--;
        montarDesde(j, false);
      }
    };
    el.addEventListener(EVENTO_CARGAR, alPedir);
    return () => el.removeEventListener(EVENTO_CARGAR, alPedir);
  });

  // La primera edición de cada turno, desplegada: un rastro que no cambió de versión no se vuelve a mirar.
  // Las versiones valen para la vista que las numeró: otra sesión, o la misma redibujada, empieza de cero.
  const cacheEdiciones = useRef<{ de: string; cache: CacheEdiciones }>({ de: "", cache: new Map() });
  const deVista = `${vista.id}\u0000${vista.creada}`;
  if (cacheEdiciones.current.de !== deVista) cacheEdiciones.current = { de: deVista, cache: new Map() };
  const cache = cacheEdiciones.current.cache;
  const clavesEdiciones = useMemo(
    () => clavesDeEdiciones(vista.elementos, vista.pasos, vista.versionesRastro, cache),
    [vista.elementos, vista.pasos, vista.versionesRastro, cache],
  );
  const primerasEdiciones = useMemo(() => new Set(clavesEdiciones ? clavesEdiciones.split("\n") : []), [clavesEdiciones]);

  const ctx: ContextoRastro = {
    vista,
    abrir: acciones.abrir,
    onAbrirAgente: acciones.onAbrirAgente,
    primerasEdiciones,
    onEnviarAviso: acciones.onEnviarAviso,
  };

  // Seguir el final mientras el usuario esté abajo; si subió a leer, no moverlo.
  // Al cargar lo anterior, lo que se veía queda donde estaba.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const a = ancla.current;
    if (a) {
      ancla.current = null;
      el.scrollTop = a.top + (el.scrollHeight - a.alto);
    } else if (alFondo.current) el.scrollTop = el.scrollHeight;
  });

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    alFondo.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    const { bloques: bs, desde: d, primero: p } = actual.current;
    if (!alFondo.current && p === null && bs[d]) {
      // Subió a leer: lo montado queda fijo (los turnos nuevos no le quitan nada de arriba).
      setPrimero(claveDe(bs[d]));
    } else if (alFondo.current && p !== null) {
      // Volvió al final: se suelta lo cargado de más.
      setPrimero(null);
      setVivoDesde(null);
    }
    if (el.scrollTop < CERCA_DEL_PRINCIPIO_PX && d > 0) cargarMas();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) || e.altKey || e.ctrlKey) return;
    const objetivo = e.target as HTMLElement;
    if (objetivo.closest("input, textarea, pre, .mic-preview")) return;
    const navegables = () => [...(ref.current?.querySelectorAll<HTMLElement>("[data-nav]") ?? [])];
    let items = navegables();
    if (!items.length) return;
    // El propio elemento antes que el que lo contiene: una miniatura dentro de un globo es su propia parada.
    let i = items.indexOf(objetivo);
    if (i < 0) i = items.findIndex((x) => x.contains(objetivo));
    // ↑ desde lo primero cargado, e Inicio: primero se carga lo anterior.
    if ((e.key === "ArrowUp" && i === 0) || e.key === "Home") {
      const antes = items[i];
      if (e.key === "Home" ? montarDesde(0, false) : cargarMas(false)) {
        alFondo.current = false;
        items = navegables();
        i = antes ? items.indexOf(antes) : -1;
      }
    }
    let j = i;
    if (e.key === "ArrowDown") j = i < 0 ? 0 : Math.min(items.length - 1, i + 1);
    if (e.key === "ArrowUp") j = i < 0 ? items.length - 1 : Math.max(0, i - 1);
    if (e.key === "Home") j = 0;
    if (e.key === "End") j = items.length - 1;
    e.preventDefault();
    items[j].focus();
    items[j].scrollIntoView({ block: "nearest" });
  };

  const dibujar = (b: Bloque) => {
    const k = claveDe(b);
    const ts = b.tipo === "turno" ? b.ts : "ts" in b.el ? b.el.ts : 0;
    const entra = ts > montado ? s.entra : "";
    if (b.tipo === "turno") {
      return <Turno key={k} bloque={b} vista={vista} ctx={ctx} acciones={acciones} clase={entra} sub={sub} />;
    }
    return <Suelto key={k} el={b.el} acciones={acciones} clase={entra} sub={!!sub} estado={vista.estado} />;
  };
  const anteriores = desde > 0 ? inicioDeVentana(bloques, TURNOS_POR_CARGA, desde) : 0;

  return (
    <div
      ref={ref}
      className={s.hilo}
      role="log"
      aria-live="polite"
      aria-busy={escribiendo}
      aria-label={etiqueta}
      tabIndex={0}
      data-hilo=""
      onScroll={onScroll}
      onKeyDown={onKeyDown}
    >
      {desde > 0 && (
        <button type="button" className={s.cargarAnteriores} onClick={() => cargarMas()}>
          <ChevronsUp className={s.ico} aria-hidden="true" />
          Cargar lo anterior · {turnosEntre(bloques, anteriores, desde)}
        </button>
      )}
      {sub && desde === 0 && (
        <>
          <div className={s.marca} data-nav="" tabIndex={-1}>
            <GitFork className={s.ico} aria-hidden="true" />
            Subagente · encargado a las {horaLarga(sub.inicio)}
          </div>
          {encargo !== undefined && <Encargo texto={encargo} />}
        </>
      )}
      {corteVivo > desde && (
        // Lo cargado al subir: no es nuevo, no se anuncia.
        <div className={s.anteriores} aria-live="off">
          {bloques.slice(desde, corteVivo).map(dibujar)}
        </div>
      )}
      {bloques.slice(corteVivo).map(dibujar)}
      {final}
      {bloques.length === 0 && !sub && <p className={s.vacioHilo}>Escribe abajo para empezar. Cada nota que Claude toque será un enlace, y nada se ejecuta sin tu permiso.</p>}
    </div>
  );
}

/** «20 turnos más», los que hay entre `de` y `a`. */
function turnosEntre(bloques: readonly Bloque[], de: number, a: number): string {
  let n = 0;
  for (let i = de; i < a; i++) if (bloques[i].tipo === "turno") n++;
  return n === 1 ? "1 turno más" : `${n} turnos más`;
}

/** Desde qué distancia al principio, en px, subir carga lo anterior. */
const CERCA_DEL_PRINCIPIO_PX = 400;

/** El encargo que Claude le dio a un subagente: a la derecha, punteado, sin ser del usuario (§ 4.11). */
function Encargo({ texto }: { texto: string }) {
  return (
    <div className={s.encargo} data-nav="" tabIndex={-1} aria-label="Encargo de Claude, desde la sesión">
      <span className={s.de}>Encargo de Claude, desde la sesión</span>
      <p>{texto}</p>
    </div>
  );
}

/**
 * Un turno de la IA: una hifa con sus globos, sus rastros y su compuerta. Se
 * vuelve a dibujar solo si cambió lo que muestra (`turnoIgual`), no por cada
 * evento de la sesión.
 */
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
              data-globo={el.id}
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
              {el.completo && <PreviasDeTexto texto={el.texto} version={el.ts} abrir={acciones.abrir} quien={quien} />}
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
        if (el.tipo === "pregunta") {
          if (el.estado !== "pendiente") return <PasoPregunta key={el.id} el={el} abrir={acciones.abrir} />;
          if (sub) return null;
          const preguntas = vista.preguntasPendientes ?? [];
          return (
            <TarjetaPregunta
              key={el.id}
              el={el}
              orden={preguntas.indexOf(el.id) + 1}
              total={preguntas.length}
              agente={el.agente ? vista.agentes[el.agente]?.tipoAgente : undefined}
              puede={vista.capacidades.includes("preguntas") && !!acciones.onResponderPregunta}
              responder={acciones.onResponderPregunta}
              abrir={acciones.abrir}
            />
          );
        }
        return null;
      })}
    </div>
  );
}, turnoIgual);

/** Lo que va fuera de una hifa: marcas, globos del usuario, mensajes del sistema. */
const Suelto = memo(function Suelto({
  el,
  acciones,
  clase,
  sub,
  estado,
}: {
  el: Elemento;
  acciones: AccionesHilo;
  clase: string;
  sub: boolean;
  /** Lo único de la vista que lee: con la vista entera, el `memo` no servía. */
  estado: VistaSesion["estado"];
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
  if (el.tipo === "sistema") return <Sistema el={el} acciones={acciones} clase={clase} estado={estado} />;
  if (el.tipo === "comando") return <Comando el={el} clase={clase} />;
  return null;
});

/** Desde cuántas líneas la salida de un comando va plegada. */
const LINEAS_PLEGAR = 14;

/**
 * Un comando `/` que mandó la persona: lo que escribió, en su globo y en mono,
 * y debajo su salida (la tabla de `/context`, el aviso de un mod), plegada si es
 * larga. Un comando que abre un turno se ve además con ese turno.
 */
function Comando({ el, clase }: { el: Extract<Elemento, { tipo: "comando" }>; clase: string }) {
  // Un `!` se ve como se escribió (`!git status`); un comando `/`, con su barra.
  const escrito = el.bash ? `!${el.nombre}` : `/${el.nombre}${el.argumentos ? ` ${el.argumentos}` : ""}`;
  const corto = el.bash ? (escrito.length > 40 ? `${escrito.slice(0, 39)}…` : escrito) : `/${el.nombre}`;
  const texto = el.error ?? el.salida;
  const lineas = texto ? texto.split("\n").length : 0;
  const larga = lineas > LINEAS_PLEGAR || (texto?.length ?? 0) > 1500;
  let titulo: string;
  if (el.estado === "corriendo") titulo = `Corriendo ${corto}…`;
  else if (el.estado === "error") titulo = el.error ? `${corto} no se pudo correr` : `${corto} no terminó`;
  else titulo = texto ? `Salida de ${corto}` : `${corto} terminó sin mostrar texto`;
  return (
    <>
      <div className={`${s.tu} ${s.tuComando} ${clase}`} data-nav="" tabIndex={-1} aria-label={`Tú, comando ${escrito}, ${horaCorta(el.ts)}`}>
        <p>
          <code>{escrito}</code>
        </p>
        <span className={s.hora}>{horaCorta(el.ts)}</span>
      </div>
      <section
        className={`${s.salidaCmd} ${el.estado === "error" ? s.salidaCmdError : ""} ${clase}`}
        data-nav=""
        tabIndex={-1}
        aria-label={titulo}
        aria-busy={el.estado === "corriendo"}
      >
        {texto && larga ? (
          <details>
            <summary>
              <SquareTerminal className={s.ico} aria-hidden="true" />
              {titulo} · {lineas} {lineas === 1 ? "línea" : "líneas"}
            </summary>
            <pre>{texto}</pre>
          </details>
        ) : (
          <>
            <h3>
              {el.estado === "error" ? <TriangleAlert className={s.ico} aria-hidden="true" /> : <SquareTerminal className={s.ico} aria-hidden="true" />}
              {titulo}
            </h3>
            {texto && <pre>{texto}</pre>}
          </>
        )}
      </section>
    </>
  );
}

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
    case "modo":
      Icono = ShieldCheck;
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
  estado,
}: {
  el: Extract<Elemento, { tipo: "sistema" }>;
  acciones: AccionesHilo;
  clase: string;
  estado: VistaSesion["estado"];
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
          {acciones.onReintentar && estado === "error" && (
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
        {el.sinLlegar && (
          <>
            {el.sinLlegar.preguntas.map((p) => (
              <div key={p.pregunta}>
                <p>
                  <strong>{p.pregunta}</strong>
                </p>
                <ul>
                  {p.opciones.map((o) => (
                    <li key={o.etiqueta}>
                      {o.etiqueta}
                      {o.descripcion ? `: ${o.descripcion}` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {!el.resuelto && (
              <p>
                Claude Code{el.sinLlegar.version ? ` ${el.sinLlegar.version}` : ""} no dejó responder aquí: respóndele en la terminal. Si te pasa siempre,
                actualízalo con <code>claude update</code> y retoma la sesión.
              </p>
            )}
          </>
        )}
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

/** El título de la compuerta según lo que se pide (§ 4.5 y § 9) y, en una edición, según la ruta. */
function tituloPermiso(pedido: PedidoPermiso): string {
  const nota = !!pedido.ruta?.en_vault && /\.md$/i.test(pedido.ruta.texto);
  switch (pedido.clase) {
    case "ejecutar":
      return "Claude pide permiso para ejecutar un comando";
    case "editar":
      return nota ? "Claude pide permiso para editar una nota" : "Claude pide permiso para editar un archivo";
    case "escribir":
      return nota ? "Claude pide permiso para escribir una nota" : "Claude pide permiso para escribir un archivo";
    case "web":
      return "Claude pide permiso para consultar la web";
    case "leer":
      return "Claude pide permiso para leer un archivo";
    default:
      return `Claude pide permiso para usar ${pedido.herramienta}`;
  }
}

/** La entrada de un pedido sin lo que ya se ve en otro lado (el comando, el rótulo del modelo). */
function entradaVisible(pedido: PedidoPermiso): string | null {
  const e = pedido.entrada;
  if (e === undefined || e === null) return null;
  if (typeof e !== "object" || Array.isArray(e)) return textoJson(e);
  const resto: Record<string, unknown> = { ...(e as Record<string, unknown>) };
  if (pedido.clase === "ejecutar") {
    delete resto.command;
    delete resto.description;
  } else if (pedido.clase === "web") {
    delete resto.url;
  } else if (pedido.ruta) {
    // La ruta ya se ve arriba; con diferencia, el cambio también.
    if (pedido.diferencia || pedido.clase === "leer") return null;
    delete resto.file_path;
    delete resto.notebook_path;
  }
  return Object.keys(resto).length ? textoJson(resto) : null;
}

function textoJson(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

/**
 * La compuerta (§ 4.5): corta la hifa donde Claude se detuvo. Permitir y Negar
 * del mismo peso; «Permitir siempre…» (solo si el adaptador dice qué cubre:
 * `pedido.siempre`) y «Negar y explicar…». Muestra entero lo que se aprueba: la
 * ruta con sus avisos, el comando, los datos de un MCP. Alt+P / Alt+N los
 * atiende la conversación, sobre la compuerta enfocada o a la vista.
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
  const ruta = el.pedido.ruta;
  const entrada = entradaVisible(el.pedido);
  return (
    <section className={s.compuerta} data-compuerta={el.id} data-paso={el.id} data-nav="" tabIndex={-1} aria-labelledby={`cp-${el.id}`}>
      <h3 id={`cp-${el.id}`}>
        <ShieldAlert className={s.ico} aria-hidden="true" />
        {tituloPermiso(el.pedido)}
        {(total > 1 || agente) && (
          <small>
            {agente ? `desde ${agente.tipoAgente}` : ""}
            {agente && total > 1 ? " · " : ""}
            {total > 1 ? `${orden} de ${total}` : ""}
          </small>
        )}
      </h3>
      {ruta && (
        <>
          <p className={s.rutaPermiso}>
            <code>{ruta.texto}</code>
          </p>
          {ruta.avisos && ruta.avisos.length > 0 && (
            <ul className={s.avisosPermiso}>
              {ruta.avisos.map((a) => (
                <li key={a}>
                  <TriangleAlert className={s.ico} aria-hidden="true" />
                  {a}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {el.pedido.clase === "ejecutar" && <p className={s.que}>En la carpeta del vault:</p>}
      {el.pedido.diferencia ? (
        <>
          <HojaDiferencias dif={el.pedido.diferencia} />
          {el.pedido.diferencia.total !== undefined && (
            <p className={s.que}>La vista previa está recortada: revisa el cambio completo en la terminal antes de permitirlo.</p>
          )}
        </>
      ) : el.pedido.sin_vista_previa ? (
        <p className={s.que}>Sin vista previa del cambio.</p>
      ) : !ruta ? (
        <pre className={`${s.desplazable} ${el.pedido.clase === "ejecutar" ? s.consola : ""}`} tabIndex={0} aria-label="Lo que se pide">
          {el.pedido.clase === "ejecutar" ? el.pedido.resumen : <Objeto objeto={el.pedido.resumen} abrir={acciones.abrir} />}
        </pre>
      ) : null}
      {entrada && (
        <>
          <p className={s.que}>{el.pedido.clase === "ejecutar" ? "Con estas opciones:" : "Con estos datos:"}</p>
          <pre className={s.desplazable} tabIndex={0} aria-label="Datos del pedido">
            {entrada}
          </pre>
        </>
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
            {el.pedido.siempre && (
              <button className={s.btn} onClick={() => responder("permitir", { siempre: true })}>
                {el.pedido.siempre.etiqueta}
              </button>
            )}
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
