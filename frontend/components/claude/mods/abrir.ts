/**
 * Con qué comando se vuelve a abrir el panel de un mod (`FUN-XL-06`, spec
 * § 10.1). En la terminal oculta solo se dibuja el panel que está a la vista, y
 * un panel de otro mod solo se abre con **su comando**: no hay API para abrirlo
 * desde fuera. Puro, para la prueba.
 */
import type { ComandoDisponible } from "@/lib/ia/sesion/protocolo";
import type { PanelMod } from "@/lib/ia/sesion/modelo";

export type ComoAbrir =
  /** Un comando claro: el que lo abrió (si el adaptador lo vio) o el único del mod. */
  | { tipo: "comando"; nombre: string; argumentos?: string }
  /** Varios comandos del mod y ninguno visto: se nombran para que la persona elija. */
  | { tipo: "varios"; nombres: string[] }
  /** El mod no tiene comandos: solo desde la terminal cruda. */
  | { tipo: "ninguno" };

/** Los comandos `/` de un mod, por el mod que los agregó. */
export function comandosDelMod(comandos: readonly ComandoDisponible[], mod: string): ComandoDisponible[] {
  return comandos.filter((c) => c.origen === "plugin" && c.mod === mod);
}

export function comoAbrir(panel: Pick<PanelMod, "mod" | "comando">, comandos: readonly ComandoDisponible[]): ComoAbrir {
  if (panel.comando) return { tipo: "comando", ...panel.comando };
  const propios = comandosDelMod(comandos, panel.mod);
  if (propios.length === 1) return { tipo: "comando", nombre: propios[0].nombre };
  // Con varios no se adivina: un comando sin sus argumentos puede hacer otra cosa.
  if (propios.length > 1) return { tipo: "varios", nombres: propios.map((c) => c.nombre) };
  return { tipo: "ninguno" };
}

/** El comando como se escribe: «/progreso tablero». */
export function textoComando(nombre: string, argumentos?: string): string {
  return `/${nombre}${argumentos ? ` ${argumentos}` : ""}`;
}
