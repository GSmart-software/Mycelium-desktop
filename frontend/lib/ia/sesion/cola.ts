/**
 * La cola de Mycelium (`FUN-XL-06`, spec § 4.9), lo puro: qué sale y cuándo, y
 * cómo se reordena. El store (`panelClaudeStore`) la guarda por sesión, aparte
 * de la vista, y hace los efectos. Sin efectos (lo prueba
 * `scripts/test-sesion-reductor.mjs`).
 */
import type { MensajeEnCola, VistaSesion } from "./modelo";

/** Si queda algo por salir (lo que «No se envió» ya no cuenta). */
export function hayEnCola(cola: readonly MensajeEnCola[]): boolean {
  return cola.some((m) => !m.noEnviado);
}

/**
 * Qué hacer con la cola tras un cambio de la sesión:
 *
 * - `enviar`: la sesión quedó quieta y puede escribir; sale el primero.
 * - `no_enviados`: la sesión terminó con mensajes por salir; quedan con «No se envió».
 * - `null`: nada.
 */
export function queSale(
  v: Pick<VistaSesion, "estado" | "capacidades">,
  cola: readonly MensajeEnCola[],
): { tipo: "enviar"; mensaje: MensajeEnCola } | { tipo: "no_enviados" } | null {
  if (v.estado === "terminada") return hayEnCola(cola) ? { tipo: "no_enviados" } : null;
  if (v.estado !== "quieta" || !v.capacidades.includes("escribir")) return null;
  const mensaje = cola.find((m) => !m.noEnviado);
  return mensaje ? { tipo: "enviar", mensaje } : null;
}

/** Sube (`-1`) o baja (`1`) un mensaje; la misma cola si no se puede. */
export function moverEnCola<T extends { id: string }>(cola: readonly T[], id: string, delta: -1 | 1): readonly T[] {
  const i = cola.findIndex((m) => m.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= cola.length) return cola;
  const copia = cola.slice();
  [copia[i], copia[j]] = [copia[j], copia[i]];
  return copia;
}
