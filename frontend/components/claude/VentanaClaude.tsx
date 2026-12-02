"use client";
/**
 * Una pestaña de Claude desprendida en su propia ventana (`FUN-XL-06`, spec
 * § 3.1, «Desprender»). La abre Rust (`claude_desprender`) con
 * `/claude?sesion=…&vault=…&origen=…`.
 *
 * No es una ventana de vault: no abre el índice ni el watcher (sería otro
 * indexador sobre la misma carpeta). Carga la apariencia del vault, adopta la
 * sesión —los eventos le llegan a ella— y monta la misma `PestanaClaude` con
 * `ventanaPropia`. Barra propia «Claude · <título> — Mycelium» con *Volver a
 * Mycelium* y los controles de la ventana; cerrarla también la devuelve.
 */
import { PanelTopClose } from "lucide-react";
import { useEffect, useState } from "react";
import PestanaClaude from "@/components/claude/PestanaClaude";
import { ControlesVentana } from "@/components/ventana/ControlesVentana";
import { Avisos, EsquinaDerecha } from "@/components/workspace/Avisos";
import { DialogoConfirmar } from "@/components/workspace/DialogoConfirmar";
import { fijarVaultDeVentanaPropia, marcarSiTermino } from "@/lib/claude/acciones";
import { volverAMycelium } from "@/lib/claude/desprender";
import { IconoClaude } from "@/lib/claude/icono";
import { useTituloClaude } from "@/lib/claude/useNombresClaude";
import { panelClaude } from "@/lib/ia/sesion/comandos";
import { enTauri } from "@/lib/ventana";
import { avisarFallo } from "@/stores/avisosStore";
import { iniciarEscuchaPanelClaude, rehacerDesdeRegistro } from "@/stores/panelClaudeStore";
import { usePreferencesStore } from "@/stores/preferencesStore";
import { usePrefsVaultStore } from "@/stores/prefsVaultStore";
import styles from "./VentanaClaude.module.css";

export function VentanaClaude() {
  const [sesion, setSesion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tituloClaude = useTituloClaude();
  const titulo = sesion ? `${tituloClaude(sesion)} — Mycelium` : "Claude — Mycelium";

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const s = p.get("sesion");
    const vault = p.get("vault");
    if (!s || !vault) {
      setError("Falta la sesión o el vault de esta ventana.");
      return;
    }
    fijarVaultDeVentanaPropia(vault);
    void (async () => {
      try {
        await usePrefsVaultStore.getState().cargar(vault);
      } catch {
        // Sin preferencias, con la apariencia por defecto.
      }
      usePreferencesStore.getState().hydrateFromUser();
      await iniciarEscuchaPanelClaude();
      // Adopta con lo que llegue en vivo en espera, y rehace la vista desde el
      // registro con eso después (`DEF-228`): antes el primer evento vivo armaba
      // una vista sin la conversación ni los subagentes en curso, y la pestaña
      // ya no la redibujaba porque «había vista».
      await rehacerDesdeRegistro(s, "si_falta", async () => {
        try {
          await panelClaude.adoptar(s);
        } catch (e) {
          // Una sesión que ya terminó se lee desde su registro: no hay nada que
          // adoptar. Cualquier otro rechazo se dice, porque la pestaña no
          // recibiría lo que pasa en la sesión.
          if (!/ya no está abierta/.test(String(e))) avisarFallo("mostrar la sesión en esta ventana")(e);
        }
      });
      // Rehecha acá, `asegurarVista` no lo hace: si terminó, se marca.
      void marcarSiTermino(s, true);
      setSesion(s);
    })();
  }, []);

  // El título del sistema (la barra de tareas) sigue al de la sesión.
  useEffect(() => {
    document.title = titulo;
    if (!enTauri()) return;
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().setTitle(titulo))
      .catch(() => undefined);
  }, [titulo]);

  return (
    <div className={styles.ventana}>
      <div className={styles.barra} data-tauri-drag-region>
        <IconoClaude size={16} className={styles.ico} aria-hidden />
        <b data-tauri-drag-region>{titulo}</b>
        <button type="button" className={styles.volver} title="Volver a Mycelium como pestaña" onClick={() => void volverAMycelium()}>
          <PanelTopClose size={14} aria-hidden />
          Volver a Mycelium
        </button>
        <ControlesVentana />
      </div>
      <main className={styles.cuerpo} data-zona="panel">
        {error ? (
          <p className={styles.error}>{error}</p>
        ) : sesion ? (
          <PestanaClaude sesion={sesion} tabId={`ventana:${sesion}`} paneId="ventana" ventanaPropia />
        ) : null}
      </main>
      <DialogoConfirmar />
      <EsquinaDerecha>
        <Avisos />
      </EsquinaDerecha>
    </div>
  );
}
