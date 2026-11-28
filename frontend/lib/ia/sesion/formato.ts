/**
 * Formatos de la conversación con la IA (`FUN-XL-06`): horas, duraciones,
 * verbos de los pasos y la frase de la línea de actividad. Puro y sin
 * dependencias: lo usan el reductor, la pestaña, el panel izquierdo, la barra de
 * estado y el test del reductor.
 *
 * Las horas son **locales** (las del reloj del usuario) y se escriben con
 * números, sin `Intl`, para que se lean igual en cualquier configuración.
 */
import type { ClasePaso } from "./protocolo";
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

/** La fecha local `AAAA-MM-DD` de un instante. */
export function fechaLocal(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}

const DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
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
  return `el ${DIAS[new Date(ts).getDay()]} ${horaCorta(ts)}`;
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

/** «41,2 k». */
export function miles(n: number): string {
  if (n < 1000) return String(n);
  return `${(n / 1000).toFixed(1).replace(".", ",").replace(",0", "")} k`;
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

/** El estado de la sesión dicho con palabras (§ 7 y § 9) y su tono. */
export function estadoEnPalabras(
  estado: EstadoSesion,
  limite?: { ventana: string },
): { texto: string; tono: "normal" | "trabaja" | "aviso" | "error" | "quieta" } {
  switch (estado) {
    case "sin_conexion":
      return { texto: "Conectando", tono: "quieta" };
    case "arrancando":
      return { texto: "Arrancando", tono: "quieta" };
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
      return { texto: `Límite ${nombreVentana(limite?.ventana ?? "cinco_horas")} alcanzado`, tono: "error" };
    case "terminada":
      return { texto: "Terminada", tono: "quieta" };
  }
}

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
    estado === "esperando_terminal"
  );
}

/**
 * La línea de actividad como una sola frase de texto plano (§ 4.3): la misma
 * que se reusa, abreviada, en la línea de estado de la sesión, el `title` de la
 * pestaña y la barra de estado de Mycelium. Con `conHora`, agrega «desde …».
 */
export function textoActividad(a: Actividad, opciones: { conHora?: boolean; ahora?: number } = {}): string {
  const partes: string[] = [];
  let principal = a.verbo;
  if (a.clase === "reintento" && a.hora) principal += ` a las ${horaLarga(a.hora)}`;
  if (a.clase === "limite" && a.hora) principal += ` · vuelve ${horaEnPalabras(a.hora, opciones.ahora)}`;
  if (a.objeto) {
    const obj = objetoPlano(a.objeto);
    principal += a.clase === "permiso" ? ` para ${obj}` : ` ${obj}`;
  }
  partes.push(principal);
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
