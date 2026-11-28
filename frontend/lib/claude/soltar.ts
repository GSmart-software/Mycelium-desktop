/**
 * Al dejar un vault (`FUN-XL-06`, spec § 3.1): sus sesiones de Claude se
 * terminan —el proceso corre con cwd en esa carpeta— y se olvidan de memoria.
 * La lista de sesiones y las pestañas son del vault y se conservan: al volver,
 * cada pestaña se redibuja desde su registro, en «Terminada» con *Retomar*.
 */
import { panelClaude } from "@/lib/ia/sesion/comandos";
import { olvidarRehidratadas } from "@/lib/claude/acciones";
import { useClaudeUi } from "@/stores/claudeUiStore";
import { usePanelClaude } from "@/stores/panelClaudeStore";

export async function soltarSesionesDeVault(): Promise<void> {
  const ui = useClaudeUi.getState();
  const panel = usePanelClaude.getState();
  const vivas = Object.values(panel.sesiones).filter((v) => v.estado !== "terminada" && !ui.demos[v.id]);
  await Promise.all(
    vivas.map((v) => panelClaude.terminar(v.id).catch(() => undefined)),
  );
  for (const id of Object.keys(panel.sesiones)) usePanelClaude.getState().olvidar(id);
  olvidarRehidratadas();
  useClaudeUi.setState({ resumenes: [], lanzadas: {}, primerMensaje: {}, demos: {} });
}
