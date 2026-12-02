/**
 * Cómo se dice el estado de una sesión de Claude fuera de la conversación
 * (`FUN-XL-06`, spec § 3.1, § 3.3, § 6 y § 7): la palabra del estado, su tono,
 * la línea de actividad abreviada, el resumen de la barra de estado y las
 * medidas de la barra de consumo.
 *
 * Lógica pura sobre `VistaSesion` (`lib/ia/sesion/modelo.ts`): no lee stores ni
 * toca el DOM. La comparten la pestaña, su nombre, el panel de sesiones, el
 * rail y la barra de estado de Mycelium, para que digan lo mismo.
 *
 * Solo lo del cascarón: el tono, el resumen de las sesiones y el consumo. Las
 * horas, las duraciones, «hace X», las cantidades y la frase de la actividad
 * son de `lib/ia/sesion/formato.ts`, la única fuente de esos textos.
 */
import type { Actividad, EstadoSesion, VistaSesion } from "@/lib/ia/sesion/modelo";
import type { IdSesion, LimiteUso } from "@/lib/ia/sesion/protocolo";
import {
  actividadConTiempo,
  diaDeLaSemana,
  fraseDeActividad,
  haceCuanto,
  horaCorta,
  horaEnPalabras,
  nombreVentana,
  textoTareasFondo,
  tiempoDeActividad,
} from "@/lib/ia/sesion/formato";

/**
 * El tono con el que se pinta un estado: el color acompaña a la palabra.
 * `trabaja` es el nodo con anillo en glow (también al arrancar).
 */
export type Tono = "trabaja" | "aviso" | "error" | "quieta";

/** La palabra del estado (spec § 9, «Estado») y su tono. */
export function estadoEnPalabras(v: Pick<VistaSesion, "estado" | "consumo">): { texto: string; tono: Tono } {
  switch (v.estado) {
    case "sin_conexion":
    case "arrancando":
      return { texto: "Arrancando", tono: "trabaja" };
    case "quieta":
      return { texto: "Lista", tono: "quieta" };
    case "pensando":
      return { texto: "Pensando", tono: "trabaja" };
    case "escribiendo":
      return { texto: "Escribiendo", tono: "trabaja" };
    case "ejecutando":
    case "esperando_agentes":
      return { texto: "Trabajando", tono: "trabaja" };
    case "esperando_permiso":
      return { texto: "Esperando tu permiso", tono: "aviso" };
    case "esperando_respuesta":
      return { texto: "Espera tu respuesta", tono: "aviso" };
    case "esperando_terminal":
      return { texto: "Espera en la terminal", tono: "aviso" };
    case "reintentando":
      return { texto: "Reintentando", tono: "aviso" };
    case "error":
      return { texto: "Error", tono: "error" };
    case "limite":
      return { texto: textoDeLimite(v.consumo.limites), tono: "error" };
    case "terminada":
      return { texto: "Terminada", tono: "quieta" };
  }
}

/** «Límite de 5 horas alcanzado» o el de la ventana que lo alcanzó. */
function textoDeLimite(limites: readonly LimiteUso[]): string {
  const tope = limites.find((l) => l.usado >= 100);
  return `Límite ${nombreVentana(tope?.ventana ?? "cinco_horas")} alcanzado`;
}

/** ¿Está trabajando (el nodo con anillo en glow, también al arrancar)? Para contar «N trabajan». */
const trabaja = (f: Pick<FilaSesion, "tono">) => f.tono === "trabaja";

/**
 * ¿La línea de estado es la de actividad? Si trabaja (al arrancar no: dice
 * «Arrancando»), si espera algo (tu permiso, tu respuesta, un reintento) o si
 * falló o llegó al límite: la frase dice qué y por qué (`FUN-M-64`), donde la
 * palabra del estado solo diría «Esperando tu permiso» o «Error».
 */
const conActividad = (f: Pick<FilaSesion, "tono" | "estado">) =>
  f.estado !== "sin_conexion" && f.estado !== "arrancando" && (f.tono === "trabaja" || f.tono === "aviso" || f.tono === "error");

/**
 * ¿La sesión tiene proceso? Terminada, no; si no, la lanzó esta corrida, es una
 * demostración (que no tiene proceso pero se porta como viva) o la lista de
 * sesiones dice que está viva. Lo usan la pestaña (*Retomar*), el panel de
 * sesiones (vivas y anteriores) y soltar el vault (qué terminar).
 */
