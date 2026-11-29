/**
 * Los archivos que nombra el registro de actividad de la IA, como enlaces
 * (`DEF-219`): en «Actividad de la IA», la nota o el archivo de cada entrada
 * se abre con un clic, como un `[[enlace]]`.
 *
 * Puro y sin stores, para probarlo con `scripts/test-actividad-enlaces.mjs`:
 * - **qué archivo** nombra una entrada (`archivoDeEntrada`);
 * - **dónde está hoy**, siguiendo los renombres y los movimientos que el propio
 *   registro anotó después —y sus Deshacer— (`rutaVigente`);
 * - **qué tramo del efecto** es su nombre, para dibujarlo como enlace
 *   (`partirEfecto`).
 *
 * El id es el de la pestaña: el de la nota (su ruta relativa) o
 * `archivo:<ruta>` para un archivo que se abre en el visor.
 */
import type { Entrada } from "@/lib/actividadIa";

const PREFIJO_ARCHIVO = "archivo:";

/**
 * El archivo que nombra la entrada, como id de pestaña, o `null` si no nombra
 * ninguno (el calendario, el grafo, una carpeta, la Bandeja personal). Lo que
 * abrió, renombró, movió, restauró o reservó lo dice su objetivo; lo que mandó a
 * la papelera, su Deshacer (el objetivo es la papelera).
 */
export function archivoDeEntrada(e: Pick<Entrada, "objetivo" | "deshacer">): string | null {
  if (e.objetivo?.tipo === "nota" && e.objetivo.ruta !== "") return e.objetivo.ruta;
  const d = e.deshacer;
  if (d && d.tipo === "archivo_restaurar" && d.clase === "nota" && d.ruta !== "") return d.ruta;
  return null;
}

/** Un cambio de ruta: `de` pasó a llamarse `a` (si es carpeta, también lo de adentro). */
type Traslado = { de: string; a: string; carpeta: boolean };

/** El cambio de ruta que hizo una entrada, leído de su Deshacer. */
function trasladoDe(e: Entrada): Traslado | null {
  const d = e.deshacer;
  if (!d) return null;
  if (d.tipo === "archivo_renombrar" || d.tipo === "archivo_mover") {
    return { de: d.rutaAntes, a: d.ruta, carpeta: d.clase === "carpeta" };
  }
  if (d.tipo === "archivo_reparar_renombre") return { de: d.rutaAntes, a: d.ruta, carpeta: false };
  return null;
}

function aplicar(ruta: string, t: Traslado): string {
  if (ruta === t.de) return t.a;
  if (t.carpeta && ruta.startsWith(`${t.de}/`)) return t.a + ruta.slice(t.de.length);
  return ruta;
}

/**
 * Dónde está hoy lo que nombró la entrada `desdeId`: se siguen, en orden, los
 * renombres y movimientos registrados **después** de ella (de la nota o de una
 * carpeta que la contiene), y los Deshacer de esos cambios, que la devuelven a
 * su ruta de antes. `entradas`, en el orden del archivo (la más vieja primero).
 * Lo que se renombró por fuera del registro no se puede saber: queda la ruta
 * que se conoce, y el panel la muestra como «ya no existe».
 */
export function rutaVigente(id: string, entradas: readonly Entrada[], desdeId: string): string {
  const esArchivo = id.startsWith(PREFIJO_ARCHIVO);
  let ruta = esArchivo ? id.slice(PREFIJO_ARCHIVO.length) : id;
  const inicio = entradas.findIndex((e) => e.id === desdeId);
  if (inicio < 0) return id;
  const porId = new Map(entradas.map((e) => [e.id, e]));
  for (let i = inicio + 1; i < entradas.length; i++) {
    const e = entradas[i];
    if (e.resultado !== "hecho") continue;
    if (e.op === "deshacer") {
      const original = e.ref ? porId.get(e.ref) : undefined;
      const t = original && original.resultado === "hecho" ? trasladoDe(original) : null;
      // Deshacer un traslado es el traslado al revés.
      if (t) ruta = aplicar(ruta, { de: t.a, a: t.de, carpeta: t.carpeta });
      continue;
    }
    const t = trasladoDe(e);
    if (t) ruta = aplicar(ruta, t);
  }
  return esArchivo ? PREFIJO_ARCHIVO + ruta : ruta;
}

/**
 * Si el archivo sigue en el vault: una nota, entre las notas (por su id); un
 * archivo del visor, entre los otros archivos (por su ruta).
 */
export function existe(id: string, notas: ReadonlySet<string>, otros: ReadonlySet<string>): boolean {
  return id.startsWith(PREFIJO_ARCHIVO) ? otros.has(id.slice(PREFIJO_ARCHIVO.length)) : notas.has(id);
}

/** Los nombres con que el efecto puede nombrar el archivo: la ruta, el nombre con y sin extensión. */
export function nombresDe(id: string): string[] {
  const ruta = id.startsWith(PREFIJO_ARCHIVO) ? id.slice(PREFIJO_ARCHIVO.length) : id;
  const nombre = ruta.slice(ruta.lastIndexOf("/") + 1);
  const punto = nombre.lastIndexOf(".");
  const sinExtension = punto > 0 ? nombre.slice(0, punto) : nombre;
  return [...new Set([sinExtension, nombre, ruta].filter((n) => n !== ""))];
}

/** El efecto partido alrededor del nombre del archivo: `antes «nombre» despues`. */
export type EfectoPartido = { antes: string; nombre: string; despues: string };

/**
 * El primer «…» del efecto que nombra el archivo (por su nombre, con o sin
 * extensión, o por su ruta), para dibujarlo como enlace. El primero y no el
 * último: «Mandé «Nota» a la papelera … (id «Carpeta/Nota.md»)» enlaza el
 * nombre, y en «Renombré «A» a «B»» la ruta conocida ya es la de «B», así que
 * «A» no coincide. `null` si ningún tramo lo nombra.
 */
export function partirEfecto(efecto: string, id: string): EfectoPartido | null {
  const nombres = new Set(nombresDe(id));
  const re = /«([^«»]+)»/g;
  for (let m = re.exec(efecto); m !== null; m = re.exec(efecto)) {
    if (!nombres.has(m[1])) continue;
    return {
      antes: efecto.slice(0, m.index + 1),
      nombre: m[1],
      despues: efecto.slice(m.index + m[0].length - 1),
    };
  }
  return null;
}

/** El texto del enlace cuando el efecto no lo nombra: el nombre sin extensión de una nota, el archivo entero si no. */
export function textoDeEnlace(id: string): string {
  const esArchivo = id.startsWith(PREFIJO_ARCHIVO);
  const ruta = esArchivo ? id.slice(PREFIJO_ARCHIVO.length) : id;
  const nombre = ruta.slice(ruta.lastIndexOf("/") + 1);
  const punto = nombre.lastIndexOf(".");
  return esArchivo || punto <= 0 ? nombre : nombre.slice(0, punto);
}
