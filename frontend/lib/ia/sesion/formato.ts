/**
 * Formatos de la conversación con la IA (`FUN-XL-06`): horas, duraciones,
 * «hace X», cantidades, verbos de los pasos y la frase de la línea de
 * actividad. Es la **única** fuente de esos textos: lo que se dice de una
 * sesión fuera de la conversación (`lib/claude/estado.ts`), el tablero y el
 * registro de sesiones del MCP (`lib/sesionesIa.ts`) los toman de acá. Puro y
 * sin dependencias: lo usan el reductor, la pestaña, el panel izquierdo, la
 * barra de estado y los tests.
 *
 * Las horas son **locales** (las del reloj del usuario) y se escriben con
 * números, sin `Intl`, para que se lean igual en cualquier configuración.
 */
import type { ClasePaso, TareaFondo } from "./protocolo";
import type { Actividad, EstadoSesion } from "./modelo";

const dos = (n: number) => String(n).padStart(2, "0");

/** «14:20». */
export function horaCorta(ts: number): string {
  const d = new Date(ts);
  return `${dos(d.getHours())}:${dos(d.getMinutes())}`;
}

/** «14:22:05». */
export function horaLarga(ts: number): string {
  const d = new Date(ts);
  return `${dos(d.getHours())}:${dos(d.getMinutes())}:${dos(d.getSeconds())}`;
}

/** «14:20» si es de hoy, «ayer 18:10» si fue ayer, «28/11 09:00» si es más viejo (el tablero). */
export function horaConDia(ts: number, ahora: number = Date.now()): string {
  const fecha = fechaLocal(ts);
  if (fecha === fechaLocal(ahora)) return horaCorta(ts);
  if (fecha === fechaLocal(ahora - 86_400_000)) return `ayer ${horaCorta(ts)}`;
  const d = new Date(ts);
  return `${dos(d.getDate())}/${dos(d.getMonth() + 1)} ${horaCorta(ts)}`;
}