export function estaViva(s: { estado?: EstadoSesion; lanzada: boolean; demo: boolean; enLista: boolean }): boolean {
  if (s.estado === "terminada") return false;
  return s.lanzada || s.demo || s.enLista;
}

/** Si la línea de estado dice «Lista · hace X»: cambia con el reloj, no con la sesión. */
const lineaConHace = (v: Pick<VistaSesion, "estado" | "ultimoTurnoMs">) => v.estado === "quieta" && v.ultimoTurnoMs !== undefined;

/** El nombre de la pestaña (spec § 3.1): «Claude · Procesar la bandeja». */
export const nombreDePestana = (titulo: string) => `Claude · ${titulo}`;

// ── El resumen de cada sesión, para lo que está fuera de la conversación ─────

/**
 * Lo que el panel de sesiones, el rail y la barra de estado dicen de una
 * sesión, sin la vista entera: cambia solo cuando cambia algo de eso, no con
 * cada evento (el store lo deriva con `filasDe` y conserva su identidad).
 *
 * No lleva `actualizada`, que se mueve con cada evento: lleva `hace` (la hora
 * del «Lista · hace X», solo mientras la línea lo dice) y `orden` (la hora del
 * último evento, al minuto: para ordenar la red sin redibujarla por evento).
 */
export type FilaSesion = {
  id: IdSesion;
  titulo: string;
  creada: number;
  estado: EstadoSesion;
  /** La palabra del estado y su tono (`estadoEnPalabras`). */
  texto: string;
  tono: Tono;
  /** La línea de actividad en una frase (`fraseDeActividad`), sin el tiempo. */
  frase: string;
  /**
   * Lo de la actividad que hace falta para decir lo que lleva y si está sin
   * novedades (`tiempoDeActividad`, `FUN-M-64`). Cambian con la actividad, no
   * con cada evento (`novedad` va al minuto).
   */
  clase?: Actividad["clase"];
  clasePaso?: Actividad["clasePaso"];
  desde: number;
  novedad?: number;
  /** «1 comando en segundo plano» (`textoTareasFondo`), si queda alguno. */
  fondo?: string;
  /** Cuántos permisos esperan respuesta. */
  permisos: number;
  /** La línea dice «Lista · hace X» (`lineaConHace`). */
  conHace: boolean;
  /** Desde cuándo cuenta ese «hace X» (la hora del último evento); sin `conHace`, nada. */
  hace?: number;
  /** La hora del último evento, redondeada al minuto. */
  orden: number;
};

const MINUTO = 60_000;

/** El minuto de una hora (para ordenar por `FilaSesion.orden`). */
export const alMinuto = (ts: number) => Math.floor(ts / MINUTO) * MINUTO;

const filasPorVista = new WeakMap<VistaSesion, FilaSesion>();

/** La fila de una vista; si dice lo mismo que `previa`, `previa` (misma identidad). */
export function filaDeVista(v: VistaSesion, previa?: FilaSesion): FilaSesion {
  const hecha = filasPorVista.get(v);
  if (hecha && (!previa || hecha === previa)) return hecha;
  const e = estadoEnPalabras(v);
  const conHace = lineaConHace(v);
  const f: FilaSesion = {
    id: v.id,
    titulo: v.titulo,
    creada: v.creada,
    estado: v.estado,
    texto: e.texto,
    tono: e.tono,
    frase: fraseDeActividad(v.actividad),
    clase: v.actividad.clase,
    clasePaso: v.actividad.clasePaso,
    desde: v.actividad.desde,
    novedad: v.actividad.novedad,
    fondo: textoTareasFondo(v.tareasFondo),
    permisos: v.permisosPendientes.length,
    conHace,
    hace: conHace ? v.actualizada : undefined,
    orden: alMinuto(v.actualizada),
  };
  const fila = previa && mismaFila(previa, f) ? previa : f;
  filasPorVista.set(v, fila);
  return fila;
}

function mismaFila(a: FilaSesion, b: FilaSesion): boolean {
  return (
    a.id === b.id &&
    a.titulo === b.titulo &&
    a.creada === b.creada &&
    a.estado === b.estado &&
    a.texto === b.texto &&
    a.tono === b.tono &&
    a.frase === b.frase &&
    a.clase === b.clase &&
    a.clasePaso === b.clasePaso &&
    a.desde === b.desde &&
    a.novedad === b.novedad &&
    a.fondo === b.fondo &&
    a.permisos === b.permisos &&
    a.conHace === b.conHace &&
    a.hace === b.hace &&
    a.orden === b.orden
  );
}

