"use client";
/**
 * El selector del panel derecho de la pestaña de Claude (`FUN-XL-06`, spec
 * § 10.1): **Tablero** · **Mods** (con el número de paneles de los mods). Va en
 * la cabecera del tablero y en la de la vista «Mods»; Mycelium recuerda la
 * elección (`claudeUiStore.vistaDerecha`).
 */
import { useClaudeUi } from "@/stores/claudeUiStore";
import s from "./Mods.module.css";

export function SelectorDerecho({ actual, paneles }: { actual: "tablero" | "mods"; paneles: number }) {
  const elegir = (v: "tablero" | "mods") => useClaudeUi.getState().setVistaDerecha(v);
  return (
    <div className={s.selector} role="group" aria-label="Qué mostrar en el panel">
      <button type="button" aria-pressed={actual === "tablero"} onClick={() => elegir("tablero")}>
        Tablero
      </button>
      <button
        type="button"
        aria-pressed={actual === "mods"}
        onClick={() => elegir("mods")}
        aria-label={`Mods${paneles ? `, ${paneles === 1 ? "1 panel" : `${paneles} paneles`}` : ""}`}
      >
        Mods
        {paneles > 0 && (
          <span className={s.cuenta} aria-hidden>
            {paneles}
          </span>
        )}
      </button>
    </div>
  );
}
