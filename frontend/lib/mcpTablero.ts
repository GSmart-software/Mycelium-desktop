/**
 * `mycelium_tablero` del MCP de control (`FUN-XL-06`, spec § 5): la IA anota,
 * decide, fija «para mirar», deja pendientes, propone llevar algo al vault y lee
 * el tablero de **su** sesión del panel de Claude. El servidor manda
 * `{ op: "tablero", args: { sesion, accion, ... } }`; `sesion` es el id de la
 * sesión del panel (la variable `MYCELIUM_PANEL_SESION` que hereda el MCP).
 *
 * Las reglas (quién fija y desfija qué, qué se valida) están en
 * `lib/ia/sesion/tableroLogica.ts`; el estado y la persistencia, en
 * `stores/tableroStore.ts`. No va al registro de actividad: no cambia el vault,
 * y lo que la IA anota ya se ve en el tablero y como paso en la conversación.
 * Lo llama `lib/mcpControl.ts`.
 */
import type { Atendido } from "@/lib/actividadIa";
import { accionDeArgs, ErrorTablero, idSesionValido } from "@/lib/ia/sesion/tableroLogica";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import { useTablero } from "@/stores/tableroStore";

export { ErrorTablero as FalloTablero };

export async function tablero(args: Record<string, unknown>): Promise<Atendido> {
  const sesion = args.sesion;
  if (!idSesionValido(sesion)) {
    throw new ErrorTablero(
      "SIN_SESION",
      "mycelium_tablero solo funciona desde una sesión del panel de Claude de Mycelium: esta no tiene id de sesión del panel.",
    );
  }
  const accion = accionDeArgs(args);
  const titulo = usePanelClaude.getState().sesiones[sesion]?.titulo;
  const resultado = await useTablero.getState().aplicarIa(sesion, accion, titulo);
  return { resultado, sinRegistro: true };
}
