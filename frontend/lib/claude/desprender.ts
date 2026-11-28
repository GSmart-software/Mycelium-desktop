/**
 * «Desprender» (`FUN-XL-06`, spec § 3.1): una pestaña de Claude en su propia
 * ventana del sistema, para otro monitor.
 *
 * - Rust abre la ventana (`claude_desprender`, `src-tauri/src/ventanas.rs`) con
 *   la ruta `/claude?sesion=…&vault=…&origen=…`. No es una ventana de vault: no
 *   abre el índice; trabaja sobre el vault de la ventana de la que salió.
 * - La ventana propia **adopta** la sesión (`panelClaude.adoptar`): desde ahí
 *   los eventos le llegan a ella. En la ventana de Mycelium queda la
 *   pestaña-marcador «(en otra ventana)» con *Traerla aquí*.
 * - Al cerrarse la ventana propia (con *Volver a Mycelium*, con la × o con
 *   *Traerla aquí*, que le pide que se cierre), Rust avisa a la de origen
 *   (`panel-claude-desprendida-cerrada`), que vuelve a adoptar la sesión y la
 *   redibuja desde su registro.
 */
import { panelClaude } from "@/lib/ia/sesion/comandos";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import { esBorrador } from "@/lib/claude/pestana";
import { avisar, avisarFallo } from "@/stores/avisosStore";
import { useClaudeUi } from "@/stores/claudeUiStore";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import { tituloDeSesion, type Origen } from "./acciones";

/** Lo que Rust le manda a la ventana de origen al cerrarse la desprendida. */
export const EVENTO_DESPRENDIDA_CERRADA = "panel-claude-desprendida-cerrada";
/** Lo que la ventana de origen le pide a la desprendida: que se cierre. */
export const EVENTO_VOLVER = "panel-claude-volver";

/** Lleva la sesión a su ventana (o trae al frente la que ya tiene). */
export async function desprender(sesion: IdSesion, _origen?: Origen): Promise<void> {
  if (esBorrador(sesion)) {
    avisar("Envía el primer mensaje antes de desprender la sesión.");
    return;
  }
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const label = await invoke<string>("claude_desprender", { sesion, titulo: tituloDeSesion(sesion) });
    useClaudeUi.getState().marcarDesprendida(sesion, label);
  } catch (e) {
    avisarFallo("desprender la pestaña")(e);
  }
}

/** *Traerla aquí*: le pide a la ventana propia que se cierre; vuelve sola. */
export async function traerAqui(sesion: IdSesion): Promise<void> {
  const label = useClaudeUi.getState().desprendidas[sesion];
  if (!label) return;
  try {
    const { emitTo } = await import("@tauri-apps/api/event");
    await emitTo(label, EVENTO_VOLVER, { sesion });
  } catch {
    // La ventana ya no existe: se recupera la sesión igual.
    await recuperar(sesion);
  }
}

/** La sesión vuelve a esta ventana: la adopta y la redibuja. */
async function recuperar(sesion: IdSesion) {
  useClaudeUi.getState().marcarDesprendida(sesion, null);
  try {
    await panelClaude.adoptar(sesion);
  } catch (e) {
    console.error("[Mycelium] no se pudo recuperar la sesión de Claude:", e);
  }
  try {
    const eventos = await panelClaude.registro(sesion);
    const panel = usePanelClaude.getState();
    panel.olvidar(sesion);
    panel.aplicar(sesion, eventos);
  } catch {
    // Sin registro, queda la vista que había.
  }
}

let escuchando = false;

/** En la ventana de Mycelium: atiende el cierre de sus ventanas desprendidas. */
export async function escucharDesprendidas(): Promise<void> {
  if (escuchando) return;
  escuchando = true;
  try {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    await getCurrentWebviewWindow().listen<{ sesion: IdSesion }>(EVENTO_DESPRENDIDA_CERRADA, ({ payload }) => {
      void recuperar(payload.sesion);
    });
  } catch {
    escuchando = false;
  }
}

/** En la ventana desprendida: se cierra cuando la de origen la trae de vuelta. */
export async function escucharVolver(): Promise<void> {
  try {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const ventana = getCurrentWebviewWindow();
    await ventana.listen(EVENTO_VOLVER, () => void ventana.close());
  } catch {
    // Fuera de Tauri no hay ventana.
  }
}

/** *Volver a Mycelium*, desde la ventana desprendida. */
export async function volverAMycelium(): Promise<void> {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().close();
}
