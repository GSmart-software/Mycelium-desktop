/**
 * `mycelium_tablero` del MCP de control (`FUN-XL-06`, spec § 5): la IA anota,
 * decide, fija «para mirar», deja pendientes, propone llevar algo al vault, deja
 * decisiones para el usuario («Por decidir») y lee
 * el tablero de **su** sesión del panel de Claude. El servidor manda
 * `{ op: "tablero", args: { sesion, accion, ... } }`; `sesion` es el id de la
 * sesión del panel (la variable `MYCELIUM_PANEL_SESION` que hereda el MCP).
 *
 * **Solo el tablero de su sesión**: la sesión del panel de la conexión que
 * pide (`panel`, la que el servidor MCP anunció con sus datos de sesión y
 * registró `mcpControl`) manda. Un pedido con otra `sesion` se rechaza, y una
 * conexión sin sesión de panel (un Claude de la terminal) no toca ningún tablero.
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

export async function tablero(args: Record<string, unknown>, panel: string | null): Promise<Atendido> {
  if (!idSesionValido(panel)) {
    throw new ErrorTablero(
      "SIN_SESION",
      "mycelium_tablero solo funciona desde una sesión del panel de Claude de Mycelium: esta no tiene id de sesión del panel.",
    );
  }
  if (args.sesion !== panel) {
    throw new ErrorTablero("SESION_AJENA", "mycelium_tablero solo escribe y lee el tablero de la sesión del panel de esta conexión.");
  }
  const sesion = panel;
  const accion = accionDeArgs(args);
  const vista = usePanelClaude.getState().sesiones[sesion];
  const titulo = vista?.titulo;
  // «Por decidir»: el globo donde la planteó es el último de Claude en este turno
  // (la pregunta suele estar escrita justo antes de la llamada). La IA no lo manda.
  if (accion.accion === "preguntar") {
    delete accion.mensaje;
    const turno = vista?.turnoActual;
    const globo = turno ? vista.elementos.findLast((e) => e.tipo === "ia" && e.turno === turno && !e.agente) : undefined;
    if (globo) accion.mensaje = globo.id;
  }
  const resultado = await useTablero.getState().aplicarIa(sesion, accion, titulo);
  return { resultado, sinRegistro: true };
}
