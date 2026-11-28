"use client";
/**
 * El selector de modelo de la cabecera del chat (`FUN-XL-06`, spec § 4.6).
 *
 * ESQUELETO mínimo puesto por el cascarón para montar la cabecera: lo
 * reemplaza la rama de la conversación (menú con descripciones, `/model` con
 * la marca en la conversación). Mientras tanto muestra el modelo y, con la
 * sesión quieta, corre `/model <id>` con el elegido.
 */
import { useState } from "react";
import { panelClaude } from "@/lib/ia/sesion/comandos";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import { usePanelClaude } from "@/stores/panelClaudeStore";

export default function SelectorModelo({ sesion }: { sesion: IdSesion }) {
  const vista = usePanelClaude((s) => s.sesiones[sesion]);
  const [abierto, setAbierto] = useState(false);
  if (!vista?.modelo) return null;
  const quieta = vista.estado === "quieta";
  return (
    <span style={{ position: "relative", flex: "none" }}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={abierto}
        aria-disabled={!quieta}
        title={quieta ? "Modelo (corre /model)" : "Se cambia con la sesión quieta"}
        onClick={() => quieta && vista.modelos.length > 0 && setAbierto((v) => !v)}
        style={{ height: 30, padding: "0 10px", borderRadius: 999, border: "1px solid var(--mic-border)", fontSize: 12.5 }}
      >
        {vista.modelo} ▾
      </button>
      {abierto && (
        <span role="menu" style={{ position: "absolute", right: 0, top: 34, zIndex: 30, background: "var(--mic-bg-canvas)", border: "1px solid var(--mic-border)", borderRadius: 10, padding: 4, display: "flex", flexDirection: "column", minWidth: 200 }}>
          {vista.modelos.map((m) => (
            <button
              key={m.id}
              type="button"
              role="menuitemradio"
              aria-checked={m.nombre === vista.modelo}
              style={{ padding: "6px 8px", textAlign: "left" }}
              onClick={() => {
                setAbierto(false);
                void panelClaude.ordenar(sesion, { orden: "comando", id: crypto.randomUUID(), nombre: "model", argumentos: m.id });
              }}
            >
              {m.nombre}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}
