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
 * - **Las teclas del panel** (`teclas.ts`): el dibujo de cada panel se enfoca
 *   con un clic o con Tab desde la vista. Con el foco ahí, un dígito o una
 *   letra que sea la `hotkey` de un botón del mod pulsa ese botón (con
 *   `mods_pulsar`, nunca una tecla cruda a la terminal); Tab recorre sus
 *   botones y Esc devuelve el foco al compositor. Ningún atajo de Mycelium se
 *   queda con esas teclas mientras tanto (los de Ctrl o Alt sí siguen).
 */
import { PanelRightClose, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import type { PanelMod } from "@/lib/ia/sesion/modelo";
import { horaCorta } from "@/lib/ia/sesion/formato";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import { usePulsarMods } from "@/stores/pulsarModsStore";
import { comoAbrir, textoComando } from "./abrir";
import { AvisoPulsar, usePulsarEnSesion } from "./AvisoPulsar";
import { DibujoMod, type PulsarMod } from "./DibujoMod";
import { resumenTeclas, teclaDeEvento, teclasDelDibujo } from "./teclas";
import { traducir } from "./traducir";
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

  /**
   * Tab dentro de la vista recorre sus controles y los dibujos de los paneles
   * (el workspace no recorre con Tab: sin esto, el dibujo de un panel solo se
   * enfocaría con un clic). Dentro de un dibujo, Tab es del dibujo.
   */
  const alTecla = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Tab" || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return;
    const raiz = e.currentTarget;
    const lugares = [...raiz.querySelectorAll<HTMLElement>("button:not(:disabled), [tabindex='0']")].filter(
      (el) => el.getClientRects().length > 0 && !el.closest("[tabindex='0'] button"),
    );
    if (lugares.length === 0) return;
    const i = lugares.indexOf(document.activeElement as HTMLElement);
    const j = i < 0 ? 0 : (i + (e.shiftKey ? -1 : 1) + lugares.length) % lugares.length;
    e.preventDefault();
    lugares[j].focus();
  };

  return (
    <aside className={cajon ? `${s.vista} ${s.cajon}` : s.vista} aria-label="Mods" data-sesion={sesion} onKeyDown={alTecla}>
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

  // ── Las teclas del panel ──
  const lienzo = useRef<HTMLDivElement>(null);
  const [enfocado, setEnfocado] = useState(false);
  const sePulsa = !!(panel.aLaVista && viva && onPulsar);
  const teclas = useMemo(
    () => (panel.arbol === undefined ? new Map() : teclasDelDibujo(traducir(panel.arbol, panel.mod, { rigido: true }))),
    [panel.arbol, panel.mod],
  );
  const idPista = `${idTitulo}-teclas`;
  /** Las teclas que llegan mientras otra se pulsa esperan su turno (pocas: no se acumulan). */
  const cola = useRef<{ fin: Promise<unknown>; esperando: number }>({ fin: Promise.resolve(), esperando: 0 });

  const pulsarTecla = (tecla: string) => {
    const t = teclas.get(tecla);
    if (!t || !sePulsa) return;
    const c = cola.current;
    if (c.esperando >= 3) return;
    c.esperando++;
    c.fin = c.fin
      .then(() => usePulsarMods.getState().pulsar(sesion, { mod: t.mod, sitio: "panel", panel: panel.id, boton: t.clave }))
      .catch(() => undefined)
      .finally(() => {
        c.esperando--;
      });
  };

  /** Esc: el foco vuelve a Mycelium, al compositor de la pestaña (o a la pestaña). */
  const salir = () => {
    const pestana = lienzo.current?.closest<HTMLElement>("[data-pestana-claude]");
    const campo = pestana?.querySelector<HTMLElement>("textarea, [contenteditable='true']");
    (campo ?? pestana)?.focus();
  };

  const alTecla = (e: KeyboardEvent<HTMLDivElement>) => {
    const tomar = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      tomar();
      salir();
      return;
    }
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey) {
      // Tab recorre los botones del dibujo (y el dibujo mismo), en rueda: el
      // workspace no recorre con Tab, y en la terminal Tab hace esto dentro del panel.
      const raiz = lienzo.current;
      if (!raiz) return;
      const lugares = [raiz, ...raiz.querySelectorAll<HTMLElement>("button:not(:disabled)")];
      const i = lugares.indexOf(document.activeElement as HTMLElement);
      const j = (i + (e.shiftKey ? -1 : 1) + lugares.length) % lugares.length;
      tomar();
      lugares[j]?.focus();
      return;
    }
    const tecla = teclaDeEvento(e);
    if (tecla === null) return;
    // Un dígito o una letra con el foco en el panel es del mod: no se la queda
    // ningún atajo de Mycelium (ni el salto por tecleo de las listas).
    tomar();
    if (!e.repeat) pulsarTecla(tecla);
  };

  const alEnfocar = () => setEnfocado(true);
  const alDesenfocar = (e: FocusEvent<HTMLDivElement>) => {
    const raiz = lienzo.current;
    const hacia = e.relatedTarget as Node | null;
    if (raiz && hacia && raiz.contains(hacia)) return;
    if (!hacia) {
      // El foco no fue a ningún lado: si es porque el botón enfocado se
      // redibujó (el mod cambió su dibujo al pulsarlo), se queda en el panel
      // en vez de caer en `body` (y de ahí, fuera de la pestaña).
      const se = e.target as HTMLElement;
      requestAnimationFrame(() => {
        if (raiz && raiz.isConnected && !se.isConnected && (document.activeElement === document.body || !document.activeElement)) {
          raiz.focus();
          return;
        }
        if (!raiz?.contains(document.activeElement)) setEnfocado(false);
      });
      return;
    }
    setEnfocado(false);
  };

  const resumen = resumenTeclas(teclas.keys());
  const pista = !sePulsa
    ? panel.aLaVista
      ? "Sus botones se pulsan en la terminal cruda · Esc para salir"
      : "Ábrelo para usar sus teclas · Esc para salir"
    : resumen
      ? `Las teclas van a ${panel.mod} (${resumen}) · Esc para salir`
      : `${panel.mod} no tiene teclas: Tab recorre sus botones · Esc para salir`;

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
        <>
          <div
            ref={lienzo}
            className={s.lienzo}
            tabIndex={0}
            role="group"
            aria-label={`Panel de ${panel.mod}`}
            aria-describedby={idPista}
            aria-keyshortcuts={sePulsa && teclas.size ? [...teclas.keys()].join(" ") : undefined}
            data-esc-propio=""
            data-teclas={enfocado ? "" : undefined}
            onKeyDown={alTecla}
            onFocus={alEnfocar}
            onBlur={alDesenfocar}
          >
            <DibujoMod
              arbol={panel.arbol}
              mod={panel.mod}
              sitio="panel"
              panel={panel.id}
              columnas={panel.columnas}
              // Solo el panel a la vista se dibuja en la terminal: el resto no se puede pulsar.
              onPulsar={sePulsa ? onPulsar : undefined}
              motivo={onPulsar && !panel.aLaVista ? "Ábrelo para pulsar sus botones" : undefined}
              pulsando={pulsando ? (pulsando.sitio === "panel" && pulsando.panel === panel.id ? pulsando.boton : "") : undefined}
            />
          </div>
          <p id={idPista} className={s.pistaTeclas} hidden={!enfocado}>
            {pista}
          </p>
        </>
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
