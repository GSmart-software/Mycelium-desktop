"use client";
/**
 * La pestaña de Claude (`FUN-XL-06`, spec § 3): el cascarón que rodea a la
 * conversación.
 *
 * ```
 * ┌ Sesiones ◂ │ cabecera                       ┊ Tablero ┐
 * │ ══ divisor │ conversación · Tareas ·        ┊ (≥ 280px│
 * │ Subagentes │ línea de actividad · compositor┊ plegable)│
 * ├────────────┴────────────────────────────────┴─────────┤
 * │ Barra de consumo                                      │
 * └───────────────────────────────────────────────────────┘
 * ```
 *
 * - El centro (`Conversacion`) y el tablero (`Tablero`) son de otras ramas; acá
 *   se montan con sus props.
 * - El panel derecho (Tablero · Mods) se ensancha arrastrando su borde
 *   izquierdo (`DivisorDerecho`): de 280px hasta donde el chat conserve sus
 *   420px; el ancho se recuerda (`claudeUiStore.anchoTablero`) y también vale
 *   para el cajón, con su propio tope (el 88 % de la pestaña).
 * - Ancho por container queries (`cc`): ≥ 900px los tres paneles; < 900px el
 *   tablero pasa a un cajón; < 680px el panel izquierdo es una columna de
 *   nodos. Lo que cambia de estructura se decide además con un
 *   `ResizeObserver`.
 * - Estados globales (spec § 7): sin Claude Code, sin sesión iniciada, sesión
 *   nueva, arrancando, el complemento no respondió, terminada.
 * - Desprendida (spec § 3.1): en la ventana de Mycelium queda el marcador con
 *   *Traerla aquí*; la ventana propia monta esta misma pestaña con
 *   `ventanaPropia`.
 */
import { ArrowUp, CircleCheck, ExternalLink, FlaskConical, RotateCw, Sprout, Terminal, Text } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import Conversacion from "@/components/claude/conversacion/Conversacion";
import Tablero from "@/components/claude/tablero/Tablero";
import { SelectorDerecho } from "@/components/claude/mods/SelectorDerecho";
import VistaMods from "@/components/claude/mods/VistaMods";
import { IconoGrafo } from "@/components/workspace/IconoGrafo";
import {
  abiertaAlLado,
  asegurarVista,
  detectarClaude,
  sesionViva,
  iniciarSesionEnTerminal,
  lanzarSesion,
  cargarSesionDeEjemplo,
  nuevaSesion,
  refrescarSesiones,
  retomar,
  terminarSesion,
  vaultActual,
  verTerminalCruda,
  type Navegar,
  type Origen,
} from "@/lib/claude/acciones";
import { desprender, escucharDesprendidas, traerAqui, volverAMycelium } from "@/lib/claude/desprender";
import { esBorrador, tabIdDeSesion } from "@/lib/claude/pestana";
import type { IdAgente, IdSesion } from "@/lib/ia/sesion/protocolo";
import { ANCHO_CHAT_MIN, ANCHO_TABLERO_MIN, useClaudeUi } from "@/stores/claudeUiStore";
import { iniciarEscuchaPanelClaude, usePanelClaude, useVista, useVistaPor } from "@/stores/panelClaudeStore";
import type { VistaSesion } from "@/lib/ia/sesion/modelo";
import { useTablero } from "@/stores/tableroStore";
import { BarraConsumo } from "./BarraConsumo";
import { CabeceraChat } from "./CabeceraChat";
import { PanelSesiones } from "./PanelSesiones";
import styles from "./PestanaClaude.module.css";

export type PropsPestanaClaude = {
  sesion: IdSesion;
  tabId: string;
  paneId: string;
  /** Montada en su propia ventana («Desprender»). */
  ventanaPropia?: boolean;
};

/** Segundos sin `hola` del adaptador para decir «El complemento no respondió». */
const ESPERA_HOLA_MS = 20_000;

type Ancho = "ancho" | "medio" | "angosto";

const esDesarrollo = process.env.NODE_ENV === "development";

