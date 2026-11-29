/**
 * Los modelos que ofrece el selector cuando el adaptador no manda su lista
 * (`FUN-XL-06`, spec § 4.6). Lo ideal es la lista del servicio (`modelo.disponibles`
 * del protocolo); esta es la de respaldo y **hay que mantenerla a mano**.
 *
 * Los `id` son los alias que entiende `/model` en Claude Code: así no quedan
 * atados a una versión concreta.
 */
import type { ModeloDisponible } from "./protocolo";

export const MODELOS_CONOCIDOS: readonly ModeloDisponible[] = [
  { id: "opus", nombre: "Opus", descripcion: "El más capaz, para trabajo largo" },
  { id: "sonnet", nombre: "Sonnet", descripcion: "Equilibrado entre calidad y velocidad" },
  { id: "haiku", nombre: "Haiku", descripcion: "El más rápido y económico" },
];

/** ¿Este modelo (por id o nombre) es el actual? «Opus 4.5» coincide con `opus`. */
export function esModeloActual(m: ModeloDisponible, actual: string | undefined): boolean {
  if (!actual) return false;
  const a = actual.toLowerCase();
  return a === m.id.toLowerCase() || a === m.nombre.toLowerCase() || a.startsWith(`${m.nombre.toLowerCase()} `) || a.includes(m.id.toLowerCase());
}