/**
 * Las filas de todas las sesiones. Devuelve `previas` (la misma identidad) si
 * ninguna cambió; si no, un objeto nuevo donde las que no cambiaron conservan la suya.
 */
export function filasDe(
  previas: Readonly<Record<IdSesion, FilaSesion>>,
  sesiones: Readonly<Record<IdSesion, VistaSesion>>,
): Record<IdSesion, FilaSesion> {
  let cambio = Object.keys(previas).length !== Object.keys(sesiones).length;
  const filas: Record<IdSesion, FilaSesion> = {};
  for (const [id, v] of Object.entries(sesiones)) {
    const f = filaDeVista(v, previas[id]);
    if (f !== previas[id]) cambio = true;
    filas[id] = f;
  }
  return cambio ? filas : (previas as Record<IdSesion, FilaSesion>);
}

/** Qué espera del usuario una sesión que espera: «espera tu respuesta» (una pregunta de Claude) o «espera tu permiso». */
export const queEspera = (f: Pick<FilaSesion, "estado">, varias = false) =>
  f.estado === "esperando_respuesta" ? (varias ? "esperan tu respuesta" : "espera tu respuesta") : varias ? "esperan tu permiso" : "espera tu permiso";

/** ¿Espera algo del usuario? (El punto ámbar del rail.) */
export const filaEspera = (f: Pick<FilaSesion, "estado" | "permisos">) =>
  f.estado === "esperando_permiso" || f.estado === "esperando_respuesta" || f.estado === "esperando_terminal" || f.permisos > 0;

/**
 * La línea de estado de una sesión (spec § 3.3 y `FUN-M-64`): **qué espera y
 * desde cuándo**, el mismo texto en el panel de sesiones y en la línea de
 * actividad. Si trabaja o espera algo, su línea de actividad abreviada con lo
 * que lleva («Ejecutando npm test · 4 min», «Esperando tu permiso para git
 * commit · 2 min», «Esperando a 2 agentes · 12 min · sin novedades hace 4
 * min»); quieta, «Lista», lo que sigue en segundo plano y «hace X»; si no, la
 * palabra del estado.
 */
export function lineaDeFila(f: FilaSesion, ahora = Date.now()): string {
  if (conActividad(f)) {
    const t = tiempoDeActividad(f, ahora);
    return [f.frase, t.lleva, t.sinNovedades].filter(Boolean).join(" · ");
  }
  if (f.estado === "quieta" && (f.fondo || (f.conHace && f.hace !== undefined))) {
    return ["Lista", f.fondo, f.conHace && f.hace !== undefined ? haceCuanto(f.hace, ahora) : undefined].filter(Boolean).join(" · ");
  }
  return f.texto;
}

/** ¿La línea de estado cambia con el reloj? («hace X», lo que lleva, «sin novedades».) */
export const filaConReloj = (f: Pick<FilaSesion, "conHace" | "clase" | "tono" | "estado">) =>
  f.conHace || (conActividad(f) && actividadConTiempo(f.clase));

/**
 * El resumen de todas las sesiones para la barra de estado de Mycelium (spec
 * § 3.1 y § 4.3): «Claude · 2 trabajan · Spec del calendario espera tu
 * permiso». Con una sola, su línea de actividad. `null` si no hay ninguna viva.
 */
export function resumenDeSesiones(filas: readonly FilaSesion[]): { texto: string; tono: Tono } | null {
  const vivas = filas.filter((v) => v.estado !== "terminada");
  if (vivas.length === 0) return null;
  const esperan = vivas.filter(filaEspera);
  if (vivas.length === 1) {
    const v = vivas[0];
    // La misma frase que su línea de estado, sin el reloj: la barra no tiene uno.
    const texto = conActividad(v) ? v.frase : v.estado === "quieta" && v.fondo ? `Lista · ${v.fondo}` : v.texto;
    return { texto: `Claude · ${texto}`, tono: v.tono };
  }
  const partes: string[] = [];
  const nTrabajan = vivas.filter(trabaja).length;
  if (nTrabajan > 0) partes.push(nTrabajan === 1 ? "1 trabaja" : `${nTrabajan} trabajan`);
  if (esperan.length === 1) partes.push(`${esperan[0].titulo} ${queEspera(esperan[0])}`);
  else if (esperan.length > 1) partes.push(`${esperan.length} ${queEspera(esperan.every((f) => f.estado === "esperando_respuesta") ? esperan[0] : { estado: "esperando_permiso" }, true)}`);
  if (partes.length === 0) partes.push(vivas.length === 1 ? "1 sesión lista" : `${vivas.length} sesiones listas`);
  const tono: Tono = esperan.length > 0 ? "aviso" : vivas.some((v) => v.estado === "error") ? "error" : nTrabajan > 0 ? "trabaja" : "quieta";
  return { texto: `Claude · ${partes.join(" · ")}`, tono };
}

