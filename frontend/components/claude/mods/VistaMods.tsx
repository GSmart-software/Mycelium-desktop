"use client";
/**
 * La vista «Mods» del panel derecho (`FUN-XL-06`, spec § 10.1), junto al
 * tablero: los paneles que los mods de Claude Code abrieron en la terminal
 * oculta, con su último dibujo.
 *
 * - En la terminal oculta solo se dibuja el panel **a la vista**: los demás
 *   muestran su último dibujo, con la hora, y **Abrir** corre su comando (el que
 *   lo abrió, si el adaptador lo vio, o el único del mod). Si no hay un comando
 *   claro, se explica.
 * - Se suscribe a los mods mientras está montada (es decir, a la vista).
 * - Los botones del panel **a la vista** se pulsan desde aquí si la sesión sabe
 *   hacerlo (`mods_pulsar`); los de los demás, no (la terminal no los dibuja):
 *   primero hay que abrirlo. Sin región viva: se redibuja cada pocos segundos.
 */
import { PanelRightClose, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import type { PanelMod } from "@/lib/ia/sesion/modelo";
import { horaCorta } from "@/lib/ia/sesion/formato";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import { usePulsarMods } from "@/stores/pulsarModsStore";
import { comoAbrir, textoComando } from "./abrir";
import { AvisoPulsar, usePulsarEnSesion } from "./AvisoPulsar";
import { DibujoMod, type PulsarMod } from "./DibujoMod";
import s from "./Mods.module.css";

export type PropsVistaMods = {
  sesion: IdSesion;
  /** El selector Tablero · Mods, en la cabecera. */
  selector: ReactNode;
  onPlegar: (plegado: boolean) => void;
  cajon?: boolean;
  onCerrar?: () => void;
};

export default function VistaMods({ sesion, selector, onPlegar, cajon, onCerrar }: PropsVistaMods) {
  const mods = usePanelClaude((x) => x.mods[sesion]);
  const viva = usePanelClaude((x) => x.sesiones[sesion]?.estado !== "terminada");

  useEffect(() => usePanelClaude.getState().suscribirMods(sesion, "vista"), [sesion]);
  const onPulsar = usePulsarEnSesion(sesion);

  const paneles = mods?.paneles ?? [];
  return (
    <aside className={cajon ? `${s.vista} ${s.cajon}` : s.vista} aria-label="Mods" data-sesion={sesion}>
      <div className={s.cab}>
        {selector}
        {cajon ? (
          <button type="button" className={`${s.icbtn} ${s.empuja}`} onClick={onCerrar} title="Cerrar el panel" aria-label="Cerrar el panel">
            <X size={16} aria-hidden />
          </button>
        ) : (
          <button
            type="button"
            className={`${s.icbtn} ${s.empuja}`}
            onClick={() => onPlegar(true)}
            title="Plegar el panel"
            aria-label="Plegar el panel"
            aria-expanded
          >
            <PanelRightClose size={16} aria-hidden />
          </button>
        )}
      </div>
      <p className={s.memo}>
        {onPulsar
          ? "Lo que tus mods dibujan en la terminal de Claude. Los botones del panel a la vista se pulsan desde aquí."
          : "Lo que tus mods dibujan en la terminal de Claude. Sus botones se pulsan en la terminal cruda."}
      </p>
      <AvisoPulsar sesion={sesion} sitio="panel" />
      <div className={s.cuerpo}>
        {paneles.length === 0 ? (
          <p className={s.vacio}>
            Ningún mod abrió un panel en esta sesión. Un mod abre el suyo con su comando: cuando lo hagas, su panel
            aparece aquí.
          </p>
        ) : (
          paneles.map((p) => <PanelDeMod key={p.id} sesion={sesion} panel={p} viva={viva} onPulsar={onPulsar} />)
        )}
      </div>
    </aside>
  );
}

function PanelDeMod({ sesion, panel, viva, onPulsar }: { sesion: IdSesion; panel: PanelMod; viva: boolean; onPulsar?: PulsarMod }) {
  const comandos = usePanelClaude((x) => x.sesiones[sesion]?.comandos);
  const pulsando = usePulsarMods((x) => x.pulsando[sesion]);
  const [abriendo, setAbriendo] = useState(false);
  useEffect(() => {
    if (panel.aLaVista) setAbriendo(false);
  }, [panel.aLaVista]);

  const idTitulo = `mods-${sesion}-${panel.id}`;
  const como = comoAbrir(panel, comandos ?? []);
  const nombre = panel.titulo && panel.titulo !== panel.id ? panel.titulo : panel.id;
  const abrir = () => {
    if (como.tipo !== "comando") return;
    setAbriendo(true);
    void usePanelClaude
      .getState()
      .correrComando(sesion, como.nombre, como.argumentos, { silencioso: true })
      .then((ok) => {
        if (!ok) setAbriendo(false);
      });
  };

  return (
    <section className={s.panel} aria-labelledby={idTitulo}>
      <div className={s.panelCab}>
        <h3 id={idTitulo}>{panel.mod}</h3>
        {nombre !== panel.mod && <span className={s.panelId}>{nombre}</span>}
        <span className={s.estado} data-vista={panel.aLaVista ? "" : undefined}>
          {panel.aLaVista ? "A la vista" : panel.cerrado ? `Cerrado · ${horaCorta(panel.actualizado)}` : `Último dibujo · ${horaCorta(panel.actualizado)}`}
        </span>
        {!panel.aLaVista && viva && como.tipo === "comando" && (
          <button
            type="button"
            className={s.abrir}
            disabled={abriendo}
            title={`Corre ${textoComando(como.nombre, como.argumentos)} en la sesión`}
            onClick={abrir}
          >
            {abriendo ? "Abriendo…" : "Abrir"}
          </button>
        )}
      </div>
      {panel.arbol !== undefined && (
        <div className={s.lienzo}>
          <DibujoMod
            arbol={panel.arbol}
            mod={panel.mod}
            sitio="panel"
            panel={panel.id}
            columnas={panel.columnas}
            // Solo el panel a la vista se dibuja en la terminal: el resto no se puede pulsar.
            onPulsar={panel.aLaVista && viva ? onPulsar : undefined}
            motivo={onPulsar && !panel.aLaVista ? "Ábrelo para pulsar sus botones" : undefined}
            pulsando={pulsando ? (pulsando.sitio === "panel" && pulsando.panel === panel.id ? pulsando.boton : "") : undefined}
          />
        </div>
      )}
      {!panel.aLaVista && viva && como.tipo === "varios" && (
        <p className={s.explica}>
          Para verlo en vivo, ábrelo con uno de sus comandos en el compositor:{" "}
          {como.nombres.map((n, i) => (
            <span key={n}>
              {i > 0 && ", "}
              <code>/{n}</code>
            </span>
          ))}
          .
        </p>
      )}
      {!panel.aLaVista && viva && como.tipo === "ninguno" && (
        <p className={s.explica}>Este mod no tiene un comando que Mycelium conozca: ábrelo desde la terminal cruda.</p>
      )}
    </section>
  );
}
