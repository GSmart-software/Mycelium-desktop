/**
 * Cómo se dice el estado de una sesión de Claude fuera de la conversación
 * (`FUN-XL-06`, spec § 3.1, § 3.3, § 6 y § 7): la palabra del estado, su tono,
 * la línea de actividad abreviada, el resumen de la barra de estado y las
 * medidas de la barra de consumo.
 *
 * Lógica pura sobre `VistaSesion` (`lib/ia/sesion/modelo.ts`): no lee stores ni
 * toca el DOM. La comparten la pestaña, su nombre, el panel de sesiones, el
 * rail y la barra de estado de Mycelium, para que digan lo mismo.
 */
import type { Actividad, EstadoSesion, VistaSesion } from "@/lib/ia/sesion/modelo";
import type { IdSesion, LimiteUso } from "@/lib/ia/sesion/protocolo";

/** El tono con el que se pinta un estado: el color acompaña a la palabra. */
export type Tono = "trabaja" | "aviso" | "error" | "quieta";

/** ¿La sesión está trabajando (el nodo con anillo en glow)? */
const TRABAJA: readonly EstadoSesion[] = [
  "sin_conexion",
  "arrancando",
  "pensando",
  "escribiendo",
  "ejecutando",
  "esperando_agentes",
];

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
  if (tope?.ventana === "semana") return "Límite semanal alcanzado";
  if (tope && tope.ventana !== "cinco_horas") return `Límite ${tope.ventana} alcanzado`;
  return "Límite de 5 horas alcanzado";
}

/** ¿Está trabajando? (Para contar «N trabajan».) */
export const trabaja = (v: Pick<VistaSesion, "estado">) => TRABAJA.includes(v.estado);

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

/** El nombre corto de un objeto: la nota sin carpeta ni `.md`; un comando, tal cual. */
export function objetoCorto(objeto: string): string {
  if (!/[\\/]/.test(objeto) || /\s/.test(objeto.split(/[\\/]/)[0])) return objeto;
  const nombre = objeto.slice(Math.max(objeto.lastIndexOf("/"), objeto.lastIndexOf("\\")) + 1);
  return nombre.endsWith(".md") ? nombre.slice(0, -3) : nombre;
}

/** La línea de actividad en una frase: «Leyendo Bandeja de entrada». */
export function fraseDeActividad(a: Pick<Actividad, "verbo" | "objeto">): string {
  return a.objeto ? `${a.verbo} ${objetoCorto(a.objeto)}` : a.verbo;
}

/**
 * La línea de estado de una sesión (spec § 3.3): si trabaja, su línea de
 * actividad abreviada; si no, la palabra del estado.
 */
export function lineaDeEstado(v: VistaSesion, ahora = Date.now()): string {
  if (trabaja(v) && v.estado !== "sin_conexion" && v.estado !== "arrancando") return fraseDeActividad(v.actividad);
  if (lineaConHace(v)) return `Lista · ${haceCuanto(v.actualizada, ahora)}`;
  return estadoEnPalabras(v).texto;
}

/** Si la línea de estado dice «Lista · hace X»: cambia con el reloj, no con la sesión. */
export const lineaConHace = (v: Pick<VistaSesion, "estado" | "ultimoTurnoMs">) => v.estado === "quieta" && v.ultimoTurnoMs !== undefined;

