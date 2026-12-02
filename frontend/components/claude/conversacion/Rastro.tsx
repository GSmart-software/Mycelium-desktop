"use client";
/**
 * El rastro (`FUN-XL-06`, spec § 4.2 y § 4.4): lo que Claude HACE, como pasos
 * discretos sobre la hifa del turno. La forma del nodo dice qué fue (punto,
 * rombo, cuadrado, anillo, ámbar, rojo); un paso con detalle se despliega con
 * Enter o clic. Una edición trae su hoja de diferencias.
 */
import { memo, useState } from "react";
import {
  Bell,
  ChevronRight,
  FileText,
  GitFork,
  Globe,
  ListTodo,
  Pencil,
  Plug,
  RotateCw,
  Search,
  Shield,
  Sprout,
  SquareTerminal,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import type { Diferencia } from "@/lib/ia/sesion/protocolo";
import { pasoDe, type Elemento, type Paso, type VistaSesion } from "@/lib/ia/sesion/modelo";
import { cuantoLleva, duracion, esNotaDelVault, gerundio, horaCorta, horaLarga, participio } from "@/lib/ia/sesion/formato";
import { nodoDePaso } from "@/lib/ia/sesion/reductor";
import { useSyncStore } from "@/stores/syncStore";
import { Objeto, SIN_GUARDAR, type AbrirNota } from "./util";
import { FijarNota } from "./Fijar";
import { PreviasDePasos } from "./VistasPrevias";
import { useMinuto } from "../useMinuto";
import s from "./Conversacion.module.css";

const ICONO = {
  leer: FileText,
  buscar: Search,
  editar: Pencil,
  escribir: Pencil,
  ejecutar: SquareTerminal,
  web: Globe,
  plan: ListTodo,
  agente: GitFork,
  mcp: Plug,
  otro: Wrench,
} as const;

const NODO_CLASE = {
  punto: "",
  rombo: s.nodoRombo,
  cuadrado: s.nodoCuadrado,
  anillo: s.nodoAnillo,
  ambar: s.nodoAmbar,
  rojo: s.nodoRojo,
  enlace: s.nodoEnlace,
} as const;

const INFINITIVO: Record<string, string> = {
  leer: "leer",
  buscar: "buscar",
  editar: "editar",
  escribir: "crear",
  ejecutar: "ejecutar",
  web: "consultar",
  plan: "actualizar el plan",
  agente: "lanzar los agentes",
};

/** Los pasos cuyo objeto es una nota o un archivo del vault (Leyó, Editó, Creó) se pueden fijar (spec § 4.2). */
function fijable(p: Paso): boolean {
  if (p.agente || p.estado === "error" || p.estado === "negado") return false;
  if (!["leer", "editar", "escribir"].includes(p.clase) || !p.objeto) return false;
  return !/^([a-zA-Z]:)?[\\/]/.test(p.objeto) && !p.objeto.includes("*");
}

export type ContextoRastro = {
  vista: VistaSesion;
  abrir: AbrirNota;
  onAbrirAgente?: (agente: string) => void;
  /** Los pasos de edición que van desplegados por defecto (el primero de cada turno). */
  primerasEdiciones: Set<string>;
  /** «Enviarlo como mensaje» de un aviso que Claude no llegó a ver. */
  onEnviarAviso?: (texto: string) => void;
};

/** Un rastro: pasos seguidos, con las lecturas seguidas y los agentes seguidos agrupados. */
export const Rastro = memo(function Rastro({ pasos, ctx }: { pasos: string[]; ctx: ContextoRastro }) {
  const grupos = agrupar(pasos.map((id) => pasoDe(ctx.vista.pasos, id)).filter((p): p is Paso => !!p));
  return (
    <div className={s.rastro}>
      {grupos.map((g) =>
        g.length === 1 || g[0].clase === "agente" ? (
          <LineaPaso key={g[0].id} pasos={g} ctx={ctx} />
        ) : (
          <GrupoLecturas key={g[0].id} pasos={g} ctx={ctx} />
        ),
      )}
    </div>
  );
});

/** Lecturas (o búsquedas) seguidas y terminadas bien se agrupan: «Leyó 3 notas». Los agentes seguidos, también. */
function agrupar(pasos: Paso[]): Paso[][] {
  const grupos: Paso[][] = [];
  for (const p of pasos) {
    const ultimo = grupos[grupos.length - 1];
    const agrupable = (x: Paso) => !x.especial && !x.cortado && ((x.clase === "leer" || x.clase === "buscar") ? x.estado === "ok" : x.clase === "agente");
    if (ultimo && agrupable(p) && agrupable(ultimo[0]) && ultimo[0].clase === p.clase) ultimo.push(p);
    else grupos.push([p]);
  }
  return grupos;
}

function GrupoLecturas({ pasos, ctx }: { pasos: Paso[]; ctx: ContextoRastro }) {
  const [abierto, setAbierto] = useState(false);
  const clase = pasos[0].clase;
  const notas = pasos.every((p) => esNotaDelVault(p.objeto));
  const Icono = ICONO[clase];
  const ms = (pasos[pasos.length - 1].fin ?? 0) - pasos[0].inicio;
  const objeto =
    clase === "leer" ? `${pasos.length} ${notas ? "notas" : "archivos"}` : `${pasos.length} veces`;
  return (
    <div className={s.paso} data-paso={pasos[0].id} data-abierto={abierto}>
      <button data-nav="" className={s.lin} aria-expanded={abierto} onClick={() => setAbierto(!abierto)}>
        <ChevronRight className={`${s.ico} ${s.chev}`} aria-hidden="true" />
        <Icono className={s.ico} aria-hidden="true" />
        <span className={s.verbo}>{participio(clase)}</span>
        <span className={s.obj}>{objeto}</span>
        {ms > 0 && <span className={`${s.meta} ${s.dur}`}>{duracion(ms)}</span>}
      </button>
      <PreviasDePasos pasos={pasos} abrir={ctx.abrir} />
      {abierto && (
        <div className={s.det}>
          {pasos.map((p) => (
            <div key={p.id} className={s.sub}>
              <Objeto objeto={p.objeto ?? p.herramienta} abrir={ctx.abrir} />
              {p.resumen ? ` · ${p.resumen}` : ""}
              {fijable(p) && <FijarNota sesion={ctx.vista.id} ruta={p.objeto!} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Lo que dice la línea de un paso: verbo, objeto, meta y si se despliega. */
function LineaPaso({ pasos, ctx }: { pasos: Paso[]; ctx: ContextoRastro }) {
  const p = pasos[0];
  const { vista, abrir } = ctx;
  const esEdicion = (p.clase === "editar" || p.clase === "escribir") && !!p.diferencia;
  const [abierto, setAbierto] = useState(() => esEdicion && ctx.primerasEdiciones.has(p.id));
  // Lo que lleva un paso en curso, con el reloj por minuto compartido: solo
  // mientras está en curso (`FUN-M-64`). Un paso terminado no se suscribe.
  const ahora = useMinuto(pasos.some((x) => x.estado === "en_curso") && p.especial !== "reintento" && p.especial !== "aviso");
  const desdeYLleva = (inicio: number) => {
    const lleva = cuantoLleva(inicio, ahora);
    return lleva ? `${lleva} · desde ${horaCorta(inicio)}` : `desde ${horaLarga(inicio)}`;
  };
  const nodo = nodoDePaso(p);
  if (p.especial === "agente_fin") return <FinDeAgente p={p} nodo={nodo} onAbrirAgente={ctx.onAbrirAgente} />;
  const Icono =
    p.especial === "pensar"
      ? Sprout
      : p.especial === "reintento"
        ? RotateCw
        : p.especial === "aviso"
          ? Bell
          : p.estado === "error" && !p.cortado
            ? TriangleAlert
            : ICONO[p.clase] ?? Wrench;
  const enCurso = p.estado === "en_curso";
  const codigo = p.clase === "ejecutar";
  let verbo: React.ReactNode = enCurso ? gerundio(p.clase) : participio(p.clase);
  let objeto: React.ReactNode = <Objeto objeto={p.objeto ?? (p.clase === "mcp" || p.clase === "otro" ? p.herramienta : undefined)} abrir={abrir} codigo={codigo} />;
  let meta: React.ReactNode = null;
  let metaDur = false;
  let ver: React.ReactNode = null;
  let extra: React.ReactNode = null;
  let detalle: React.ReactNode = null;

  if (p.especial === "pensar") {
    verbo = enCurso ? "Pensando…" : "Pensó";
    objeto = null;
    meta = enCurso ? desdeYLleva(p.inicio) : duracion((p.fin ?? p.inicio) - p.inicio);
    metaDur = !enCurso;
  } else if (p.especial === "reintento") {
    verbo = p.texto ?? "La API no respondió.";
    const aLas = vista.reintento?.paso === p.id ? vista.reintento.aLas : undefined;
    objeto = <>{p.resumen}{aLas ? ` a las ${horaLarga(aLas)}` : ""}</>;
  } else if (p.especial === "plan" || (p.clase === "plan" && p.plan)) {
    verbo = p.plan?.primero ? "Armó el plan" : "Actualizó el plan";
    objeto = p.plan ? (p.plan.primero ? `${p.plan.total} pasos` : `${p.plan.posicion} de ${p.plan.total}`) : null;
    meta = "su lista de tareas";
  } else if (p.especial === "aviso") {
    const est = p.aviso?.estado ?? "pendiente";
    verbo = est === "no_visto" ? "Claude terminó antes de verlo" : "Le avisaste";
    objeto = `«${p.texto ?? ""}»`;
    meta = est === "pendiente" ? "lo verá en su próximo paso" : est === "visto" ? "lo vio" : null;
    if (est === "no_visto" && ctx.onEnviarAviso)
      extra = (
        <button className={s.accionPaso} onClick={() => ctx.onEnviarAviso?.(p.texto ?? "")}>
          Enviarlo como mensaje
        </button>
      );
  } else if (/mycelium_tablero$/.test(p.herramienta) && p.estado !== "error" && !enCurso) {
    // `mycelium_tablero` (spec § 5): qué dejó en el tablero, en palabras.
    const e = (p.entrada ?? {}) as { accion?: string; pregunta?: string; texto?: string; ruta?: string; titulo?: string; pasos?: unknown };
    const nPasos = Array.isArray(e.pasos) ? e.pasos.length : 0;
    const textos: Record<string, [string, string | undefined]> = {
      preguntar: ["Dejó una decisión para ti", e.pregunta],
      decidir: ["Anotó una decisión en el tablero", e.texto],
      anotar: ["Anotó en el tablero", e.texto],
      fijar: ["Fijó en el tablero", e.ruta],
      pendiente: ["Dejó un pendiente", e.texto],
      proponer: ["Propuso llevar algo al vault", e.texto],
      resolver: ["Cerró una decisión pendiente", undefined],
      comprobar: [nPasos === 1 ? "Dejó un paso para que compruebes" : `Dejó ${nPasos} pasos para que compruebes`, e.titulo],
      retirar: ["Quitó algo de «Para comprobar»", undefined],
      en_curso: ["Actualizó «En curso» en el tablero", e.texto],
      leer: ["Leyó el tablero", undefined],
    };
    const t = textos[e.accion ?? ""];
    if (t) {
      verbo = t[0];
      objeto = t[1] ? `«${t[1].length > 90 ? `${t[1].slice(0, 90)}…` : t[1]}»` : null;
    }
  } else if (p.cortado) {
    verbo = "Se cortó";
    objeto = <Objeto objeto={p.objeto ?? p.herramienta} abrir={abrir} codigo={codigo} />;
    meta = p.paraEnviar ? "para atender tu mensaje" : "al interrumpir";
  } else if (p.estado === "negado") {
    verbo = "No se ejecutó: la negaste";
  } else if (p.estado === "error") {
    verbo = `No pudo ${INFINITIVO[p.clase] ?? "usar"}`;
    meta = p.resumen ?? null;
  } else if (p.clase === "agente") {
    const ids = pasos.flatMap((x) => x.agentes ?? []);
    const n = Math.max(ids.length, pasos.length);
    const curso = pasos.some((x) => x.estado === "en_curso");
    verbo = n === 1 ? "Un agente" : `${n} agentes`;
    objeto = n > 1 ? "en paralelo" : (ids[0] && vista.agentes[ids[0]]?.tipoAgente) || null;
    const inicio = Math.min(...pasos.map((x) => x.inicio));
    const fin = Math.max(...pasos.map((x) => x.fin ?? x.inicio));
    meta = curso ? desdeYLleva(inicio) : p.resumen ?? `${n === 1 ? "terminó" : "terminaron"} en ${duracion(fin - inicio)}`;
    extra = ids.length ? <Ramas ids={ids} ctx={ctx} /> : null;
  } else if (enCurso) {
    meta = desdeYLleva(p.inicio);
  } else {
    const ms = (p.fin ?? p.inicio) - p.inicio;
    meta = p.resumen ? (codigo ? `${p.resumen} · ${duracion(ms)}` : p.resumen) : duracion(ms);
    metaDur = !p.resumen;
  }

  // El detalle que se despliega.
  if (p.diferencia && (p.clase === "editar" || p.clase === "escribir")) {
    const d = p.diferencia;
    meta = (
      <>
        <span className={s.mas}>+{d.agregadas}</span> <span className={s.menos}>−{d.quitadas}</span>
        <Cuadros a={d.agregadas} q={d.quitadas} />
      </>
    );
    metaDur = false;
    ver = <span className={s.ver}>{abierto ? "Ocultar cambios" : "Ver cambios"}</span>;
    detalle = <HojaDiferencias dif={d} />;
  } else if (!p.especial && p.clase !== "agente" && (p.entrada !== undefined || p.salida)) {
    detalle = (
      <dl>
        {p.clase === "ejecutar" ? (
          <>
            <dt>Comando</dt>
            <dd>
              <pre>{p.objeto ?? textoDe(p.entrada)}</pre>
            </dd>
          </>
        ) : p.entrada !== undefined ? (
          <>
            <dt>Entrada</dt>
            <dd>
              <pre>{textoDe(p.entrada)}</pre>
            </dd>
          </>
        ) : null}
        {p.salida && (
          <>
            <dt>{p.clase === "ejecutar" ? "Salida" : "Resultado"}</dt>
            <dd>
              <pre className={p.clase === "ejecutar" ? s.consola : undefined}>{p.salida}</pre>
            </dd>
          </>
        )}
      </dl>
    );
  }

  const contenido = (
    <>
      {detalle && <ChevronRight className={`${s.ico} ${s.chev}`} aria-hidden="true" />}
      <Icono className={s.ico} aria-hidden="true" />
      <span className={s.verbo}>{verbo}</span>
      {objeto && <span className={s.obj}>{objeto}</span>}
      {meta && <span className={`${s.meta} ${metaDur ? s.dur : ""}`}>{meta}</span>}
      {ver}
    </>
  );
  return (
    <div className={`${s.paso} ${NODO_CLASE[nodo]}`} data-paso={p.id} data-abierto={abierto}>
      {detalle ? (
        <button data-nav="" className={s.lin} aria-expanded={abierto} onClick={() => setAbierto(!abierto)}>
          {contenido}
        </button>
      ) : (
        <div data-nav="" className={s.lin} tabIndex={-1}>
          {contenido}
        </div>
      )}
      {fijable(p) && <FijarNota sesion={ctx.vista.id} ruta={p.objeto!} />}
      {extra}
      <PreviasDePasos pasos={pasos} abrir={abrir} />
      {abierto && detalle && <div className={s.det}>{detalle}</div>}
    </div>
  );
}

function textoDe(v: unknown): string {
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

/** La firma del tamaño de un cambio: cinco cuadros verdes y rojos en proporción. */
function Cuadros({ a, q }: { a: number; q: number }) {
  const t = a + q || 1;
  const na = Math.round((5 * a) / t);
  const nq = Math.min(5 - na, Math.round((5 * q) / t));
  return (
    <span className={s.cuadros} aria-hidden="true">
      {Array.from({ length: 5 }, (_, i) => (
        <i key={i} className={i < na ? s.a : i < na + nq ? s.q : undefined} />
      ))}
    </span>
  );
}

const MAX_LINEAS = 9;

/** La hoja de diferencias: plana, recortada a 9 líneas, con el aviso si la nota tiene un borrador (§ 4.4). */
export function HojaDiferencias({ dif }: { dif: Diferencia }) {
  const [todo, setTodo] = useState(false);
  const sinGuardar = useSyncStore((x) => SIN_GUARDAR.has(x.byNota[dif.ruta] ?? ""));
  const largo = dif.lineas.length > MAX_LINEAS;
  // El adaptador recorta la hoja (400 líneas): se dice cuántas faltan.
  const recortada = dif.total !== undefined && dif.total > dif.lineas.length;
  return (
    <div className={s.hojadif}>
      <pre className={largo && !todo ? s.recortada : undefined} aria-label={`Cambios en ${dif.ruta}: ${dif.agregadas} líneas agregadas y ${dif.quitadas} quitadas`}>
        {dif.lineas.map((l, i) => (
          <span key={i} className={`${s.l} ${l.tipo === "+" ? s.lA : l.tipo === "-" ? s.lQ : ""}`}>
            <span className={s.n}>{l.numero ?? ""}</span>
            <span className={s.s}>{l.tipo === "+" ? "+" : l.tipo === "-" ? "−" : ""}</span>
            <span>{l.texto || " "}</span>
          </span>
        ))}
      </pre>
      {(largo || recortada) && (
        <div className={s.pieDif}>
          {largo && <button onClick={() => setTodo(!todo)}>{todo ? "Ver menos" : `Ver las ${dif.lineas.length} líneas`}</button>}
          {recortada && <span>{`Se muestran ${dif.lineas.length} de ${dif.total} líneas`}</span>}
        </div>
      )}
      {sinGuardar && (
        <div className={s.conflicto} role="note">
          <TriangleAlert className={s.ico} aria-hidden="true" />
          <span>Tienes cambios sin guardar en esta nota: al guardar, pisarás los de Claude.</span>
        </div>
      )}
    </div>
  );
}

/**
 * Un subagente que terminó, en el lugar de la conversación donde terminó
 * (`DEF-222`): «Terminó Explore: <tarea> · 4 pasos · 9 s». Abre su
 * conversación (§ 4.11). Lee solo el paso, que trae todo lo que muestra.
 */
function FinDeAgente({
  p,
  nodo,
  onAbrirAgente,
}: {
  p: Paso;
  nodo: ReturnType<typeof nodoDePaso>;
  onAbrirAgente?: (agente: string) => void;
}) {
  const id = p.agentes?.[0];
  const fallo = p.estado === "error";
  const verbo = `${fallo ? "Falló" : "Terminó"} ${p.texto ?? "un subagente"}${p.objeto ? ":" : ""}`;
  const contenido = (
    <>
      {fallo ? <TriangleAlert className={s.ico} aria-hidden="true" /> : <GitFork className={s.ico} aria-hidden="true" />}
      <span className={s.verbo}>{verbo}</span>
      {p.objeto && <span className={s.obj}>{p.objeto}</span>}
      {p.resumen && <span className={s.meta}>{p.resumen}</span>}
    </>
  );
  return (
    <div className={`${s.paso} ${NODO_CLASE[nodo]}`} data-paso={p.id}>
      {id && onAbrirAgente ? (
        <button data-nav="" className={s.lin} title="Ver la conversación del subagente" onClick={() => onAbrirAgente(id)}>
          {contenido}
        </button>
      ) : (
        <div data-nav="" className={s.lin} tabIndex={-1}>
          {contenido}
        </div>
      )}
    </div>
  );
}

/** Las ramas del paso «2 agentes en paralelo»: cada una abre su subagente (§ 4.2). */
function Ramas({ ids, ctx }: { ids: string[]; ctx: ContextoRastro }) {
  return (
    <div className={s.ramas}>
      {ids.map((id) => {
        const a = ctx.vista.agentes[id];
        if (!a) return null;
        const trabaja = a.estado === "trabajando" || a.estado === "esperando_permiso" || a.estado === "esperando_respuesta";
        const act = a.actividad;
        return (
          <button
            key={id}
            className={s.rama}
            title="Ver la conversación del subagente"
            onClick={() => ctx.onAbrirAgente?.(id)}
          >
            <b>{a.tipoAgente}</b> — {a.tarea}
            {" · "}
            {trabaja ? (
              <span className={s.ah}>
                {a.estado === "esperando_permiso" ? "Espera tu permiso" : a.estado === "esperando_respuesta" ? "Te hace una pregunta" : act ? `${act.verbo}${act.objeto ? ` ${act.objeto.split("/").pop()?.replace(/\.md$/i, "")}` : ""}` : "Trabajando"}
              </span>
            ) : (
              `${a.pasos} pasos`
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Un permiso ya respondido es un paso ámbar sobre la hifa: «Permitiste: `git commit…`». */
export function PasoPermiso({ el, abrir }: { el: Extract<Elemento, { tipo: "permiso" }>; abrir: AbrirNota }) {
  const permitido = el.estado === "permitido";
  const verbo =
    el.por === "regla"
      ? permitido
        ? "Permitido por una regla:"
        : "Negado por una regla:"
      : el.por === "terminal"
        ? permitido
          ? "Permitido en la terminal:"
          : "Negado en la terminal:"
        : permitido
          ? "Permitiste:"
          : "Negaste:";
  return (
    <div className={s.rastro}>
      <div className={`${s.paso} ${s.nodoAmbar}`} data-paso={el.id}>
        <div data-nav="" className={s.lin} tabIndex={-1}>
          <Shield className={s.ico} aria-hidden="true" />
          <span className={s.verbo}>{verbo}</span>
          <span className={s.obj}>
            {el.pedido.clase === "ejecutar" ? <code>{el.pedido.resumen}</code> : <Objeto objeto={el.pedido.resumen} abrir={abrir} />}
          </span>
        </div>
      </div>
    </div>
  );
}