/** La red de micelio del fondo: generada una vez, estática (spec § 3.6). */
const RED = (() => {
  let semilla = 7;
  const r = () => (semilla = (semilla * 16807) % 2147483647) / 2147483647;
  let d = "";
  const nodos: { x: number; y: number; r: number }[] = [];
  const rama = (x: number, y: number, a: number, l: number, p: number) => {
    if (p > 5 || l < 14) return;
    let px = x;
    let py = y;
    for (let k = 0; k < 3; k++) {
      a += (r() - 0.5) * 0.7;
      const nx = px + (Math.cos(a) * l) / 3;
      const ny = py + (Math.sin(a) * l) / 3;
      d += `M${px.toFixed(1)} ${py.toFixed(1)}Q${((px + nx) / 2 + (r() - 0.5) * 14).toFixed(1)} ${(
        (py + ny) / 2 +
        (r() - 0.5) * 14
      ).toFixed(1)} ${nx.toFixed(1)} ${ny.toFixed(1)}`;
      px = nx;
      py = ny;
    }
    if (r() < 0.6) nodos.push({ x: px, y: py, r: 1.2 + r() * 1.6 });
    rama(px, py, a - 0.5 - r() * 0.4, l * 0.72, p + 1);
    rama(px, py, a + 0.5 + r() * 0.4, l * 0.68, p + 1);
  };
  rama(-10, 940, -1, 210, 0);
  rama(610, 980, -2.2, 230, 0);
  rama(620, 120, 2.9, 170, 1);
  rama(-20, 300, 0.2, 150, 1);
  return { d, nodos };
})();

/** El paso de las flechas en el divisor del panel derecho, en px. */
const PASO_DIVISOR = 24;

/**
 * El divisor del borde izquierdo del panel derecho: se arrastra, se mueve con
 * ← → (de a `PASO_DIVISOR`), Inicio (el mínimo) y Fin (el máximo), y con
 * doble clic vuelve al ancho por defecto. `valor` es el ancho que se ve.
 */
function DivisorDerecho({ valor, maximo }: { valor: number; maximo: number }) {
  const poner = (px: number) => useClaudeUi.getState().setAnchoTablero(Math.min(maximo, Math.max(ANCHO_TABLERO_MIN, px)));
  const alArrastrar = (e: PointerEvent<HTMLDivElement>) => {
    const panel = e.currentTarget.parentElement;
    if (!panel || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    // El borde derecho queda quieto: el ancho es la distancia hasta él.
    const derecha = panel.getBoundingClientRect().right;
    const mov = (ev: globalThis.PointerEvent) => poner(derecha - ev.clientX);
    const fin = () => {
      window.removeEventListener("pointermove", mov);
      window.removeEventListener("pointerup", fin);
      window.removeEventListener("pointercancel", fin);
    };
    window.addEventListener("pointermove", mov);
    window.addEventListener("pointerup", fin);
    window.addEventListener("pointercancel", fin);
  };
  const alTecla = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "ArrowLeft") poner(valor + PASO_DIVISOR);
    else if (e.key === "ArrowRight") poner(valor - PASO_DIVISOR);
    else if (e.key === "Home") poner(ANCHO_TABLERO_MIN);
    else if (e.key === "End") poner(maximo);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div
      data-separador=""
      className={styles.divisorDer}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-valuemin={ANCHO_TABLERO_MIN}
      aria-valuemax={maximo}
      aria-valuenow={valor}
      aria-valuetext={`${valor} px`}
      aria-label="Ajustar el ancho del panel derecho"
      title="Arrastra para ajustar el ancho (← → con el teclado; doble clic, ancho por defecto)"
      onPointerDown={alArrastrar}
      onKeyDown={alTecla}
      onDoubleClick={() => useClaudeUi.getState().setAnchoTablero(ANCHO_TABLERO_MIN)}
    />
  );
}

function Fondo() {
  return (
    <div className={styles.fondo} aria-hidden>
      <svg viewBox="0 0 600 900" preserveAspectRatio="xMidYMid slice">
        <path d={RED.d} />
        {RED.nodos.map((n, i) => (
          <circle key={i} cx={n.x.toFixed(1)} cy={n.y.toFixed(1)} r={n.r.toFixed(1)} />
        ))}
      </svg>
    </div>
  );
}

