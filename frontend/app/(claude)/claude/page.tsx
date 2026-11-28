import { VentanaClaude } from "@/components/claude/VentanaClaude";

/**
 * La ventana propia de una pestaña de Claude desprendida (`FUN-XL-06`). La abre
 * Rust (`claude_desprender`, `src-tauri/src/ventanas.rs`); no se navega a ella
 * desde la app.
 */
export default function ClaudePage() {
  return <VentanaClaude />;
}
