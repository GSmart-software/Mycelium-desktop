"use client";
/**
 * El tablero de la sesión (`FUN-XL-06`, spec § 5): la memoria de trabajo de
 * corto plazo. Una línea fija, «En curso» (en qué está Claude, `EnCurso.tsx`,
 * `FUN-M-63`), «Por decidir» (lo que Claude deja para que el
 * usuario decida, `PorDecidir.tsx`), «Para comprobar» (lo que deja para que el
 * usuario pruebe, `ParaComprobar.tsx`, `FUN-M-62`) y tres secciones en sus cajas (Decisiones,
 * Anotaciones, Fijados), lo nuevo marcado hasta que se ve, el campo del pie para
 * que el usuario escriba, Exportar a una nota y «Llevar al vault».
 *
 * Cada sección se pliega a su cabecera (con su chevrón; sigue mostrando su
 * número y lo nuevo) y Mycelium lo recuerda para todas las sesiones
 * (`claudeUiStore.seccionesPlegadas`). «Por decidir» con preguntas nuevas sin
 * ver se muestra abierta aunque esté plegada: no se pierde una decisión.
 *
 * Plegado es una tira de 44px con un ícono por sección y su número de
 * novedades; en cajón (< 900px) lleva su ×. El estado vive en
 * `stores/tableroStore.ts`; el cascarón lo monta con `PropsTablero`.
 */
