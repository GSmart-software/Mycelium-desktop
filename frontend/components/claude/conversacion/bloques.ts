/**
 * Cómo se parte la conversación en bloques para dibujarla (`FUN-XL-06`), sin
 * React: lo usa `Hilo.tsx` y lo prueba `scripts/test-sesion-reductor.mjs`.
 *
 * Lo importante es la **identidad**: un delta de texto cambia un solo globo, y
 * solo el bloque de ese turno debe cambiar. Los demás conservan el objeto del
 * cálculo anterior y `turnoIgual` le dice al `memo` de cada turno que no hace
 * falta volver a dibujarlo (antes se dibujaban todos los turnos por delta).
 */
import type { Elemento, VistaSesion } from "@/lib/ia/sesion/modelo";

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
  if (el.tipo === "pasos") return pasos[el.pasos[0]]?.inicio ?? Date.now();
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
    const deTurno = el.tipo === "ia" || el.tipo === "pasos" || el.tipo === "permiso";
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
  for (const el of b.bloque.elementos) {
    if (el.tipo === "pasos") {
      for (const id of el.pasos) {
        const p = vb.pasos[id];
        if (va.pasos[id] !== p) return false;
        for (const ag of p?.agentes ?? []) if (va.agentes[ag] !== vb.agentes[ag]) return false;
        if (va.reintento !== vb.reintento && (va.reintento?.paso === id || vb.reintento?.paso === id)) return false;
      }
    } else if (el.tipo === "permiso" && el.estado === "pendiente") {
      if (va.permisosPendientes !== vb.permisosPendientes) return false;
      if (el.agente && va.agentes[el.agente] !== vb.agentes[el.agente]) return false;
    }
  }
  return true;
}
