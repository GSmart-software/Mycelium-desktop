/**
 * Cómo se parte la conversación en bloques para dibujarla (`FUN-XL-06`), sin
 * React: lo usa `Hilo.tsx` y lo prueba `scripts/test-sesion-reductor.mjs`.
 *
 * Lo importante es la **identidad**: un delta de texto cambia un solo globo, y
 * solo el bloque de ese turno debe cambiar. Los demás conservan el objeto del
 * cálculo anterior y `turnoIgual` le dice al `memo` de cada turno que no hace
 * falta volver a dibujarlo (antes se dibujaban todos los turnos por delta).
 */
import { pasoDe, type Elemento, type VistaSesion } from "@/lib/ia/sesion/modelo";

export type Bloque =
  | { tipo: "turno"; id: string; turno: string; elementos: Elemento[]; ts: number }
  | { tipo: "suelto"; el: Elemento };

export const claveDe = (b: Bloque) => (b.tipo === "turno" ? b.id : b.el.id);

/**
 * La hora de un elemento. Un rastro no tiene la suya: es la de su primer paso
 * (sin esto, un turno que empieza con pasos decía «Claude · 21:00», la hora 0).
 */
function horaDe(el: Elemento, pasos: VistaSesion["pasos"]): number {
  if ("ts" in el) return el.ts;
  if (el.tipo === "pasos") return pasoDe(pasos, el.pasos[0])?.inicio ?? Date.now();
  return Date.now();
}

/**
 * El último bloque armado para cada elemento que abre uno (su primer elemento).
 * Débil: cuando la vista suelta el elemento, el bloque se va con él.
 */
const armados = new WeakMap<Elemento, Bloque>();

/**
 * Junta los elementos seguidos de un mismo turno de la IA en una hifa. Un
 * bloque que queda igual que la última vez que se armó (mismos elementos,
 * misma hora) se devuelve con el objeto de esa vez.
 */
export function enBloques(elementos: readonly Elemento[], pasos: VistaSesion["pasos"]): Bloque[] {
  const bloques: Bloque[] = [];
  for (const el of elementos) {
    const deTurno = el.tipo === "ia" || el.tipo === "pasos" || el.tipo === "permiso" || el.tipo === "pregunta";
    if (!deTurno) {
      bloques.push({ tipo: "suelto", el });
      continue;
    }
    const ultimo = bloques[bloques.length - 1];
    if (ultimo?.tipo === "turno" && ultimo.turno === el.turno) ultimo.elementos.push(el);
    else bloques.push({ tipo: "turno", id: `h:${el.id}`, turno: el.turno, elementos: [el], ts: horaDe(el, pasos) });
  }
  return bloques.map((b) => {
    const primero = b.tipo === "suelto" ? b.el : b.elementos[0];
    const p = armados.get(primero);
    if (p && mismoBloque(p, b)) return p;
    armados.set(primero, b);
    return b;
  });
}

function mismoBloque(p: Bloque, b: Bloque): boolean {
  if (b.tipo === "suelto") return p.tipo === "suelto" && p.el === b.el;
  return (
    p.tipo === "turno" &&
    p.id === b.id &&
    p.ts === b.ts &&
    p.elementos.length === b.elementos.length &&
    p.elementos.every((e, i) => e === b.elementos[i])
  );
}

/** Lo que un turno lee de la vista y del contexto del rastro (ver `Hilo.tsx`). */
export type PropsTurnoComparables = {
  bloque: Extract<Bloque, { tipo: "turno" }>;
  vista: VistaSesion;
  ctx: {
    abrir: unknown;
    onAbrirAgente?: unknown;
    onEnviarAviso?: unknown;
    primerasEdiciones: ReadonlySet<string>;
  };
  acciones: unknown;
  clase: string;
  sub?: unknown;
};

/**
 * El comparador del `memo` de un turno: igual si su bloque es el mismo y no
 * cambió nada de la vista que el turno muestra (sus pasos, los agentes de esos
 * pasos, el reintento si es suyo, la cola de permisos si tiene uno pendiente).
 *
 * Los pasos y los agentes se comparan por la versión de cada rastro del bloque
 * (`versionesRastro`, que el reductor sube cuando cambia uno de ellos): un
 * número por rastro, no un recorrido de sus pasos. Sin versiones en alguna de
 * las dos vistas (la de un subagente armada con su conversación en vivo), paso
 * por paso.
 */