/** La fecha local `AAAA-MM-DD` de un instante. */
export function fechaLocal(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

/** El día de la semana abreviado: «jue». */
export const diaDeLaSemana = (ts: number) => DIAS[new Date(ts).getDay()];

const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

/** «Hoy», «Ayer» o «jue 26 nov» para una fecha `AAAA-MM-DD`, respecto de `ahora`. */
export function diaEnPalabras(fecha: string, ahora: number = Date.now()): string {
  const hoy = fechaLocal(ahora);
  if (fecha === hoy) return "Hoy";
  if (fecha === fechaLocal(ahora - 86_400_000)) return "Ayer";
  const [a, m, d] = fecha.split("-").map(Number);
  const f = new Date(a, (m ?? 1) - 1, d ?? 1);
  const base = `${DIAS[f.getDay()]} ${f.getDate()} ${MESES[f.getMonth()]}`;
  return a === new Date(ahora).getFullYear() ? base : `${base} ${a}`;
}

/**
 * Una hora futura dicha en palabras (§ 6): «a las 17:00» si es hoy, «el jue
 * 09:00» si es otro día.
 */
export function horaEnPalabras(ts: number, ahora: number = Date.now()): string {
  if (fechaLocal(ts) === fechaLocal(ahora)) return `a las ${horaCorta(ts)}`;
  return `el ${diaDeLaSemana(ts)} ${horaCorta(ts)}`;
}

/**
 * «hace un momento», «hace 12 min», «hace 3 h», «ayer», «hace 4 días». Cuenta
 * minutos enteros (hacia abajo): «hace 1 min» desde el primer minuto cumplido.
 */
export function haceCuanto(ts: number, ahora: number): string {
  const min = Math.floor(Math.max(0, ahora - ts) / 60_000);
  if (min < 1) return "hace un momento";
  if (min < 60) return `hace ${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `hace ${h} h`;
  if (h < 48) return "ayer";
  return `hace ${Math.floor(h / 24)} días`;
}

/** «0,4 s», «14 s», «1 min 12 s», «1 h 5 min». */
export function duracion(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  if (ms < 950) return `0,${Math.max(1, Math.round(ms / 100))} s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** Con un decimal como mucho y coma decimal: «41,2», «41». */
const unDecimal = (x: number) => String(Math.round(x * 10) / 10).replace(".", ",");

/** «950», «41,2 k», «1,3 M» (tokens). */
export function miles(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${unDecimal(n / 1000)} k`;
  return `${unDecimal(n / 1_000_000)} M`;
}

// ── Pasos ────────────────────────────────────────────────────────────────────

/** El verbo en gerundio de lo que está haciendo (línea de actividad, § 4.3). */
export function gerundio(clase: ClasePaso): string {
  switch (clase) {
    case "leer":
      return "Leyendo";
    case "buscar":
      return "Buscando";
    case "editar":
      return "Editando";
    case "escribir":
      return "Creando";
    case "ejecutar":
      return "Ejecutando";
    case "web":
      return "Consultando";
    case "plan":
      return "Actualizando el plan";
    case "agente":
      return "Repartiendo el trabajo";
    default:
      return "Usando";
  }
}

/** El verbo en pasado de lo que hizo (rastro, § 4.2). */
export function participio(clase: ClasePaso): string {
  switch (clase) {
    case "leer":
      return "Leyó";
    case "buscar":
      return "Buscó";
    case "editar":
      return "Editó";
    case "escribir":
      return "Creó";
    case "ejecutar":
      return "Ejecutó";
    case "web":
      return "Consultó";
    case "plan":
      return "Actualizó el plan";
    case "agente":
      return "Repartió el trabajo";
    default:
      return "Usó";
  }
}

/** ¿El objeto es una ruta del vault (relativa)? Una ruta absoluta, una URL o un comando no. */
export function esRutaDelVault(objeto: string | undefined): objeto is string {
  if (!objeto) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(objeto)) return false; // URL
  if (/^([a-z]:[\\/]|[\\/])/i.test(objeto)) return false; // absoluta
  if (/\s-{1,2}\w|[|&;<>]/.test(objeto)) return false; // tiene pinta de comando
  return /\.[a-z0-9]{1,8}$/i.test(objeto);
}

/** ¿Es una nota (`.md`) del vault? Esas van como `[[enlace]]`. */
export function esNotaDelVault(objeto: string | undefined): objeto is string {
  return esRutaDelVault(objeto) && /\.md$/i.test(objeto);
}

/** El título de una nota por su ruta: el nombre sin carpeta ni `.md`. */
export function tituloDeRuta(ruta: string): string {
  const nombre = ruta.split(/[\\/]/).pop() ?? ruta;
  return nombre.replace(/\.md$/i, "");
}

/** El objeto de un paso como texto plano: una nota por su título, lo demás tal cual. */
export function objetoPlano(objeto: string | undefined): string {
  if (!objeto) return "";
  return esNotaDelVault(objeto) ? tituloDeRuta(objeto) : objeto;
}

// ── Estado y actividad, en palabras ──────────────────────────────────────────

/** «de 5 horas», «semanal», o el nombre que mande el servicio. */
export function nombreVentana(ventana: string): string {
  if (ventana === "cinco_horas") return "de 5 horas";
  if (ventana === "semana") return "semanal";
  return `de ${ventana.replace(/_/g, " ")}`;
}

/** ¿La sesión está ocupada (un turno en curso)? */
export function estaOcupada(estado: EstadoSesion): boolean {
  return (
    estado === "pensando" ||
    estado === "escribiendo" ||
    estado === "ejecutando" ||
    estado === "esperando_agentes" ||
    estado === "reintentando" ||
    estado === "esperando_permiso" ||
    estado === "esperando_respuesta" ||
    estado === "esperando_terminal"
  );
}

/**
 * La línea de actividad abreviada (§ 3.3): el verbo y su objeto, «Leyendo
 * Bandeja de entrada», «Ejecutando npm test», sin el agente, el detalle ni la
 * hora. Es la línea de estado de una sesión que trabaja (el panel de sesiones,
 * la barra de estado de Mycelium) y la de un subagente.
 */
export function fraseDeActividad(a: Pick<Actividad, "verbo" | "objeto" | "clase" | "hora">, ahora?: number): string {
  let frase = a.verbo;
  if (a.clase === "reintento" && a.hora) frase += ` a las ${horaLarga(a.hora)}`;
  if (a.clase === "limite" && a.hora) frase += ` · vuelve ${horaEnPalabras(a.hora, ahora)}`;
  if (a.objeto) {
    const obj = objetoPlano(a.objeto);
    frase += a.clase === "permiso" ? ` para ${obj}` : a.clase === "pregunta" || a.clase === "fondo" ? `: ${obj}` : ` ${obj}`;
  }
  return frase;
}

/**
 * La línea de actividad como una sola frase de texto plano (§ 4.3): la
 * abreviada (`fraseDeActividad`) más el agente y el detalle. Con `conHora`,
 * agrega «desde …»; con `conTiempo`, lo que lleva y si no hay novedades
 * (`tiempoDeActividad`, con `ahora`).
 */
export function textoActividad(a: Actividad, opciones: { conHora?: boolean; conTiempo?: boolean; ahora?: number } = {}): string {
  const partes: string[] = [fraseDeActividad(a, opciones.ahora)];
  if (opciones.conTiempo) {
    const t = tiempoDeActividad(a, opciones.ahora ?? Date.now());
    if (t.lleva) partes.push(t.lleva);
    if (t.sinNovedades) partes.push(t.sinNovedades);
  }
  if (a.agente) {
    const ob = a.agente.objeto ? ` ${objetoPlano(a.agente.objeto)}` : "";
    partes.push(`${a.agente.tipo} está ${a.agente.verbo.toLowerCase()}${ob}`);
  }
  if (a.detalle) partes.push(a.detalle);
  if (opciones.conHora && a.clase !== "conectando") {
    const quieta = a.clase === "quieta" || a.clase === "interrumpido" || a.clase === "terminada";
    partes.push(quieta ? horaCorta(a.desde) : `desde ${horaLarga(a.desde)}`);
  }
  return partes.join(" · ");
}

// ── Qué espera, y desde cuándo (`FUN-M-64`) ──────────────────────────────────

/**
 * Cuánto silencio, mientras algo trabaja, se dice «sin novedades hace X»: 3 min.
 *
 * Por qué 3: un paso de Claude (pensar y escribir una respuesta, una
 * herramienta) casi nunca pasa del minuto, y un comando en primer plano corta
 * a los 2 min salvo que Claude pida más (y un comando que corre no cuenta, ver
 * `tiempoDeActividad`). Los reintentos de la API mandan su propio evento. Tres
 * minutos sin nada ya no es el ritmo normal de un turno, y con menos se diría
 * en cada respuesta larga. No es una alarma: el tono no cambia.
 */
export const SIN_NOVEDADES_MS = 3 * 60_000;

const MINUTO_MS = 60_000;

/** El minuto de una hora, redondeado hacia arriba (`Actividad.novedad`). */
export const minutoArriba = (ts: number) => Math.ceil(ts / MINUTO_MS) * MINUTO_MS;

/** «4 min», «1 h 5 min»: lo que lleva algo, en minutos enteros; menos de un minuto, nada. */
export function cuantoLleva(desde: number, ahora: number): string | undefined {
  const min = Math.floor((ahora - desde) / MINUTO_MS);
  if (!(min >= 1)) return undefined;
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

/** Las actividades de alguien que trabaja: dicen lo que llevan y, en silencio, «sin novedades». */
const CLASES_TRABAJA = new Set(["pensando", "escribiendo", "paso", "agentes"]);
/**
 * Las que esperan algo que no es Claude: a la persona, o una tarea en segundo
 * plano (un subagente, `DEF-231`). Dicen desde cuándo esperan; no hay «sin
 * novedades»: no se espera que llegue nada.
 */
const CLASES_ESPERA = new Set(["permiso", "pregunta", "terminal", "fondo"]);

/** ¿Esta actividad dice cuánto lleva? (Hace falta el reloj por minuto mientras se ve.) */
export const actividadConTiempo = (clase: Actividad["clase"]) => !!clase && (CLASES_TRABAJA.has(clase) || CLASES_ESPERA.has(clase));

/**
 * Lo que lleva una actividad y si está sin novedades (`FUN-M-64`):
 *
 * - `lleva`: «4 min», desde que empezó (`desde`), en lo que trabaja y en lo
 *   que espera a la persona (tu permiso, tu respuesta, la terminal). Lo demás
 *   (un reintento, un límite) ya dice su hora; la quietud, «hace X».
 * - `sinNovedades`: «sin novedades hace 6 min», si trabaja y no llega ningún
 *   evento hace `SIN_NOVEDADES_MS`. El silencio cuenta desde `novedad` o, sin
 *   ella (nada llegó desde que empezó), desde `desde`: en ese caso lo que
 *   lleva y el silencio son lo mismo y se dice solo «sin novedades».
 * - Un comando que corre no manda nada hasta terminar: no está «sin
 *   novedades», está ejecutándose, y lo que lleva ya lo dice.
 */
export function tiempoDeActividad(
  a: Pick<Actividad, "clase" | "desde" | "clasePaso" | "novedad">,
  ahora: number,
): { lleva?: string; sinNovedades?: string } {
  if (!actividadConTiempo(a.clase)) return {};
  const lleva = cuantoLleva(a.desde, ahora);
  if (!CLASES_TRABAJA.has(a.clase!)) return { lleva };
  const ultima = a.novedad ?? a.desde;
  if (ahora - ultima < SIN_NOVEDADES_MS) return { lleva };
  if (a.novedad === undefined && a.clase === "paso" && a.clasePaso === "ejecutar") return { lleva };
  const sinNovedades = `sin novedades ${haceCuanto(ultima, ahora)}`;
  return a.novedad === undefined ? { sinNovedades } : { lleva, sinNovedades };
}

/**
 * La frase abreviada con lo que lleva (`FUN-M-64`): «Ejecutando npm test ·
 * 4 min», «Esperando tu permiso para git commit · 2 min», «Esperando a 2
 * agentes · 12 min · sin novedades hace 4 min». Es la línea de estado de una
 * sesión (el panel de sesiones) y la de un subagente.
 */
export function fraseConTiempo(a: Pick<Actividad, "verbo" | "objeto" | "clase" | "hora" | "desde" | "clasePaso" | "novedad">, ahora: number): string {
  const t = tiempoDeActividad(a, ahora);
  return [fraseDeActividad(a, ahora), t.lleva, t.sinNovedades].filter(Boolean).join(" · ");
}

/**
 * Las tareas en segundo plano en pocas palabras (`FUN-M-64`): «1 comando en
 * segundo plano», «2 monitores en segundo plano», «3 tareas en segundo plano»
 * (si son de varias clases). Sin ninguna, `undefined`.
 */
export function textoTareasFondo(tareas: readonly Pick<TareaFondo, "clase">[] | undefined): string | undefined {
  if (!tareas?.length) return undefined;
  const n = tareas.length;
  const clase = tareas.every((t) => t.clase === tareas[0].clase) ? tareas[0].clase : "otra";
  const nombre = clase === "comando" ? (n === 1 ? "comando" : "comandos") : clase === "monitor" ? (n === 1 ? "monitor" : "monitores") : n === 1 ? "tarea" : "tareas";
  return `${n} ${nombre} en segundo plano`;
}

// ── El modo de permisos (`FUN-S-52`) ──────────────────────────────────────────

/** Los modos que la pestaña ofrece cambiar, en el orden del ciclo de Shift+Tab. */
export type ModoCambiable = "default" | "acceptEdits" | "plan" | "auto";

/** Los modos del selector, con su nombre y lo que hacen. */
export const MODOS_PERMISOS: readonly { id: ModoCambiable; nombre: string; descripcion: string }[] = [
  { id: "default", nombre: "Normal", descripcion: "Pide permiso para editar y para los comandos" },
  { id: "acceptEdits", nombre: "Aceptar ediciones", descripcion: "Edita archivos sin preguntar; los comandos sí preguntan" },
  { id: "plan", nombre: "Plan", descripcion: "Investiga y propone un plan; no edita ni corre nada" },
  { id: "auto", nombre: "Auto", descripcion: "Un clasificador decide cada permiso, si tu cuenta lo tiene" },
];

/** El nombre de un modo de permisos («Plan», «Aceptar ediciones»); uno desconocido, tal cual. */
export function nombreModoPermisos(modo: string): string {
  if (modo === "bypassPermissions") return "Omitir permisos";
  if (modo === "dontAsk") return "No preguntar";
  return MODOS_PERMISOS.find((m) => m.id === modo)?.nombre ?? modo;
}
