/**
 * Qué hacer con el resultado de pulsar el botón de un mod desde la pestaña
 * (`FUN-XL-06`, orden `mods_pulsar` de `protocolo.ts`): si se reintenta y qué
 * se le dice a la persona. Puro, sin efectos (lo prueba `test-mods-dibujo.mjs`).
 */

/** Cómo terminó una pulsación: `mods_pulsar_fin`, o la respuesta a la orden si no se armó. */
export type ResultadoPulsar = { ok: boolean; error?: string };

/** Errores que suelen pasar solos: se reintenta una vez antes de avisar. */
export function debeReintentar(error: string | undefined): boolean {
  if (!error) return false;
  return error === "sin_acuse" || error === "ocupado" || error === "sin_respuesta" || error.startsWith("fallo");
}

/** El aviso para la persona, en palabras, según el motivo. */
export function mensajePulsar(error: string | undefined): string {
  const e = error ?? "";
  if (e === "sin_acuse") return "Claude Code tiene un diálogo abierto: respóndelo en la terminal cruda y vuelve a intentarlo.";
  if (e === "no_esta") return "Ese botón ya no está en el dibujo del mod.";
  if (e === "no_a_la_vista") return "Ese panel no está a la vista en la terminal: ábrelo para pulsar sus botones.";
  if (e === "sin_atajo")
    return "Mycelium pulsa con el atajo Ctrl+↓ de Claude Code, y está reasignado en tu keybindings.json: devuélvelo o pulsa el botón en la terminal cruda.";
  if (e === "ocupado") return "Otro botón se está pulsando: espera un momento.";
  if (e.startsWith("fallo")) return "El mod cambió su dibujo mientras se pulsaba: vuelve a intentarlo.";
  if (e === "sin_respuesta") return "El botón no respondió: púlsalo en la terminal cruda.";
  if (e.startsWith("envio")) return "No se pudo hablar con la sesión de Claude.";
  return e ? `No se pudo pulsar el botón: ${e}` : "No se pudo pulsar el botón.";
}