export function turnoIgual(a: PropsTurnoComparables, b: PropsTurnoComparables): boolean {
  if (a.bloque !== b.bloque || a.clase !== b.clase || a.sub !== b.sub || a.acciones !== b.acciones) return false;
  if (
    a.ctx.abrir !== b.ctx.abrir ||
    a.ctx.onAbrirAgente !== b.ctx.onAbrirAgente ||
    a.ctx.onEnviarAviso !== b.ctx.onEnviarAviso ||
    a.ctx.primerasEdiciones !== b.ctx.primerasEdiciones
  )
    return false;
  const va = a.vista;
  const vb = b.vista;
  if (va === vb) return true;
  if (va.id !== vb.id || va.capacidades !== vb.capacidades) return false;
  const conVersiones = va.versionesRastro !== undefined && vb.versionesRastro !== undefined;
  const reintento = va.reintento !== vb.reintento;
  for (const el of b.bloque.elementos) {
    if (el.tipo === "pasos") {
      if (reintento && el.pasos.some((id) => va.reintento?.paso === id || vb.reintento?.paso === id)) return false;
      if (conVersiones) {
        if (va.versionesRastro![el.id] !== vb.versionesRastro![el.id]) return false;
        continue;
      }
      for (const id of el.pasos) {
        const p = pasoDe(vb.pasos, id);
        if (pasoDe(va.pasos, id) !== p) return false;
        for (const ag of p?.agentes ?? []) if (va.agentes[ag] !== vb.agentes[ag]) return false;
      }
    } else if (el.tipo === "permiso" && el.estado === "pendiente") {
      if (va.permisosPendientes !== vb.permisosPendientes) return false;
      if (el.agente && va.agentes[el.agente] !== vb.agentes[el.agente]) return false;
    } else if (el.tipo === "pregunta" && el.estado === "pendiente") {
      // «1 de 2» y si se puede responder: cambian con las demás pendientes y la capacidad.
      if (va.preguntasPendientes !== vb.preguntasPendientes) return false;
      if (el.agente && va.agentes[el.agente] !== vb.agentes[el.agente]) return false;
    }
  }
  return true;
}

/** Lo ya calculado de `clavesDeEdiciones`, por rastro (el mismo elemento, con la misma versión). */
export type CacheEdiciones = Map<string, { el: Elemento; version: number; id: string | null }>;

/**
 * Las ediciones que van desplegadas por defecto: la primera de cada turno
 * (editar o escribir, con diferencia). Como texto, para que los mismos ids den
 * el mismo conjunto y no rompan el `memo` de los turnos.
 *
 * Un rastro que sigue siendo el mismo elemento con la misma versión
 * (`versionesRastro`) sale de `cache` sin mirar sus pasos: lo de un turno
 * cerrado se calcula una vez.
 */
export function clavesDeEdiciones(
  elementos: readonly Elemento[],
  pasos: VistaSesion["pasos"],
  versiones: VistaSesion["versionesRastro"],
  cache: CacheEdiciones,
): string {
  const vistos = new Set<string>();
  const ids: string[] = [];
  for (const el of elementos) {
    if (el.tipo !== "pasos" || vistos.has(el.turno)) continue;
    const version = versiones?.[el.id] ?? 0;
    const previo = versiones ? cache.get(el.id) : undefined;
    let id: string | null;
    if (previo && previo.el === el && previo.version === version) id = previo.id;
    else {
      id = null;
      for (const pid of el.pasos) {
        const p = pasoDe(pasos, pid);
        if (p && (p.clase === "editar" || p.clase === "escribir") && p.diferencia) {
          id = pid;
          break;
        }
      }
      if (versiones) cache.set(el.id, { el, version, id });
    }
    if (id) {
      ids.push(id);
      vistos.add(el.turno);
    }
  }
  return ids.join("\n");
}