function Ilustracion({ aviso = false }: { aviso?: boolean }) {
  return (
    <svg className={styles.ilus} data-aviso={aviso ? "" : undefined} viewBox="0 0 120 84" aria-hidden>
      <path d="M8 78 C 30 70, 40 56, 58 50" />
      <path d="M58 50 C 70 46, 80 30, 92 14" />
      <path d="M58 50 C 76 54, 92 62, 112 60" />
      <path d="M74 42 C 80 50, 78 64, 86 76" />
      <path d="M34 64 C 36 48, 28 34, 34 18" />
      <circle cx="58" cy="50" r="4" />
      <circle cx="92" cy="14" r="3" />
      <circle cx="112" cy="60" r="3" />
      <circle cx="34" cy="18" r="2.6" />
      <circle cx="86" cy="76" r="2.4" />
    </svg>
  );
}

/** Las sugerencias de la sesión nueva (spec § 7: una es `/vault-huerfanas`). */
const SUGERENCIAS = [
  { texto: "Revisar la bandeja", pedido: "Revisa la bandeja de entrada y procesa lo pendiente.", icono: Sprout },
  { texto: "Buscar notas huérfanas", pedido: "/vault-huerfanas", icono: null },
  { texto: "Resumir la semana", pedido: "Resume lo que cambió en el vault esta semana.", icono: Text },
];

/** La pantalla de sesión nueva: «¿Qué hacemos hoy en el vault?» y un campo para empezar. */
function SesionNueva({ sesion, navegar }: { sesion: IdSesion; navegar?: Navegar }) {
  const [texto, setTexto] = useState("");
  const [nombre, setNombre] = useState("");
  const [enviando, setEnviando] = useState(false);
  const campo = useRef<HTMLTextAreaElement>(null);
  const vault = vaultActual();
  const nombreVault = vault ? vault.replace(/[\\/]+$/, "").split(/[\\/]/).pop() : "tu vault";
  // Con nombre, con mensaje o con los dos (`FUN-S-53`).
  const enviar = () => {
    if ((!texto.trim() && !nombre.trim()) || enviando) return;
    setEnviando(true);
    void lanzarSesion(sesion, texto, [], navegar, nombre).finally(() => setEnviando(false));
  };
  return (
    <>
      <div className={styles.vacio}>
        <Ilustracion />
        <h2>¿Qué hacemos hoy en el vault?</h2>
        <p>
          Claude lee y edita las notas de <strong>{nombreVault}</strong>. Cada nota que toque será un enlace, y nada
          se ejecuta sin tu permiso.
        </p>
        <form
          className={styles.nombreNueva}
          onSubmit={(e) => {
            e.preventDefault();
            // Sin nombre, Enter pasa al mensaje.
            if (nombre.trim()) enviar();
            else campo.current?.focus();
          }}
        >
          <input
            data-nombre-sesion=""
            autoFocus
            value={nombre}
            maxLength={200}
            placeholder="Nombre de la sesión (opcional)"
            aria-label="Nombre de la sesión"
            onChange={(e) => setNombre(e.target.value)}
          />
          <button type="submit" className={`${styles.btn} ${styles.prim}`} disabled={!nombre.trim() || enviando}>
            Crear sesión
          </button>
        </form>
        <p>O escribe tu primer mensaje abajo.</p>
        <div className={styles.sugs}>
          {SUGERENCIAS.map((s) => (
            <button
              key={s.texto}
              type="button"
              className={styles.sug}
              onClick={() => {
                setTexto(s.pedido);
                campo.current?.focus();
              }}
            >
              {s.icono ? <s.icono size={13} aria-hidden /> : <IconoGrafo size={13} />}
              {s.texto}
            </button>
          ))}
        </div>
        <span className={styles.powered}>Powered by Claude</span>
      </div>
      <div className={styles.compNueva}>
        <textarea
          ref={campo}
          rows={1}
          value={texto}
          placeholder="Escribe a Claude…"
          aria-label="Mensaje para Claude"
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              enviar();
            }
          }}
        />
        <button
          type="button"
          className={`${styles.btn} ${styles.prim} ${styles.enviar}`}
          disabled={!texto.trim() || enviando}
          title="Enviar (Enter)"
          aria-label="Enviar"
          onClick={enviar}
        >
          <ArrowUp size={16} aria-hidden />
        </button>
      </div>
    </>
  );
}