/** «hace 12 min», «hace 3 h», «ayer». */
export function haceCuanto(ts: number, ahora: number): string {
  const min = Math.round((ahora - ts) / 60_000);
  if (min < 1) return "hace un momento";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} h`;
  if (h < 48) return "ayer";
  return `hace ${Math.round(h / 24)} días`;
}

const HORA = new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit", hour12: false });
const HORA_SEGUNDOS = new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

/** «14:20:52» en hora local. */
export const horaLocal = (ts: number, conSegundos = false) => (conSegundos ? HORA_SEGUNDOS : HORA).format(ts);

/** «9 s», «1 min 20 s». */
export function duracion(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return s % 60 === 0 ? `${m} min` : `${m} min ${s % 60} s`;
}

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
  /** La línea de actividad en una frase (`fraseDeActividad`). */
  frase: string;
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

/** ¿Espera algo del usuario? (El punto ámbar del rail.) */
export const filaEspera = (f: Pick<FilaSesion, "estado" | "permisos">) =>
  f.estado === "esperando_permiso" || f.estado === "esperando_terminal" || f.permisos > 0;

/** La línea de estado de una fila: lo mismo que `lineaDeEstado` sobre su vista. */
export function lineaDeFila(f: FilaSesion, ahora = Date.now()): string {
  if (trabaja(f) && f.estado !== "sin_conexion" && f.estado !== "arrancando") return f.frase;
  if (f.conHace && f.hace !== undefined) return `Lista · ${haceCuanto(f.hace, ahora)}`;
  return f.texto;
}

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
    const texto = trabaja(v) ? v.frase : v.texto;
    return { texto: `Claude · ${texto}`, tono: v.tono };
  }
  const partes: string[] = [];
  const nTrabajan = vivas.filter(trabaja).length;
  if (nTrabajan > 0) partes.push(nTrabajan === 1 ? "1 trabaja" : `${nTrabajan} trabajan`);
  if (esperan.length === 1) partes.push(`${esperan[0].titulo} espera tu permiso`);
  else if (esperan.length > 1) partes.push(`${esperan.length} esperan tu permiso`);
  if (partes.length === 0) partes.push(vivas.length === 1 ? "1 sesión lista" : `${vivas.length} sesiones listas`);
  const tono: Tono = esperan.length > 0 ? "aviso" : vivas.some((v) => v.estado === "error") ? "error" : nTrabajan > 0 ? "trabaja" : "quieta";
  return { texto: `Claude · ${partes.join(" · ")}`, tono };
}

// ── La barra de consumo (spec § 6) ───────────────────────────────────────────

const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

/**
 * La hora de reinicio en hora local y en palabras: «a las 17:00» si es hoy,
 * «el jue 09:00» si es otro día; y la versión corta para el ancho mediano
 * («17:00», «jue»). `falta` es cuánto falta (`faltaParaReinicio`).
 */
export function reinicioEnPalabras(
  iso: string,
  ahora = Date.now(),
): { largo: string; corto: string; falta: FaltaReinicio; hora: string } | null {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return null;
  const d = new Date(ts);
  const hoy = new Date(ahora);
  const hora = horaLocal(ts);
  const mismoDia = d.toDateString() === hoy.toDateString();
  const largo = mismoDia ? `a las ${hora}` : `el ${DIAS[d.getDay()]} ${hora}`;
  const corto = mismoDia ? hora : DIAS[d.getDay()];
  return { largo, corto, falta: faltaParaReinicio(ts, ahora), hora: mismoDia ? hora : `${DIAS[d.getDay()]} ${hora}` };
}

/** Cuánto falta para un reinicio: «en 49 min» (`largo`) y «49 min» (`corto`). */
export type FaltaReinicio = { largo: string; corto: string };

const MIN_POR_DIA = 24 * 60;

/**
 * Cuánto falta para `reinicio` (ms) desde `ahora` (ms), en palabras.
 *
 * - Se cuenta en **minutos de reloj**: la diferencia entre los minutos
 *   enteros de las dos horas, sin segundos. Así cuadra con la cuenta que hace
 *   quien lee «se reinicia a las 19:40» mirando que son las 18:51: 49 min.
 * - Menos de una hora: «49 min». Menos de un día: «2 h 15 min» (o «2 h»
 *   justas). Un día o más: días y horas, «3 d 4 h» (o «3 d»); los minutos
 *   sobrantes se descartan, nunca se redondea hacia arriba.
 * - En el mismo minuto, pero todavía por delante: «menos de 1 min».
 * - Ya pasó (el servicio todavía no mandó la lectura nueva): «en un momento»
 *   (corto: «ahora»). Nunca un número negativo.
 */
export function faltaParaReinicio(reinicio: number, ahora: number): FaltaReinicio {
  if (!(reinicio > ahora)) return { largo: "en un momento", corto: "ahora" };
  const min = Math.floor(reinicio / 60_000) - Math.floor(ahora / 60_000);
  if (min < 1) return { largo: "en menos de 1 min", corto: "< 1 min" };
  let corto: string;
  if (min < 60) corto = `${min} min`;
  else if (min < MIN_POR_DIA) {
    const h = Math.floor(min / 60);
    const m = min % 60;
    corto = m ? `${h} h ${m} min` : `${h} h`;
  } else {
    const d = Math.floor(min / MIN_POR_DIA);
    const h = Math.floor((min % MIN_POR_DIA) / 60);
    corto = h ? `${d} d ${h} h` : `${d} d`;
  }
  return { largo: `en ${corto}`, corto };
}

/**
 * Lo que dice la barra de consumo junto a un límite (5 h, semana u otro):
 *
 * - normal: «se reinicia a las 19:40 · en 49 min» / corto «↻ 19:40 · 49 min»;
 * - ≥ 80 %: «queda poco · se reinicia …» con lo mismo al lado;
 * - ≥ 100 %: «alcanzado · vuelve a las 19:40 · en 49 min» / «hasta 19:40 · 49 min».
 *
 * Sin hora de reinicio, solo «alcanzado» si se alcanzó (o nada).
 */
export function reinicioDeLimite(l: Pick<LimiteUso, "usado" | "reinicia">, ahora: number): { largo: string; corto: string } {
  const r = l.reinicia ? reinicioEnPalabras(l.reinicia, ahora) : null;
  const nivel = nivelDe(l.usado);
  if (!r) return nivel === "tope" ? { largo: "alcanzado", corto: "alcanzado" } : { largo: "", corto: "" };
  if (nivel === "tope") return { largo: `alcanzado · vuelve ${r.largo} · ${r.falta.largo}`, corto: `hasta ${r.corto} · ${r.falta.corto}` };
  return {
    largo: `${nivel === "alto" ? "queda poco · " : ""}se reinicia ${r.largo} · ${r.falta.largo}`,
    corto: `↻ ${r.corto} · ${r.falta.corto}`,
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

// Los formateadores, una vez: `toLocaleString` arma uno nuevo en cada llamada,
// y la barra de consumo se dibuja con cada lectura (`DEF-221`).
const UN_DECIMAL = new Intl.NumberFormat("es", { maximumFractionDigits: 1 });
const DOS_DECIMALES = new Intl.NumberFormat("es", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** «41,2 k». */
export function tokensEnPalabras(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${UN_DECIMAL.format(n / 1000)} k`;
  return `${UN_DECIMAL.format(n / 1_000_000)} M`;
}

/** «US$ 0,62». */
export const dolares = (n: number) => `US$ ${DOS_DECIMALES.format(n)}`;
