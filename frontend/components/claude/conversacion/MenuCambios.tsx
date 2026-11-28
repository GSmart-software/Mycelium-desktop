"use client";
/**
 * «Cambios n» de la cabecera del chat (`FUN-XL-06`, spec § 3.4 y § 4.4): las
 * notas que modificó la sesión, con su balance.
 *
 * ESQUELETO mínimo puesto por el cascarón para montar la cabecera: lo
 * reemplaza la rama de la conversación. La cabecera lo abre con Ctrl+Shift+D
 * pulsando su primer botón.
 */
import { useState } from "react";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import { usePanelClaude } from "@/stores/panelClaudeStore";

export default function MenuCambios({ sesion }: { sesion: IdSesion }) {
  const vista = usePanelClaude((s) => s.sesiones[sesion]);
  const [abierto, setAbierto] = useState(false);
  if (!vista) return null;
  const balance = new Map<string, { mas: number; menos: number }>();
  for (const p of Object.values(vista.pasos)) {
    if (!p.diferencia) continue;
    const b = balance.get(p.diferencia.ruta) ?? { mas: 0, menos: 0 };
    balance.set(p.diferencia.ruta, { mas: b.mas + p.diferencia.agregadas, menos: b.menos + p.diferencia.quitadas });
  }
  if (balance.size === 0) return null;
  return (
    <span style={{ position: "relative", flex: "none" }}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={abierto}
        title={`Cambios de la sesión: ${balance.size} ${balance.size === 1 ? "nota" : "notas"} (Ctrl+Shift+D)`}
        onClick={() => setAbierto((v) => !v)}
        style={{ height: 30, padding: "0 9px", borderRadius: 999 }}
      >
        Cambios <b>{balance.size}</b>
      </button>
      {abierto && (
        <span role="menu" style={{ position: "absolute", right: 0, top: 34, zIndex: 30, background: "var(--mic-bg-canvas)", border: "1px solid var(--mic-border)", borderRadius: 10, padding: 4, display: "flex", flexDirection: "column", minWidth: 220 }}>
          {[...balance].map(([ruta, b]) => (
            <span key={ruta} role="menuitem" style={{ padding: "6px 8px", display: "flex", gap: 8 }}>
              {ruta.replace(/\.md$/, "")}
              <small style={{ marginLeft: "auto" }}>+{b.mas} −{b.menos}</small>
            </span>
          ))}
        </span>
      )}
    </span>
  );
}
