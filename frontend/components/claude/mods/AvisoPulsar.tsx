"use client";
/**
 * Lo que comparten la franja y la vista «Mods» para pulsar los botones de los
 * mods (`FUN-XL-06`, spec § 10.1): con qué pulsar y el aviso si no se pudo.
 */
import { X } from "lucide-react";
import { useCallback, useEffect } from "react";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import { iniciarEscuchaPulsar, usePulsarMods } from "@/stores/pulsarModsStore";
import type { PulsarMod } from "./DibujoMod";
import s from "./Mods.module.css";

/**
 * Con qué pulsar los botones de esta sesión, o `undefined` si la sesión no sabe
 * hacerlo (sin la capacidad `mods_pulsar`, o terminada): entonces se dibujan
 * deshabilitados. Estable mientras la sesión pueda pulsar (no redibuja los mods).
 */
export function usePulsarEnSesion(sesion: IdSesion): PulsarMod | undefined {
  const puede = usePanelClaude(
    (x) => (x.sesiones[sesion]?.capacidades.includes("mods_pulsar") ?? false) && x.sesiones[sesion]?.estado !== "terminada",
  );
  useEffect(() => {
    if (puede) void iniciarEscuchaPulsar().catch(() => undefined);
  }, [puede]);
  const pulsar = useCallback<PulsarMod>(
    (mod, sitio, boton, panel) => void usePulsarMods.getState().pulsar(sesion, { mod, sitio, boton, ...(panel ? { panel } : {}) }),
    [sesion],
  );
  return puede ? pulsar : undefined;
}

/** El aviso discreto de una pulsación que falló en `sitio`, con su motivo. */
export function AvisoPulsar({ sesion, sitio }: { sesion: IdSesion; sitio: "banda" | "panel" }) {
  const aviso = usePulsarMods((x) => x.avisos[sesion]);
  if (!aviso || aviso.sitio !== sitio) return null;
  return (
    <p className={s.avisoPulsar} role="status">
      <span>{aviso.texto}</span>
      <button
        type="button"
        className={s.avisoCerrar}
        title="Cerrar el aviso"
        aria-label="Cerrar el aviso"
        onClick={() => usePulsarMods.getState().cerrarAviso(sesion)}
      >
        <X size={12} aria-hidden />
      </button>
    </p>
  );
}
