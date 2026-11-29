/**
 * Colores de los nodos del grafo por grupo (`DEF-217`).
 *
 * Antes, cada letra escrita en la consulta de un grupo guardaba la preferencia,
 * recalculaba el color de TODOS los nodos (con `folderPath` reconstruyendo el
 * mapa de carpetas por nodo y por grupo) y entregaba un `Map` nuevo al grafo,
 * que repintaba su capa estática entera: aristas, discos y nombres. Este módulo
 * reúne la parte pura de la corrección, para poder probarla sin el lienzo:
 *
 * - `colorearNodos`: el mismo criterio de siempre (gana el primer grupo que
 *   coincide), con la ruta de cada nodo calculada una sola vez.
 * - `cambiosDeColor` / `mismosColores`: qué nodos cambiaron de color, para que
 *   el grafo repinte solo esos discos (o nada, si el resultado no cambió).
 * - `crearDiferido`: el debounce del campo de la consulta.
 *
 * Sin imports a propósito: el test lo transpila y lo importa suelto.
 */

export type TipoRegla = "path" | "tag" | "name";
export type GrupoColor = { id: string; type: TipoRegla; value: string; color: string; enabled?: boolean };
/** Lo que el coloreado necesita saber de un nodo. */
export type NodoColoreable = { id: string; titulo: string; tags?: string[] };

/**
 * Normaliza una ruta para comparar reglas: minúsculas y separador `/` sin
 * espacios. `folderPath` usa " / " como separador visual, así que sin esto las
 * reglas de ruta no detectaban subcarpetas (p. ej. "proyectos / sub").
 */
export const normPath = (s: string) =>
  s.toLowerCase().trim().replace(/\s*\/\s*/g, "/").replace(/\/+$/, "");

/**
 * Color de cada nodo según los grupos (gana el primero que coincide), o
 * `undefined` si no hay ningún grupo activo con consulta. `rutaDe(id)` devuelve
 * la ruta YA normalizada de la carpeta del nodo (`normPath`); se pide solo si
 * algún grupo es de ruta, y una vez por nodo.
 */
export function colorearNodos(
  nodos: readonly NodoColoreable[],
  grupos: readonly GrupoColor[],
  rutaDe: (id: string) => string,
): Map<string, string> | undefined {
  const activos = grupos
    .filter((g) => g.value.trim() && g.enabled !== false)
    .map((g) => ({
      type: g.type,
      color: g.color,
      // El valor se normaliza una vez por grupo, no una vez por nodo.
      v: g.type === "path" ? normPath(g.value) : g.value.trim().toLowerCase(),
    }));
  if (activos.length === 0) return undefined;
  const conRuta = activos.some((g) => g.type === "path");
  const m = new Map<string, string>();
  for (const node of nodos) {
    let titulo: string | null = null;
    let ruta: string | null = null;
    for (const g of activos) {
      let match = false;
      if (g.type === "name") {
        titulo ??= node.titulo.toLowerCase();
        match = titulo.includes(g.v);
      } else if (g.type === "tag") {
        match = (node.tags ?? []).some((t) => t.toLowerCase() === g.v);
      } else if (conRuta) {
        ruta ??= rutaDe(node.id);
        match = ruta.includes(g.v);
      }
      if (match) {
        m.set(node.id, g.color);
        break;
      }
    }
  }
  return m;
}

/**
 * Ids de los nodos cuyo color cambió entre dos coloreados (`undefined` = sin
 * grupos: ningún nodo tiene color propio).
 */
export function cambiosDeColor(
  antes: ReadonlyMap<string, string> | undefined,
  ahora: ReadonlyMap<string, string> | undefined,
): string[] {
  const cambios: string[] = [];
  if (antes === ahora) return cambios;
  if (ahora) for (const [id, color] of ahora) if (antes?.get(id) !== color) cambios.push(id);
  if (antes) for (const id of antes.keys()) if (!ahora?.has(id)) cambios.push(id);
  return cambios;
}

/** ¿Los dos coloreados pintan igual? (`undefined` y un mapa vacío, también). */
export function mismosColores(
  a: ReadonlyMap<string, string> | undefined,
  b: ReadonlyMap<string, string> | undefined,
): boolean {
  if (a === b) return true;
  if ((a?.size ?? 0) !== (b?.size ?? 0)) return false;
  return cambiosDeColor(a, b).length === 0;
}

/**
 * Tiempo que espera el campo de la consulta tras la última tecla antes de
 * aplicar el valor (`DEF-217`). Enter o salir del campo lo aplican ya.
 */
export const ESPERA_CONSULTA_MS = 280;

/** Un llamado diferido: `programar` reinicia la espera, `ya` lo adelanta. */
export type Diferido<T> = {
  /** Agenda `fn(valor)` para dentro de `ms`, descartando lo agendado antes. */
  programar: (valor: T) => void;
  /** Si hay algo agendado, lo ejecuta ahora. */
  ya: () => void;
  /** Descarta lo agendado sin ejecutarlo. */
  cancelar: () => void;
  /** ¿Hay algo agendado? */
  pendiente: () => boolean;
};

/**
 * Debounce con salida inmediata. Los relojes se inyectan para poder probarlo
 * sin esperar de verdad.
 */
export function crearDiferido<T>(
  fn: (valor: T) => void,
  ms: number,
  reloj: {
    poner: (cb: () => void, ms: number) => unknown;
    quitar: (h: unknown) => void;
  } = {
    poner: (cb, t) => setTimeout(cb, t),
    quitar: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  },
): Diferido<T> {
  let h: unknown = null;
  let valor: T | undefined;
  let hay = false;
  const correr = () => {
    if (!hay) return;
    hay = false;
    if (h !== null) reloj.quitar(h);
    h = null;
    fn(valor as T);
  };
  return {
    programar(v) {
      valor = v;
      hay = true;
      if (h !== null) reloj.quitar(h);
      h = reloj.poner(correr, ms);
    },
    ya: correr,
    cancelar() {
      hay = false;
      if (h !== null) reloj.quitar(h);
      h = null;
    },
    pendiente: () => hay,
  };
}