export default function PestanaClaude({ sesion, tabId, paneId, ventanaPropia = false }: PropsPestanaClaude) {
  const router = useRouter();
  const navegar: Navegar | undefined = ventanaPropia ? undefined : (url) => router.replace(url);
  const origen = useMemo<Origen>(() => ({ paneId, tabId }), [paneId, tabId]);
  const raiz = useRef<HTMLDivElement>(null);

  // Solo lo que el cascarón lee de la vista: con la vista entera se volvía a
  // dibujar la pestaña con cada evento (`DEF-221`).
  const hayVista = useVista(sesion, () => true) ?? false;
  const estado = useVista(sesion, (v) => v.estado);
  const conConsumo = useVista(sesion, (v) => v.capacidades.includes("consumo")) ?? false;
  const deteccion = useClaudeUi((s) => s.deteccion);
  const desprendida = useClaudeUi((s) => s.desprendidas[sesion]);
  const lanzada = useClaudeUi((s) => s.lanzadas[sesion]);
  const demo = usePanelClaude((s) => s.demos[sesion] === true);
  const izqGlobal = useClaudeUi((s) => s.izqPlegado);
  const tableroPlegado = useClaudeUi((s) => s.tableroPlegado);
  const anchoTablero = useClaudeUi((s) => s.anchoTablero);
  const nuevosTablero = useTablero((s) => s.nuevos(sesion));
  const porDecidirTablero = useTablero((s) => s.porDecidir(sesion));
  const vistaDerecha = useClaudeUi((s) => s.vistaDerecha);
  const panelesMods = usePanelClaude((s) => s.mods[sesion]?.paneles.length ?? 0);
  // La vista «Mods» se ofrece si la sesión tiene la capacidad y algún mod dibuja
  // o tiene comandos (sin mods no hay nada que ver).
  const hayMods = usePanelClaude((s) => {
    const v = s.sesiones[sesion];
    if (!v?.capacidades.includes("mods")) return false;
    const m = s.mods[sesion];
    return !!m?.paneles.length || !!m?.banda.length || v.comandos.some((c) => c.origen === "plugin" && !!c.mod);
  });

  const [ancho, setAncho] = useState<Ancho>("ancho");
  /** El ancho de la pestaña en px (para acotar el panel derecho). */
  const [anchoPx, setAnchoPx] = useState(0);
  const [agente, setAgente] = useState<IdAgente | null>(null);
  const [cajon, setCajon] = useState(false);
  // Abierta «al lado»: arranca con el panel izquierdo en su tira (spec § 3.3).
  const [izqLocal, setIzqLocal] = useState<boolean | null>(() => (abiertaAlLado(tabIdDeSesion(sesion)) ? true : null));
  const [sinRespuesta, setSinRespuesta] = useState(false);

  // ── Al montar: escuchar eventos, detectar, listar y redibujar ──
  useEffect(() => {
    void iniciarEscuchaPanelClaude();
    if (!ventanaPropia) void escucharDesprendidas();
    void detectarClaude();
    if (useClaudeUi.getState().resumenes.length === 0) void refrescarSesiones();
  }, [ventanaPropia]);

  useEffect(() => {
    setAgente(null);
    void asegurarVista(sesion);
  }, [sesion]);

  // La última pestaña de Claude usada: la que enfocan el rail y Ctrl+Shift+A.
  useEffect(() => {
    if (!ventanaPropia) useClaudeUi.getState().setUltimaPestana(tabId);
  }, [tabId, ventanaPropia]);

  // ── Ancho de la pestaña ──
  useEffect(() => {
    const el = raiz.current;
    if (!el) return;
    const medir = () => {
      const w = el.getBoundingClientRect().width;
      setAnchoPx(Math.round(w));
      setAncho(w >= 900 ? "ancho" : w >= 680 ? "medio" : "angosto");
    };
    medir();
    const obs = new ResizeObserver(medir);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  useEffect(() => {
    if (ancho === "ancho") setCajon(false);
  }, [ancho]);

  // ── «El complemento no respondió»: una sola espera, sin cronómetro ──
  const esperandoHola = !!lanzada && (!hayVista || estado === "sin_conexion");
  useEffect(() => {
    setSinRespuesta(false);
    if (!esperandoHola || !lanzada) return;
    const t = setTimeout(() => setSinRespuesta(true), Math.max(0, lanzada + ESPERA_HOLA_MS - Date.now()));
    return () => clearTimeout(t);
  }, [esperandoHola, lanzada]);

  const izqPlegado = izqLocal ?? izqGlobal;
  const plegarIzq = useCallback((v: boolean) => {
    setIzqLocal(null);
    useClaudeUi.getState().setIzqPlegado(v);
  }, []);
  const alternarTablero = useCallback(() => {
    if (ancho === "ancho") useClaudeUi.getState().setTableroPlegado(!useClaudeUi.getState().tableroPlegado);
    else setCajon((v) => !v);
  }, [ancho]);

  // ── Qué se muestra ──
  type Fase = "marcador" | "buscando" | "sinclaude" | "sinlogin" | "nueva" | "cargando" | "arrancando" | "norespondio" | "sesion";
  let fase: Fase;
  if (desprendida && !ventanaPropia) fase = "marcador";
  else if (demo) fase = "sesion";
  else if (deteccion === null) fase = "buscando";
  else if (deteccion === "error" || !deteccion.instalado) fase = "sinclaude";
  else if (deteccion.sesionIniciada === false) fase = "sinlogin";
  else if (esBorrador(sesion)) fase = "nueva";
  // Antes que `cargando`: una sesión recién lanzada que no saludó (Claude Code
  // espera algo en su terminal) no tiene vista y quedaría en blanco (`DEF-240`).
  else if (esperandoHola || (estado === "arrancando" && !!lanzada)) fase = sinRespuesta ? "norespondio" : "arrancando";
  else if (!hayVista) fase = "cargando";
  else fase = "sesion";

  const conTablero = fase === "sesion" && hayVista;
  const tableroComo = ancho === "ancho" ? (tableroPlegado ? "plegado" : "abierto") : "no";

  // ── Atajos de la pestaña (spec § 8) ──
  const alTecla = (e: KeyboardEvent<HTMLDivElement>) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const tomar = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (ctrl && !e.shiftKey && !e.altKey && e.code === "KeyN") {
      tomar();
      if (!ventanaPropia) nuevaSesion("aqui", origen, navegar);
    } else if (ctrl && e.shiftKey && !e.altKey && e.code === "KeyE") {
      tomar();
      plegarIzq(!izqPlegado);
    } else if (ctrl && e.shiftKey && !e.altKey && e.code === "KeyB" && conTablero) {
      tomar();
      alternarTablero();
    } else if (ctrl && e.shiftKey && !e.altKey && e.code === "KeyD") {
      tomar();
      raiz.current?.querySelector<HTMLButtonElement>("[data-claude-cambios] button")?.click();
    } else if (ctrl && !e.shiftKey && !e.altKey && e.code === "KeyL") {
      tomar();
      raiz.current?.querySelector<HTMLElement>("textarea, [contenteditable='true']")?.focus();
    } else if (ctrl && !e.shiftKey && !e.altKey && /^Digit[1-9]$/.test(e.code)) {
      // Ctrl+1…9: ir a la sesión n de la red. (En una nota son sus vistas; acá
      // no hay vistas.)
      const filas = raiz.current?.querySelectorAll<HTMLButtonElement>("[data-ses-fila]");
      const fila = filas?.[Number(e.code.slice(5)) - 1];
      if (fila) {
        tomar();
        fila.click();
      }
    } else if (e.altKey && !ctrl && !e.shiftKey && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
      // Alt+flechas: las secciones internas.
      if (moverSeccion(e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 1)) tomar();
    }
  };

  const moverSeccion = (dir: 1 | -1): boolean => {
    const el = raiz.current;
    if (!el) return false;
    const secciones = [
      ...el.querySelectorAll<HTMLElement>("[data-seccion-claude], [role='log'], textarea"),
    ].filter((s) => s.offsetParent !== null && !seccionAnidada(s, el));
    if (secciones.length === 0) return false;
    const actual = secciones.findIndex((s) => s.contains(document.activeElement));
    const sig = secciones[(actual + dir + secciones.length) % secciones.length];
    const foco = sig.matches("[tabindex], textarea, button, input")
      ? sig
      : sig.querySelector<HTMLElement>("button, [tabindex='0'], input, textarea, a[href]");
    foco?.focus();
    return true;
  };

  // ── El contenido del centro ──
  let centro: React.ReactNode;
  switch (fase) {
    case "marcador":
      centro = null;
      break;
    case "buscando":
    case "cargando":
      centro = <div className={styles.vacio} aria-busy="true" />;
      break;
    case "sinclaude":
      centro = (
        <div className={styles.vacio}>
          <Ilustracion aviso />
          <h2>No encontramos Claude Code en esta computadora</h2>
          <p>
            Esta pestaña necesita el Claude Code oficial, instalado y con tu sesión iniciada. Mycelium lo ejecuta tal
            cual: no lo incluye ni lo modifica.
          </p>
          <div className={styles.acc}>
            <button
              type="button"
              className={`${styles.btn} ${styles.prim}`}
              onClick={() =>
                void import("@tauri-apps/plugin-opener")
                  .then(({ openUrl }) => openUrl("https://docs.claude.com/en/docs/claude-code/setup"))
                  .catch(() => undefined)
              }
            >
              Cómo instalarlo
            </button>
            <button type="button" className={styles.btn} onClick={() => void detectarClaude(true)}>
              <RotateCw size={14} aria-hidden />
              Volver a buscar
            </button>
            {esDesarrollo && (
              <button type="button" className={styles.btn} onClick={() => cargarSesionDeEjemplo(origen, navegar)}>
                <FlaskConical size={14} aria-hidden />
                Ver una sesión de ejemplo
              </button>
            )}
          </div>
          <span className={styles.powered}>Powered by Claude</span>
        </div>
      );
      break;
    case "sinlogin":
      centro = (
        <div className={styles.vacio}>
          <Ilustracion aviso />
          <h2>Claude Code no tiene una sesión iniciada</h2>
          <p>
            El inicio de sesión se hace en Claude Code, con tu cuenta, nunca en Mycelium. Ábrelo en la terminal, escribe{" "}
            <code>/login</code> y vuelve.
          </p>
          <div className={styles.acc}>
            <button type="button" className={`${styles.btn} ${styles.prim}`} onClick={() => void iniciarSesionEnTerminal(navegar)}>
              <Terminal size={14} aria-hidden />
              Iniciar sesión en la terminal
            </button>
            <button type="button" className={styles.btn} onClick={() => void detectarClaude(true)}>
              Ya inicié sesión
            </button>
          </div>
          <span className={styles.powered}>Powered by Claude</span>
        </div>
      );
      break;
    case "nueva":
      centro = <SesionNueva sesion={sesion} navegar={navegar} />;
      break;
    case "arrancando":
      centro = (
        <div className={styles.vacio}>
          <Ilustracion />
          <h2>Brotando una sesión en el vault…</h2>
          <ul className={styles.pasos}>
            <li>
              <CircleCheck size={14} aria-hidden />
              Claude Code iniciado en <code>{vaultActual() ?? "el vault"}</code>
            </li>
            <li>
              <span className={styles.hueco} aria-hidden />
              Conectando con el complemento
            </li>
            <li data-pendiente="">
              <span className={styles.hueco} data-punteado="" aria-hidden />
              Lista para escribir
            </li>
          </ul>
          <button type="button" className={styles.btn} onClick={() => void terminarSesion(sesion)}>
            Cancelar
          </button>
        </div>
      );
      break;
    case "norespondio":
      centro = (
        <div className={styles.vacio}>
          <Ilustracion aviso />
          <h2>El complemento no respondió</h2>
          <p>
            Claude Code arrancó, pero el complemento que le cuenta a Mycelium qué pasa en la sesión no saludó. Puede estar
            esperando algo en la terminal (aceptar la carpeta, iniciar sesión).
          </p>
          <div className={styles.acc}>
            <button type="button" className={`${styles.btn} ${styles.prim}`} onClick={() => void verTerminalCruda(sesion, navegar)}>
              <Terminal size={14} aria-hidden />
              Ver la terminal cruda
            </button>
            <button type="button" className={styles.btn} onClick={() => void terminarSesion(sesion)}>
              Terminar
            </button>
          </div>
        </div>
      );
      break;
    case "sesion":
      centro = (
        <Conversacion
          sesion={sesion}
          agente={agente}
          onVolver={() => setAgente(null)}
          // Estable (el `set` de React): entra en el `memo` de cada turno de la
          // conversación; una función nueva por evento los volvía a dibujar todos.
          onAbrirAgente={setAgente}
        />
      );
      break;
  }

  if (fase === "marcador") {
    return (
      <div className={`${styles.cc} mic-claude`} ref={raiz} data-pestana-claude={tabIdDeSesion(sesion)} tabIndex={-1}>
        <div className={styles.lejos}>
          <div>
            <ExternalLink size={18} aria-hidden />
            <p>Esta pestaña está en su propia ventana.</p>
            <button type="button" className={styles.btn} onClick={() => void traerAqui(sesion)}>
              Traerla aquí
            </button>
          </div>
        </div>
      </div>
    );
  }

  const terminada = fase === "sesion" && estado === "terminada" && !demo;
  const derecha = hayMods ? vistaDerecha : "tablero";
  const selector = hayMods ? <SelectorDerecho actual={derecha} paneles={panelesMods} porDecidir={porDecidirTablero} /> : undefined;
  const tira = izqPlegado || ancho === "angosto";
  // El panel derecho: lo guardado, acotado a lo que entra. En columna, que el
  // chat conserve `ANCHO_CHAT_MIN` junto al panel izquierdo (224px o su tira
  // de 48px); en cajón, que tape como mucho el 88 % de la pestaña.
  const maxColumna = Math.max(ANCHO_TABLERO_MIN, anchoPx - (tira ? 48 : 224) - ANCHO_CHAT_MIN);
  const maxCajon = Math.max(ANCHO_TABLERO_MIN, Math.floor(anchoPx * 0.88));
  const anchoColumna = Math.min(maxColumna, Math.max(ANCHO_TABLERO_MIN, anchoTablero));
  const anchoCajon = Math.min(maxCajon, Math.max(ANCHO_TABLERO_MIN, anchoTablero));

  return (
    <div
      className={`${styles.cc} mic-claude`}
      ref={raiz}
      data-pestana-claude={tabIdDeSesion(sesion)}
      tabIndex={-1}
      onKeyDown={alTecla}
      onFocus={() => !ventanaPropia && useClaudeUi.getState().setUltimaPestana(tabId)}
    >
      <div
        className={styles.cuerpo}
        data-izq={tira ? "tira" : "abierto"}
        data-tablero={conTablero ? tableroComo : "no"}
        style={{ ["--ancho-der" as string]: `${anchoColumna}px`, ["--ancho-cajon" as string]: `${anchoCajon}px` }}
      >
        <PanelSesiones
          sesion={sesion}
          origen={origen}
          agente={agente}
          onAbrirAgente={setAgente}
          tira={tira}
          angosto={ancho === "angosto"}
          onPlegar={plegarIzq}
          navegar={navegar}
          ventanaPropia={ventanaPropia}
        />
        <div className={styles.chat}>
          {fase === "sesion" && hayVista && !agente && (
            <CabeceraDeSesion
              sesion={sesion}
              origen={origen}
              demo={demo}
              ventanaPropia={ventanaPropia}
              tablero={{ visible: ancho !== "ancho", nuevos: nuevosTablero, abierto: cajon, alternar: alternarTablero, porDecidir: porDecidirTablero }}
              onDesprender={() => void desprender(sesion, origen)}
              onVolver={() => void volverAMycelium()}
              navegar={navegar}
            />
          )}
          <div className={styles.centro}>
            <Fondo />
            {centro}
          </div>
          {terminada && (
            <div className={styles.franja} role="note">
              <span>
                <b>La sesión terminó.</b> La conversación y el tablero quedan a la vista.
              </span>
              <span className={styles.acc}>
                {sesionViva(sesion) ? null : (
                  <button type="button" className={`${styles.btn} ${styles.chico} ${styles.prim}`} onClick={() => void retomar(sesion)}>
                    Retomar
                  </button>
                )}
                {!ventanaPropia && (
                  <button type="button" className={`${styles.btn} ${styles.chico}`} onClick={() => nuevaSesion("aqui", origen, navegar)}>
                    Nueva sesión
                  </button>
                )}
              </span>
            </div>
          )}
        </div>
        {conTablero && ancho === "ancho" && (
          <div className={styles.columnaTablero} data-seccion-claude="tablero">
            {!tableroPlegado && <DivisorDerecho valor={anchoColumna} maximo={maxColumna} />}
            {derecha === "mods" && !tableroPlegado ? (
              <VistaMods sesion={sesion} selector={selector} onPlegar={(v) => useClaudeUi.getState().setTableroPlegado(v)} />
            ) : (
              <Tablero
                sesion={sesion}
                plegado={tableroPlegado}
                onPlegar={(v) => useClaudeUi.getState().setTableroPlegado(v)}
                selector={selector}
              />
            )}
          </div>
        )}
        {conTablero && ancho !== "ancho" && cajon && (
          <div className={`${styles.cajon} ${styles.entra}`} data-seccion-claude="tablero">
            <DivisorDerecho valor={anchoCajon} maximo={maxCajon} />
            {derecha === "mods" ? (
              <VistaMods sesion={sesion} selector={selector} onPlegar={() => setCajon(false)} cajon onCerrar={() => setCajon(false)} />
            ) : (
              <Tablero sesion={sesion} plegado={false} onPlegar={() => setCajon(false)} cajon onCerrar={() => setCajon(false)} selector={selector} />
            )}
          </div>
        )}
        {/* Debajo de la conversación y del tablero, no del panel de sesiones (`DEF-227`). */}
        {fase === "sesion" && hayVista && conConsumo && (
          <div className={styles.pie}>
            <ConsumoDeSesion sesion={sesion} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Lo que la cabecera lee de la vista (con `consumo` solo en el límite: decide qué límite se nombra). */
const CAMPOS_CABECERA: readonly (keyof VistaSesion)[] = ["id", "titulo", "estado", "capacidades"];
const consumoSiLimite = (v: VistaSesion) => (v.estado === "limite" ? v.consumo : null);

/** La cabecera del chat, suscrita solo a lo que muestra. */
function CabeceraDeSesion({ sesion, ...props }: { sesion: IdSesion } & Omit<React.ComponentProps<typeof CabeceraChat>, "vista">) {
  const vista = useVistaPor(sesion, CAMPOS_CABECERA, consumoSiLimite);
  return vista ? <CabeceraChat vista={vista} {...props} /> : null;
}

/** La barra de consumo, suscrita solo al consumo de la sesión. */
function ConsumoDeSesion({ sesion }: { sesion: IdSesion }) {
  const consumo = useVista(sesion, (v) => v.consumo);
  return consumo ? <BarraConsumo consumo={consumo} /> : null;
}

/** ¿Está la sección dentro de otra de la lista? (Para no contar dos veces.) */
function seccionAnidada(s: HTMLElement, raiz: HTMLElement): boolean {
  let p = s.parentElement;
  while (p && p !== raiz) {
    if (p.matches("[data-seccion-claude], [role='log']")) return true;
    p = p.parentElement;
  }
  return false;
}