// ── La barra de consumo (spec § 6) ───────────────────────────────────────────

/**
 * La hora de reinicio en hora local: `hora` es «17:00» si es hoy y «jue 09:00»
 * si es otro día; `largo`, en palabras («a las 17:00», «el jue 09:00»); `corto`,
 * para el ancho mediano («17:00», «jue»). `falta` es cuánto falta
 * (`faltaParaReinicio`).
 */
export function reinicioEnPalabras(
  iso: string,
  ahora = Date.now(),
): { largo: string; corto: string; falta: string; hora: string } | null {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const hora = horaCorta(ts);
  const largo = horaEnPalabras(ts, ahora);
  const mismoDia = largo.startsWith("a las ");
  const dia = diaDeLaSemana(ts);
  return { largo, corto: mismoDia ? hora : dia, falta: faltaParaReinicio(ts, ahora), hora: mismoDia ? hora : `${dia} ${hora}` };
}

const MIN_POR_DIA = 24 * 60;

/**
 * Cuánto falta para `reinicio` (ms) desde `ahora` (ms), corto y sin «en»
 * (`DEF-227`): «1m», «45m», «2h 10m», «1d 2h».
 *
 * - Se cuenta en **minutos de reloj**: la diferencia entre los minutos
 *   enteros de las dos horas, sin segundos. Así cuadra con la cuenta que hace
 *   quien lee «reinicio 19:40» mirando que son las 18:51: 49m.
 * - Menos de una hora: «49m». Menos de un día: «2h 15m» (o «2h» justas). Un
 *   día o más: días y horas, «3d 4h» (o «3d»); los minutos sobrantes se
 *   descartan, nunca se redondea hacia arriba.
 * - Menos de un minuto, o ya pasó (el servicio todavía no mandó la lectura
 *   nueva): «1m». Nunca un número negativo ni un cero.
 */
export function faltaParaReinicio(reinicio: number, ahora: number): string {
  if (!(reinicio > ahora)) return "1m";
  const min = Math.floor(reinicio / 60_000) - Math.floor(ahora / 60_000);
  if (min < 1) return "1m";
  if (min < 60) return `${min}m`;
  if (min < MIN_POR_DIA) {
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
  }
  const d = Math.floor(min / MIN_POR_DIA);
  const h = Math.floor((min % MIN_POR_DIA) / 60);
  return h ? `${d}d ${h}h` : `${d}d`;
}

/**
 * Lo que dice la barra de consumo junto a un límite (5 h, semana u otro):
 *
 * «reinicio 19:40 · 49m», «reinicio mar 19:00 · 1d 2h» / corto «↻ 19:40 · 49m», en cualquier
 * nivel: el porcentaje y el color ya dicen si queda poco o se alcanzó (pedido del usuario,
 * 2026-11-30). Sin hora de reinicio, nada.
 */
export function reinicioDeLimite(l: Pick<LimiteUso, "usado" | "reinicia">, ahora: number): { largo: string; corto: string } {
  const r = l.reinicia ? reinicioEnPalabras(l.reinicia, ahora) : null;
  if (!r) return { largo: "", corto: "" };
  return {
    largo: `reinicio ${r.hora} · ${r.falta}`,
    corto: `↻ ${r.corto} · ${r.falta}`,
  };
}

/** El nivel de una medida: «sin lectura», normal, ≥ 80 %, ≥ 100 %. */
export type NivelMedida = "sin" | "normal" | "alto" | "tope";

export function nivelDe(pct: number | undefined): NivelMedida {
  if (pct === undefined || Number.isNaN(pct)) return "sin";
  if (pct >= 100) return "tope";
  if (pct >= 80) return "alto";
  return "normal";
}

// El formateador, una vez: `toLocaleString` arma uno nuevo en cada llamada,
// y la barra de consumo se dibuja con cada lectura (`DEF-221`).
const DOS_DECIMALES = new Intl.NumberFormat("es", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** «US$ 0,62». */
export const dolares = (n: number) => `US$ ${DOS_DECIMALES.format(n)}`;
