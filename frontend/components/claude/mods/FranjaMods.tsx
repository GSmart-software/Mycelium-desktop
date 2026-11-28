"use client";
/**
 * La franja de los mods (`FUN-XL-06`, spec § 10.1): lo que los mods de Claude
 * Code dibujan sobre el prompt en la terminal, aquí sobre la línea de actividad.
 *
 * - Una fila por mod, con su nombre discreto encima, en el orden de la terminal.
 * - **Plegable** a su cabecera (Mycelium lo recuerda). Plegada no se suscribe:
 *   el adaptador solo manda `ui_mod` mientras alguien lo mira.
 * - No es una región viva: se redibuja cada pocos segundos (los relojes de los
 *   mods) y anunciarlo sería ruido. Es una sección con nombre, alcanzable con
 *   Alt+flechas.
 * - Sus botones se pulsan desde aquí si la sesión sabe hacerlo (`mods_pulsar`);
 *   si no, en la terminal cruda. Un fallo deja un aviso discreto bajo la cabecera.
 */
import { ChevronDown } from "lucide-react";
import { memo, useEffect } from "react";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import { useClaudeUi } from "@/stores/claudeUiStore";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import { usePulsarMods } from "@/stores/pulsarModsStore";
import { AvisoPulsar, usePulsarEnSesion } from "./AvisoPulsar";
import { DibujoMod } from "./DibujoMod";
import s from "./Mods.module.css";

export const FranjaMods = memo(function FranjaMods({ sesion }: { sesion: IdSesion }) {
  const conMods = usePanelClaude((x) => x.sesiones[sesion]?.capacidades.includes("mods") ?? false);
  const viva = usePanelClaude((x) => x.sesiones[sesion]?.estado !== "terminada");
  const mods = usePanelClaude((x) => x.mods[sesion]);
  const plegada = useClaudeUi((x) => x.franjaModsPlegada);
  const onPulsar = usePulsarEnSesion(sesion);
  const pulsando = usePulsarMods((x) => x.pulsando[sesion]);

  // Se suscribe mientras está a la vista (desplegada).
  useEffect(() => {
    if (!conMods || !viva || plegada) return;
    return usePanelClaude.getState().suscribirMods(sesion, "franja");
  }, [conMods, viva, plegada, sesion]);

  const banda = mods?.banda ?? [];
  // Desplegada y sin filas: no hay mods con franja (o todavía no llegó nada).
  // Plegada se muestra la cabecera, para poder desplegarla.
  if (!conMods || (!plegada && banda.length === 0) || (plegada && mods && banda.length === 0)) return null;

  const nombres = banda.map((f) => f.mod).join(" · ");
  return (
    <section className={s.franja} aria-label="Franja de los mods de Claude Code" data-seccion-claude="mods">
      <div className={s.franjaCab}>
        <button
          type="button"
          className={s.plegar}
          aria-expanded={!plegada}
          title={plegada ? "Mostrar lo que dibujan los mods" : "Plegar la franja de los mods"}
          onClick={() => useClaudeUi.getState().setFranjaModsPlegada(!plegada)}
        >
          <ChevronDown className={s.chv} aria-hidden />
          Mods
        </button>
        {nombres && <span className={s.nombres}>{nombres}</span>}
      </div>
      {!plegada && <AvisoPulsar sesion={sesion} sitio="banda" />}
      {!plegada && (
        <div className={s.franjaCuerpo}>
          {banda.map((f) => (
            <div key={f.mod} className={s.fila} role="group" aria-label={`Mod ${f.mod}`}>
              <span className={s.nombreMod} aria-hidden>
                {f.mod}
              </span>
              <DibujoMod
                arbol={f.arbol}
                mod={f.mod}
                sitio="banda"
                onPulsar={onPulsar}
                pulsando={pulsando ? (pulsando.sitio === "banda" && pulsando.mod === f.mod ? pulsando.boton : "") : undefined}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
});