import { ChevronDown, ClipboardCheck, Compass, FileOutput, Flag, Leaf, MessageCircleQuestion, PanelRightClose, PanelRightOpen, Pin, Sprout, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { abrirNota } from "@/lib/comandos/navegar";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import type { Anotacion, Decision, Fijado, Propuesta } from "@/lib/ia/sesion/tablero";
import { exportarTablero, notaPorNombre, notasTocadas, tituloDe, type Llevable } from "@/lib/llevarAlVault";
import { tabIdDeArchivo } from "@/lib/otrosArchivos";
import { rutaDeArrastreInterno } from "@/lib/consolaSoltar";
import { useTableroDestino } from "@/lib/tableroSoltar";
import { avisar, avisarFallo } from "@/stores/avisosStore";
import { useClaudeUi, type SeccionTablero } from "@/stores/claudeUiStore";
import { usePanelClaude, useVista } from "@/stores/panelClaudeStore";
import { estadoDeRuta, useTablero } from "@/stores/tableroStore";
import { useVaultStore } from "@/stores/vaultStore";
import { useVistoAlVer } from "./comun";
import { horaConDia } from "@/lib/ia/sesion/formato";
import EnCurso from "./EnCurso";
import LlevarAlVault, { type InicialLlevar } from "./LlevarAlVault";
import { SeccionParaComprobar } from "./ParaComprobar";
import { SeccionPorDecidir } from "./PorDecidir";
import styles from "./Tablero.module.css";

export type PropsTablero = {
  sesion: IdSesion;
  /** Plegado a la tira de 44px. */
  plegado: boolean;
  onPlegar: (plegado: boolean) => void;
  /** Mostrado como cajón (< 900px): con su ×. */
  cajon?: boolean;
  onCerrar?: () => void;
  /** En lugar del título «Tablero»: el selector Tablero · Mods (`components/claude/mods`). */
  selector?: ReactNode;
};

const vivo = <T extends { descartado?: number }>(x: T) => x.descartado === undefined;
const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export default function Tablero({ sesion, plegado, onPlegar, cajon, onCerrar, selector }: PropsTablero) {
  const tablero = useTablero((s) => s.tableros[sesion]);
  const cargar = useTablero((s) => s.cargar);
  const vault = useTablero((s) => s.vault);
  // Solo el título: las notas tocadas se leen al exportar (`DEF-221`).
  const tituloSesion = useVista(sesion, (v) => v.titulo);
  const plegadas = useClaudeUi((s) => s.seccionesPlegadas);
  const [tipoNuevo, setTipoNuevo] = useState<"anotacion" | "decision">("anotacion");
  const [borrador, setBorrador] = useState("");
  const [exportando, setExportando] = useState(false);

  useEffect(() => {
    void cargar(sesion);
  }, [cargar, sesion, vault]);

  const dec = useMemo(() => (tablero?.decisiones ?? []).filter(vivo), [tablero]);
  const ano = useMemo(() => (tablero?.anotaciones ?? []).filter(vivo), [tablero]);
  const fij = useMemo(() => (tablero?.fijados ?? []).filter(vivo), [tablero]);
  const pro = useMemo(() => (tablero?.propuestas ?? []).filter(vivo), [tablero]);
  const pd = useMemo(() => tablero?.porDecidir ?? [], [tablero]);
  const pdAbiertas = pd.filter((p) => p.estado === "abierta").length;
  const nPd = pd.filter((p) => !p.visto && p.estado !== "descartada").length;
  const pc = useMemo(() => (tablero?.comprobaciones ?? []).filter(vivo), [tablero]);
  const pcAbiertas = pc.filter((c) => !c.resultado);
  const nPc = pcAbiertas.filter((c) => !c.visto).length;
  const nuevosDe = (xs: { visto: boolean }[]) => xs.filter((x) => !x.visto).length;
  const propuestasNuevas = nuevosDe(pro);
  const nDec = nuevosDe(dec);
  const nAno = nuevosDe(ano);
  const nFij = nuevosDe(fij);
  const enCurso = tablero?.enCurso;
  const nEc = enCurso && !enCurso.visto ? 1 : 0;
  const nuevos = nDec + nAno + nFij + propuestasNuevas + nPd + nPc + nEc;

  const enviar = () => {
    const t = borrador.trim();
    if (!t) return;
    useTablero.getState().anotar(sesion, tipoNuevo, t);
    setBorrador("");
  };

  async function exportar() {
    if (!tablero) return;
    setExportando(true);
    try {
      const id = await exportarTablero(tablero, useTablero.getState().pendientes, tituloSesion ?? "Nueva sesión", notasTocadas(usePanelClaude.getState().sesiones[sesion]));
      avisar(`El tablero quedó en [[${tituloDe(id)}]].`);
    } catch (e) {
      avisarFallo("exportar el tablero")(e);
    } finally {
      setExportando(false);
    }
  }

  const textoNuevos = nuevos === 1 ? "1 nuevo" : `${nuevos} nuevos`;

  if (plegado && !cajon) {
    const abrir = () => onPlegar(false);
    const boton = (clase: string, Icono: typeof Flag, n: number, nombre: string) => (
      <button
        type="button"
        className={cx(styles.tiraBtn, clase)}
        onClick={abrir}
        title={`${nombre}${n ? ` · ${n} nuevos` : ""}`}
        aria-label={`${nombre}${n ? `, ${n} nuevos` : ""}. Mostrar el tablero`}
      >
        <Icono size={16} aria-hidden />
        {n > 0 && <b aria-hidden>{n}</b>}
      </button>
    );
    return (
      <aside className={cx(styles.tablero, styles.plegado)} aria-label={`Tablero${nuevos ? `, ${textoNuevos}` : ""}`} data-sesion={sesion}>
        <div className={styles.cab}>
          <button type="button" className={styles.icbtn} onClick={abrir} title="Mostrar el tablero" aria-label="Mostrar el tablero" aria-expanded={false}>
            <PanelRightOpen size={16} aria-hidden />
          </button>
        </div>
        <div className={styles.tira}>
          {enCurso && boton(styles.tiraEc, Compass, nEc, "En curso")}
          {pd.length > 0 && boton(styles.tiraPd, MessageCircleQuestion, pdAbiertas, "Por decidir")}
          {pc.length > 0 && boton(styles.tiraPc, ClipboardCheck, nPc, "Para comprobar")}
          {boton(styles.tiraDec, Flag, nDec + propuestasNuevas, "Decisiones")}
          {boton(styles.tiraAno, Leaf, nAno, "Anotaciones")}
          {boton(styles.tiraFij, Pin, nFij, "Fijados")}
        </div>
      </aside>
    );
  }

  return (
    <aside className={cx(styles.tablero, cajon && styles.cajon)} aria-label="Tablero" data-sesion={sesion}>
      <div className={styles.cab}>
        {selector ?? <h2>Tablero</h2>}
        {nuevos > 0 && <span className={styles.nuevos}>{textoNuevos}</span>}
        <button
          type="button"
          className={cx(styles.icbtn, styles.empuja)}
          onClick={() => void exportar()}
          disabled={exportando || !tablero || (dec.length + ano.length + fij.length + pc.length === 0 && !enCurso)}
          title="Exportar a una nota del vault"
          aria-label="Exportar a una nota del vault"
        >
          <FileOutput size={15} aria-hidden />
        </button>
        {cajon ? (
          <button type="button" className={styles.icbtn} onClick={onCerrar} title="Cerrar el tablero" aria-label="Cerrar el tablero">
            <X size={16} aria-hidden />
          </button>
        ) : (
          <button type="button" className={styles.icbtn} onClick={() => onPlegar(true)} title="Plegar el tablero" aria-label="Plegar el tablero" aria-expanded>
            <PanelRightClose size={16} aria-hidden />
          </button>
        )}
      </div>
      <p className={styles.memo}>
        <Sprout size={14} aria-hidden />
        <span>
          Memoria de trabajo de esta sesión. Lo que deba durar, <b>llévalo al vault</b>.
        </span>
      </p>
      <div className={styles.cuerpo}>
        {enCurso && <EnCurso sesion={sesion} enCurso={enCurso} />}
        {(() => {
          // Con preguntas nuevas sin ver, «Por decidir» se muestra aunque esté plegada.
          const plegada = plegadas.includes("por_decidir") && !pd.some((p) => p.estado === "abierta" && !p.visto);
          return (
            <SeccionPorDecidir
              sesion={sesion}
              items={pd}
              plegada={plegada}
              cabecera={(titulo, numero, nv) => (
                <CabeceraSeccion id={`tb-pd-${sesion}`} seccion="por_decidir" plegada={plegada} numero={numero} nuevos={nv}>
                  {titulo}
                </CabeceraSeccion>
              )}
            />
          );
        })()}
        {(() => {
          // Como «Por decidir»: con pasos nuevos sin ver, se muestra aunque esté plegada.
          const plegada = plegadas.includes("para_comprobar") && nPc === 0;
          return (
            <SeccionParaComprobar
              sesion={sesion}
              items={pc}
              plegada={plegada}
              cabecera={(titulo, numero, nv) => (
                <CabeceraSeccion id={`tb-pc-${sesion}`} seccion="para_comprobar" plegada={plegada} numero={numero} nuevos={nv}>
                  {titulo}
                </CabeceraSeccion>
              )}
            />
          );
        })()}
        <section className={cx(styles.sec, styles.secDec, plegadas.includes("decisiones") && styles.secPlegada)} aria-labelledby={`tb-dec-${sesion}`}>
          <CabeceraSeccion id={`tb-dec-${sesion}`} seccion="decisiones" plegada={plegadas.includes("decisiones")} numero={dec.length} nuevos={nDec + propuestasNuevas}>
            <Flag size={14} aria-hidden /> Decisiones
          </CabeceraSeccion>
          {!plegadas.includes("decisiones") && (
            <div id={`tb-dec-${sesion}-cuerpo`} className={styles.secCuerpo}>
              {dec.length === 0 ? (
                <p className={styles.vacio}>Lo que se decida en la sesión aparece aquí.</p>
              ) : (
                <ul className={styles.lista}>
                  {dec.map((d) => (
                    <ItemNota key={d.id} sesion={sesion} item={d} propuesta={pro.find((p) => p.sobre === d.id)} Icono={Flag} />
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
        <section className={cx(styles.sec, styles.secAno, plegadas.includes("anotaciones") && styles.secPlegada)} aria-labelledby={`tb-ano-${sesion}`}>
          <CabeceraSeccion id={`tb-ano-${sesion}`} seccion="anotaciones" plegada={plegadas.includes("anotaciones")} numero={ano.length} nuevos={nAno}>
            <Leaf size={14} aria-hidden /> Anotaciones
          </CabeceraSeccion>
          {!plegadas.includes("anotaciones") && (
            <div id={`tb-ano-${sesion}-cuerpo`} className={styles.secCuerpo}>
              {ano.length === 0 ? (
                <p className={styles.vacio}>Lo que haya que saber después aparece aquí.</p>
              ) : (
                <ul className={styles.lista}>
                  {ano.map((a) => (
                    <ItemNota key={a.id} sesion={sesion} item={a} propuesta={pro.find((p) => p.sobre === a.id)} Icono={Leaf} />
                  ))}
                </ul>
              )}
            </div>
          )}
        </section>
        <SeccionFijados sesion={sesion} fijados={fij} plegada={plegadas.includes("fijados")} nuevos={nFij} />
      </div>
      <form
        className={styles.escribir}
        onSubmit={(e) => {
          e.preventDefault();
          enviar();
        }}
      >
        <select value={tipoNuevo} onChange={(e) => setTipoNuevo(e.target.value as "anotacion" | "decision")} aria-label="Tipo">
          <option value="anotacion">Anotación</option>
          <option value="decision">Decisión</option>
        </select>
        <input
          value={borrador}
          onChange={(e) => setBorrador(e.target.value)}
          placeholder="Escribe algo para Claude…"
          aria-label={tipoNuevo === "decision" ? "Anotar una decisión" : "Escribir una anotación"}
        />
      </form>
    </aside>
  );
}

// ── La cabecera de una sección: se pliega y despliega ───────────────────────

/**
 * La cabecera de una caja del tablero: un botón con su chevrón que pliega o
 * despliega la sección (Enter y Espacio, como todo botón). Plegada, sigue
 * mostrando su ícono, su número y cuántos nuevos tiene.
 */
function CabeceraSeccion({
  id,
  seccion,
  plegada,
  numero,
  nuevos,
  children,
}: {
  id: string;
  seccion: SeccionTablero;
  plegada: boolean;
  numero: number;
  nuevos: number;
  children: ReactNode;
}) {
  return (
    <h3 id={id}>
      <button
        type="button"
        className={styles.secBtn}
        aria-expanded={!plegada}
        aria-controls={plegada ? undefined : `${id}-cuerpo`}
        title={plegada ? "Desplegar la sección" : "Plegar la sección"}
        onClick={() => useClaudeUi.getState().alternarSeccion(seccion)}
      >
        <ChevronDown size={13} aria-hidden className={cx(styles.chev, plegada && styles.chevPlegado)} />
        {children}
        {plegada && nuevos > 0 && <span className={styles.nvSec}>{nuevos === 1 ? "1 nuevo" : `${nuevos} nuevos`}</span>}
        <small>{numero}</small>
      </button>
    </h3>
  );
}

// ── Una decisión o una anotación ─────────────────────────────────────────────

function Autor({ autor, creado, nuevo, extra }: { autor: "usuario" | "ia"; creado: number; nuevo: boolean; extra?: string }) {
  return (
    <span className={styles.por}>
      <span className={autor === "usuario" ? styles.porTu : styles.porIa}>{autor === "usuario" ? "Tú" : "Claude"}</span>
      {extra ? ` · ${extra}` : ""} · {horaConDia(creado)}
      {nuevo && <span className={styles.nv}> · nuevo</span>}
    </span>
  );
}

function ItemNota({
  sesion,
  item,
  propuesta,
  Icono,
}: {
  sesion: IdSesion;
  item: Decision | Anotacion;
  propuesta?: Propuesta;
  Icono: typeof Flag;
}) {
  const router = useRouter();
  const [llevar, setLlevar] = useState<InicialLlevar | null>(null);
  const nuevo = !item.visto || (!!propuesta && !propuesta.visto);
  const { ref, onFocus } = useVistoAlVer<HTMLLIElement>(nuevo, () => {
    useTablero.getState().marcarVisto(sesion, item.id);
    if (propuesta) useTablero.getState().marcarVisto(sesion, propuesta.id);
  });
  const etiqueta = item.tipo === "decision" ? "Decisión" : "Anotación";

  return (
    <li
      ref={ref}
      tabIndex={0}
      onFocus={onFocus}
      className={cx(styles.it, nuevo && styles.nuevo, item.enVault && styles.envault)}
      aria-label={`${etiqueta} de ${item.autor === "usuario" ? "ti" : "Claude"}${nuevo ? ", nuevo" : ""}: ${item.texto}`}
      onKeyDown={(e) => {
        if (e.key === "Delete" && e.target === e.currentTarget) useTablero.getState().descartar(sesion, item.id);
      }}
    >
      <Icono aria-hidden />
      <div className={styles.tx}>
        <span>{item.texto}</span>
        {item.tipo === "decision" && item.pregunta && <span className={styles.porque}>Sobre «{item.pregunta}»</span>}
        {item.tipo === "decision" && item.porque && <span className={styles.porque}>Porque {item.porque}</span>}
        <Autor autor={item.autor} creado={item.creado} nuevo={nuevo} />
        {item.enVault ? (
          <button type="button" className={styles.vchip} onClick={() => abrirNota(router.replace, item.enVault!)} title="Abrir la nota">
            <i className={styles.vnodo} aria-hidden />
            <span>
              En el vault: [[{tituloDe(item.enVault)}]]
              {item.enVault.includes("/") ? ` · ${item.enVault.slice(0, item.enVault.lastIndexOf("/") + 1)}` : ""}
            </span>
          </button>
        ) : llevar ? (
          <LlevarAlVault sesion={sesion} item={item as Llevable} inicial={llevar} onCerrar={() => setLlevar(null)} />
        ) : (
          <>
            {propuesta && (
              <div className={styles.propone}>
                Claude propone agregarla a [[{propuesta.destino.replace(/^\[\[|\]\]$/g, "")}]]. {propuesta.texto}
                <div className={styles.acc}>
                  <button
                    type="button"
                    className={styles.pildora}
                    onClick={() => {
                      const destino = notaPorNombre(propuesta.destino);
                      setLlevar(destino ? { modo: "agregar", destino } : { modo: "nueva" });
                    }}
                  >
                    Llevar
                  </button>
                  <button type="button" className={cx(styles.pildora, styles.pildoraTenue)} onClick={() => useTablero.getState().descartar(sesion, propuesta.id)}>
                    Ahora no
                  </button>
                </div>
              </div>
            )}
            {!propuesta && (
              <div className={styles.acc}>
                <button type="button" className={styles.pildora} onClick={() => setLlevar({ modo: "nueva" })}>
                  <Sprout size={12} aria-hidden /> Llevar al vault
                </button>
              </div>
            )}
          </>
        )}
      </div>
      <button
        type="button"
        className={styles.quitar}
        onClick={() => useTablero.getState().descartar(sesion, item.id)}
        title="Descartar (queda en el historial)"
        aria-label={`Descartar: ${item.texto}`}
      >
        <X size={12} aria-hidden />
      </button>
    </li>
  );
}

// ── Fijados ──────────────────────────────────────────────────────────────────

function SeccionFijados({ sesion, fijados, plegada, nuevos }: { sesion: IdSesion; fijados: Fijado[]; plegada: boolean; nuevos: number }) {
  const notas = fijados.filter((f) => f.tipo === "fijado_nota");
  const mensajes = fijados.filter((f) => f.tipo === "fijado_mensaje");
  const destinoArbol = useTableroDestino((s) => s.sesion === sesion);
  const [sobre, setSobre] = useState(false);
  const activo = destinoArbol || sobre;

  return (
    <section
      className={cx(styles.sec, styles.secFij, activo && styles.soltar, plegada && !activo && styles.secPlegada)}
      aria-labelledby={`tb-fij-${sesion}`}
      data-tablero-soltar={sesion}
      onDragOver={(e) => {
        if (rutaDeArrastreInterno(e.dataTransfer, false) === null) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "link";
        setSobre(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setSobre(false);
      }}
      onDrop={(e) => {
        setSobre(false);
        const ruta = rutaDeArrastreInterno(e.dataTransfer, true);
        if (!ruta) return;
        e.preventDefault();
        useTablero.getState().fijarNota(sesion, ruta);
      }}
    >
      <CabeceraSeccion id={`tb-fij-${sesion}`} seccion="fijados" plegada={plegada} numero={fijados.length} nuevos={nuevos}>
        <Pin size={14} aria-hidden /> Fijados
      </CabeceraSeccion>
      {plegada ? (
        activo && <p className={styles.soltarAviso}>Suelta para fijar</p>
      ) : (
        <div id={`tb-fij-${sesion}-cuerpo`} className={styles.secCuerpo}>
          <p className={styles.exp}>Tú fijas y desfijas todo. Claude solo agrega lo que recomienda mirar y quita lo suyo.</p>
          {activo && <p className={styles.soltarAviso}>Suelta para fijar</p>}
          {fijados.length === 0 && !activo && <p className={styles.vacio}>Arrastra una nota aquí, o fíjala desde el explorador o la conversación.</p>}
          {notas.length > 0 && (
            <>
              <p className={styles.sub}>Notas y archivos</p>
              <ul className={styles.lista}>
                {notas.map((f) => (
                  <ItemFijado key={f.id} sesion={sesion} f={f} />
                ))}
              </ul>
            </>
          )}
          {mensajes.length > 0 && (
            <>
              <p className={styles.sub}>Mensajes</p>
              <ul className={styles.lista}>
                {mensajes.map((f) => (
                  <ItemFijado key={f.id} sesion={sesion} f={f} />
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}

function ItemFijado({ sesion, f }: { sesion: IdSesion; f: Fijado }) {
  const router = useRouter();
  // El estado se recalcula con el árbol: la papelera y lo que existe los sabe el índice.
  useVaultStore((s) => s.notas);
  useVaultStore((s) => s.papelera);
  useVaultStore((s) => s.otros);
  const nuevo = !f.visto || (f.tipo === "fijado_nota" && !!f.renombradaDesde);
  const { ref, onFocus } = useVistoAlVer<HTMLLIElement>(nuevo, () => useTablero.getState().marcarVisto(sesion, f.id));
  const desfijar = () =>
    f.tipo === "fijado_nota" ? useTablero.getState().desfijarNota(sesion, f.ruta) : useTablero.getState().desfijarMensaje(sesion, f.mensaje);
  const deIa = f.autor === "ia";
  const pin = <Pin aria-hidden className={deIa ? styles.pinIa : styles.pinTu} />;

  if (f.tipo === "fijado_mensaje") {
    return (
      <li
        ref={ref}
        tabIndex={0}
        onFocus={onFocus}
        className={cx(styles.it, nuevo && styles.nuevo)}
        aria-label={`Mensaje fijado: ${f.extracto}`}
        onKeyDown={(e) => {
          if (e.key === "Delete" && e.target === e.currentTarget) desfijar();
        }}
      >
        {pin}
        <div className={styles.tx}>
          <span className={styles.extracto}>{f.extracto}</span>
          <Autor autor={f.autor} creado={f.creado} nuevo={nuevo} />
        </div>
        <button type="button" className={styles.quitar} onClick={desfijar} title="Desfijar" aria-label="Desfijar el mensaje">
          <X size={12} aria-hidden />
        </button>
      </li>
    );
  }

  const estado = estadoDeRuta(f.ruta);
  const titulo = tituloDe(f.ruta);
  const enPapelera = estado === "en_papelera";
  const abrir = () => {
    if (estado !== "ok") return;
    const esNota = useVaultStore.getState().notas.some((n) => n.id === f.ruta);
    abrirNota(router.replace, esNota ? f.ruta : tabIdDeArchivo(f.ruta));
  };
  const restaurar = () => {
    const item = useVaultStore.getState().papelera.find((p) => p.rutaOriginal === f.ruta || p.notaId === f.ruta);
    if (item) void useVaultStore.getState().restoreNota(item.notaId).catch(avisarFallo(`restaurar «${titulo}»`));
  };

  return (
    <li
      ref={ref}
      tabIndex={0}
      onFocus={onFocus}
      className={cx(styles.it, nuevo && styles.nuevo, estado !== "ok" && styles.ido)}
      aria-label={`${deIa ? "Fijada por Claude para mirar" : "Fijada por ti"}: ${titulo}${estado === "en_papelera" ? ", en la papelera" : estado === "no_existe" ? ", ya no existe" : ""}`}
      onKeyDown={(e) => {
        if (e.key === "Delete" && e.target === e.currentTarget) desfijar();
        else if (e.key === "Enter" && e.target === e.currentTarget) abrir();
      }}
    >
      {pin}
      <div className={styles.tx}>
        <button type="button" className={cx(styles.enlace, styles.titulo)} onClick={abrir} disabled={estado !== "ok"} title={f.ruta}>
          [[{titulo}]]
        </button>
        {f.renombradaDesde && estado === "ok" && <span className={styles.por}>renombrada desde «{tituloDe(f.renombradaDesde)}»</span>}
        {enPapelera && (
          <span className={styles.estadoN}>
            En la papelera de Mycelium ·
            <button type="button" onClick={restaurar}>
              Restaurar
            </button>
          </span>
        )}
        {estado === "no_existe" && <span className={styles.estadoN}>Ya no existe</span>}
        <Autor autor={f.autor} creado={f.creado} nuevo={nuevo} extra={deIa && f.motivo ? `para mirar: «${f.motivo}»` : undefined} />
      </div>
      <button type="button" className={styles.quitar} onClick={desfijar} title="Desfijar" aria-label={`Desfijar ${titulo}`}>
        <X size={12} aria-hidden />
      </button>
    </li>
  );
}
