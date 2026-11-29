"use client";

import { navegarFilas } from "@/lib/teclado/listaDom";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import {
  NOMBRE_OP,
  estadoCanal,
  vistaActividad,
  type Entrada,
  type EntradaVista,
  type EstadoCanal,
  type Objetivo,
} from "@/lib/actividadIa";
import { archivoDeEntrada, existe, partirEfecto, rutaVigente, textoDeEnlace } from "@/lib/actividadEnlaces";
import { dondeAbrirClic, type DondeAbrir } from "@/lib/enlacesExternos";
import { describir, esDelDiccionario, motivoSinDeshacer } from "@/lib/deshacerIa";
import { agruparPorSesion, hace, venceEn, vigentes, type GrupoActividad } from "@/lib/sesionesIa";
import { useSesionesIaStore } from "@/stores/sesionesIaStore";
import { CALENDAR_TAB_ID, GRAPH_TAB_ID } from "@/lib/pestanas";
import { fechaLocal, horaLocal } from "@/lib/recordatorios";
import { useActividadIaStore } from "@/stores/actividadIaStore";
import { hayAvisoInstrucciones, useInstruccionesIaStore } from "@/stores/instruccionesIaStore";
import { usePanelLayoutStore } from "@/stores/panelLayoutStore";
import { avisar } from "@/stores/avisosStore";
import { usePrefsVaultStore } from "@/stores/prefsVaultStore";
import { useRecordatoriosStore } from "@/stores/recordatoriosStore";
import { useTabsStore } from "@/stores/tabsStore";
import { useUiStore } from "@/stores/uiStore";
import { useVaultSessionStore } from "@/stores/vaultSessionStore";
import { useVaultStore } from "@/stores/vaultStore";
import styles from "./ActividadPanel.module.css";

/**
 * El registro de actividad de la IA (`FUN-L-09`, Parte 2; spec en
 * `docs/features/mcp-control.md` § 2.3): lo que hizo Claude Code por el MCP de
 * control —operación, momento, efecto—, con «Ir» a lo afectado, «Deshacer»
 * donde se puede, lo que falló, y arriba el estado del canal.
 *
 * Es lo que permite que lo reversible no pregunte: se ve y se deshace acá.
 *
 * Desde `FUN-L-31`, la cabecera lista las sesiones de IA conectadas (su tarea
 * y sus reservas) y el registro se agrupa por sesión, bajo su tarea.
 */
export function ActividadPanel() {
  const entradas = useActividadIaStore((s) => s.entradas);
  const sesiones = useSesionesIaStore((s) => s.sesiones);
  const vista = useMemo(() => vistaActividad(entradas), [entradas]);
  const grupos = useMemo(() => agruparPorSesion(vista, sesiones), [vista, sesiones]);
  // Para los enlaces a los archivos (`DEF-219`): dónde está hoy cada uno y si
  // sigue en el vault. Una vez por panel, no por fila.
  const notas = useVaultStore((s) => s.notas);
  const otros = useVaultStore((s) => s.otros);
  const contexto = useMemo<ContextoEnlaces>(
    () => ({
      entradas,
      notas: new Set(notas.map((n) => n.id)),
      otros: new Set(otros.map((o) => o.ruta)),
    }),
    [entradas, notas, otros],
  );
  // Para saber si lo borrado sigue en la papelera (el Deshacer de un borrar).
  useEffect(() => {
    void useVaultStore.getState().loadPapelera().catch(() => {});
  }, []);

  return (
    <div className={styles.panel}>
      <AvisoInstrucciones />
      <Canal />
      {vista.length === 0 ? (
        <p className={styles.vacio}>
          Todavía no hay actividad. Lo que Claude Code haga en Mycelium —abrir notas, agendar o cambiar
          recordatorios, renombrar, mover o mandar a la papelera, agregar o quitar palabras del diccionario
          del vault— aparece aquí, con <strong>Deshacer</strong> donde se pueda.
        </p>
      ) : (
        <div
          className={styles.grupos}
          // ↑ ↓ entre las entradas, ← → entre sus botones (`FUN-XL-04`, Parte 7).
          // `data-lista`: teclear el comienzo de una entrada salta a ella (`tecleoDom.ts`).
          data-lista="li"
          onKeyDown={(e) => navegarFilas(e, e.currentTarget, "li")}
        >
          {grupos.map((g) => (
            <Grupo key={g.clave} grupo={g} contexto={contexto} />
          ))}
        </div>
      )}
    </div>
  );
}

// ── Las instrucciones de IA desactualizadas (`FUN-S-45`) ────────────────────

/**
 * Arriba de todo, cuando las instrucciones de IA del vault son más viejas que
 * las que trae Mycelium: la IA no conoce lo nuevo. «Actualizar» hace lo mismo
 * que el botón de Configuración → Vault (el mismo store); «Ahora no» lo
 * pospone hasta la próxima vez que se abra el vault. Si son MÁS NUEVAS (el
 * vault se actualizó desde un Mycelium posterior), solo una nota, sin marca en
 * el rail: regenerar desde acá las bajaría de versión, y lo que conviene es
 * actualizar la app.
 */
function AvisoInstrucciones() {
  const ruta = useInstruccionesIaStore((s) => s.ruta);
  const estado = useInstruccionesIaStore((s) => s.estado);
  const pospuesta = useInstruccionesIaStore((s) => s.pospuesta);
  const actualizando = useInstruccionesIaStore((s) => s.actualizando);
  const abrirAjustes = useUiStore((s) => s.abrirAjustes);

  // Al abrir el panel se relee: pudieron cambiar por fuera.
  useEffect(() => {
    void useInstruccionesIaStore.getState().comprobar();
  }, []);

  if (estado?.situacion === "mas-nuevas") {
    return (
      <section className={styles.instruccionesNota} aria-label="Instrucciones de IA">
        <p>
          Las instrucciones de IA de este vault son de la v{estado.instalada}, más nuevas que las que trae
          esta versión de Mycelium (v{estado.disponible}): se generaron con una posterior. Puede que la IA
          mencione algo que esta app todavía no tiene; actualiza Mycelium para estar a la par.
        </p>
      </section>
    );
  }
  if (!hayAvisoInstrucciones({ ruta, estado, pospuesta }) || !estado) return null;

  const actualizar = async () => {
    try {
      avisar(await useInstruccionesIaStore.getState().actualizar());
    } catch (e) {
      avisar(`No se pudieron actualizar las instrucciones de IA: ${(e as Error)?.message ?? String(e)}`);
    }
  };

  return (
    <section className={styles.instrucciones} role="status" aria-labelledby="aviso-instrucciones-ia">
      <p id="aviso-instrucciones-ia" className={styles.instruccionesTitulo}>
        <span className={styles.punto} aria-hidden />
        Instrucciones de IA desactualizadas
      </p>
      <p className={styles.canalDetalle}>
        Las instrucciones de IA de este vault son de la v{estado.instalada}; Mycelium trae la v{estado.disponible}.
        Hasta que las actualices, la IA no conoce lo nuevo: puede faltarle alguna herramienta o no saber usarla.
        {estado.mezcladas ? " Los archivos tienen versiones mezcladas: se toma la más vieja." : ""}
      </p>
      <div className={styles.acciones}>
        <button type="button" className={styles.boton} onClick={() => void actualizar()} disabled={actualizando}>
          {actualizando ? "Actualizando…" : "Actualizar"}
        </button>
        <button
          type="button"
          className={styles.botonSecundario}
          onClick={() => useInstruccionesIaStore.getState().posponer()}
          disabled={actualizando}
          title="Vuelve a avisar la próxima vez que abras este vault"
        >
          Ahora no
        </button>
        <button type="button" className={styles.enlace} onClick={() => abrirAjustes("vault")}>
          Ver en Configuración
        </button>
      </div>
    </section>
  );
}

// ── Un grupo: lo que hizo una sesión ────────────────────────────────────────

function Grupo({ grupo: g, contexto }: { grupo: GrupoActividad; contexto: ContextoEnlaces }) {
  const titulo = g.sesion === null ? "Sin sesión identificada" : (g.tarea ?? "Sin tarea declarada");
  return (
    <section className={styles.grupo} aria-label={`${titulo}: lo que hizo, de lo más nuevo a lo más viejo`}>
      <header className={styles.grupoCabecera}>
        <span className={styles.grupoTarea} data-sin-tarea={g.sesion !== null && g.tarea === null ? true : undefined}>
          {titulo}
        </span>
        {g.sesion !== null && (
          <span className={styles.grupoMeta} title={g.conectada ? "La sesión sigue conectada" : "La sesión ya terminó"}>
            {g.sesion}
            {g.conectada ? " · conectada" : ""}
          </span>
        )}
      </header>
      <ul className={styles.lista}>
        {g.entradas.map((e) => (
          <Fila key={e.id} entrada={e} contexto={contexto} />
        ))}
      </ul>
    </section>
  );
}

// ── Las sesiones conectadas ─────────────────────────────────────────────────

function Sesiones({ ahora }: { ahora: number }) {
  const sesiones = useSesionesIaStore((s) => s.sesiones);
  const reservas = useSesionesIaStore((s) => s.reservas);
  const lista = useMemo(() => Object.values(sesiones).sort((a, b) => a.inicio - b.inicio), [sesiones]);
  if (lista.length === 0) return null;
  const vivas = vigentes(reservas, ahora);
  return (
    <ul className={styles.sesiones} aria-label="Sesiones de IA conectadas">
      {lista.map((s) => {
        const suyas = vivas.filter((r) => r.sesion === s.id);
        return (
          <li key={s.id} className={styles.sesion}>
            <span className={styles.sesionTarea} data-sin-tarea={s.tarea === null ? true : undefined}>
              {s.tarea ?? "Sin tarea declarada"}
            </span>
            <span className={styles.sesionMeta}>
              {s.id} · conectada {hace(ahora - s.inicio)}
              {s.ultimaActividad !== null ? ` · habló ${hace(ahora - s.ultimaActividad)}` : ""}
            </span>
            {suyas.length > 0 && (
              <span className={styles.sesionReservas}>
                Reservó:{" "}
                {suyas.map((r, i) => (
                  <span key={r.objetivo.ruta} title={`«${r.motivo}» · ${venceEn(r.vence - ahora)}`}>
                    {i > 0 ? ", " : ""}
                    {r.objetivo.ruta}
                    {r.objetivo.clase === "carpeta" ? "/" : ""}
                  </span>
                ))}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ── El canal ────────────────────────────────────────────────────────────────

const TEXTO_CANAL: Record<EstadoCanal, { titulo: string; detalle: string }> = {
  apagado: {
    titulo: "Control apagado",
    detalle: "Claude Code no puede operar Mycelium en este vault. Leer y escribir sus archivos lo puede hacer de todos modos.",
  },
  encendido: {
    titulo: "Control encendido",
    detalle: "Esperando a Claude Code: lo toma al abrir una sesión nueva en este vault.",
  },
  conectado: { titulo: "Conectado", detalle: "" },
  error: { titulo: "El canal no se abrió", detalle: "" },
};

function haceCuanto(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "hace un momento";
  return min === 1 ? "hace 1 minuto" : `hace ${min} minutos`;
}

function Canal() {
  const encendido = usePrefsVaultStore((s) => s.prefs.controlIa);
  const errorCanal = useActividadIaStore((s) => s.errorCanal);
  const ultimoPedido = useActividadIaStore((s) => s.ultimoPedido);
  const ruta = useVaultSessionStore((s) => s.rutaActual);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const conectadas = useSesionesIaStore((s) => Object.keys(s.sesiones).length);
  const [tic, setTic] = useState(() => Date.now());
  const [cambiando, setCambiando] = useState(false);

  // «Conectado» vence solo: se recalcula cada medio minuto. Un pedido nuevo
  // es más reciente que el último tic, así que cuenta como «ahora». De paso se
  // olvida lo vencido (reservas, sesiones que nunca se anunciaron).
  useEffect(() => {
    const t = window.setInterval(() => {
      setTic(Date.now());
      useSesionesIaStore.getState().podar();
    }, 30_000);
    return () => window.clearInterval(t);
  }, []);
  const ahora = Math.max(tic, ultimoPedido ?? 0);

  const estado = estadoCanal(encendido, errorCanal, ultimoPedido, ahora, conectadas);
  const { titulo } = TEXTO_CANAL[estado];
  const detalle =
    estado === "conectado" && conectadas > 0
      ? conectadas === 1
        ? "Una sesión de Claude Code conectada."
        : `${conectadas} sesiones de Claude Code conectadas.`
      : estado === "conectado" && ultimoPedido !== null
      ? `Claude Code habló ${haceCuanto(ahora - ultimoPedido)}.`
      : estado === "error"
        ? (errorCanal ?? "")
        : TEXTO_CANAL[estado].detalle;

  const encender = async () => {
    if (!ruta) return;
    setCambiando(true);
    try {
      const { cambiarControl } = await import("@/lib/mcpControl");
      avisar(await cambiarControl(ruta, true));
    } catch (e) {
      avisar(`No se pudo encender el control: ${(e as Error)?.message ?? String(e)}`);
    } finally {
      setCambiando(false);
    }
  };

  return (
    <section className={styles.canal} data-estado={estado} aria-live="polite">
      <p className={styles.canalTitulo}>
        <span className={styles.punto} aria-hidden />
        {titulo}
      </p>
      {detalle && <p className={styles.canalDetalle}>{detalle}</p>}
      {estado === "conectado" && <Sesiones ahora={ahora} />}
      {(estado === "apagado" || estado === "error") && (
        <div className={styles.acciones}>
          <button type="button" className={styles.boton} onClick={() => void encender()} disabled={cambiando || !ruta}>
            {estado === "apagado" ? (cambiando ? "Encendiendo…" : "Encender") : cambiando ? "Reintentando…" : "Reintentar"}
          </button>
          <button type="button" className={styles.botonSecundario} onClick={() => setSettingsOpen(true)}>
            Configuración
          </button>
        </div>
      )}
    </section>
  );
}

// ── Una entrada ─────────────────────────────────────────────────────────────

/**
 * Las palabras del diccionario del vault, al día: el Deshacer de un agregar o
 * un quitar de la IA se apaga si después alguien las cambió. Solo se lee si la
 * entrada lo necesita (`activo`); `null` mientras no se leyó.
 */
function usePalabrasDelVault(activo: boolean): ReadonlySet<string> | null {
  const [palabras, setPalabras] = useState<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (!activo) return;
    let vivo = true;
    let baja: (() => void) | null = null;
    void import("@/lib/ortografia/corrector").then((c) => {
      if (!vivo) return;
      const cargar = () =>
        c
          .palabrasDe("vault")
          .then((p) => vivo && setPalabras(new Set(p)))
          .catch(() => {});
      void cargar();
      baja = c.suscribirPersonales(() => void cargar());
    });
    return () => {
      vivo = false;
      baja?.();
    };
  }, [activo]);
  return activo ? palabras : null;
}

/** «10:42», «ayer 10:42» o «3 oct 10:42», en la hora local. */
function momentoCorto(iso: string): string {
  const d = new Date(iso);
  const hoy = fechaLocal(new Date());
  const dia = fechaLocal(d);
  const hora = horaLocal(d);
  if (dia === hoy) return hora;
  const ayer = new Date();
  ayer.setDate(ayer.getDate() - 1);
  if (dia === fechaLocal(ayer)) return `ayer ${hora}`;
  return `${d.toLocaleDateString("es", { day: "numeric", month: "short" })} ${hora}`;
}

const ETIQUETA_RESULTADO = { fallo: "Falló", rechazado: "Rechazado" } as const;

/** Lo que necesita una fila para enlazar su archivo (`DEF-219`). */
type ContextoEnlaces = {
  /** El registro entero, en el orden del archivo: para seguir renombres y movimientos. */
  entradas: readonly Entrada[];
  /** Los ids de las notas del vault. */
  notas: ReadonlySet<string>;
  /** Las rutas de los archivos que no son notas (los del visor). */
  otros: ReadonlySet<string>;
};

/**
 * El nombre de una nota o un archivo del registro, como un `[[enlace]]`
 * (`DEF-219`): clic lo abre en el panel activo, Ctrl+clic al lado, clic medio
 * en segundo plano; con el teclado, Enter. Si ya no existe, atenuado, tachado
 * y sin abrir.
 */
function EnlaceArchivo({
  id,
  texto,
  vivo,
  abrir,
}: {
  id: string;
  texto: string;
  vivo: boolean;
  abrir: (id: string, donde: DondeAbrir) => void;
}) {
  if (!vivo) {
    return (
      <span className={styles.enlaceArchivo} data-falta title="Ya no existe">
        {texto}
      </span>
    );
  }
  const ruta = id.startsWith("archivo:") ? id.slice("archivo:".length) : id;
  return (
    <a
      className={styles.enlaceArchivo}
      href={`#wikilink:${encodeURIComponent(id)}`}
      title={`${ruta} · Ctrl+clic: al lado · clic medio: en segundo plano`}
      onClick={(ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        abrir(id, dondeAbrirClic(ev));
      }}
      onAuxClick={(ev) => {
        if (ev.button !== 1) return;
        ev.preventDefault();
        ev.stopPropagation();
        abrir(id, "fondo");
      }}
    >
      {texto}
    </a>
  );
}

function Fila({ entrada: e, contexto }: { entrada: EntradaVista; contexto: ContextoEnlaces }) {
  const router = useRouter();
  const deshecha = e.deshechaEn !== null;
  // El archivo que nombra la entrada, donde está hoy y si sigue (`DEF-219`).
  const archivo = useMemo(() => {
    if (e.resultado !== "hecho") return null;
    const original = archivoDeEntrada(e);
    if (!original) return null;
    const vigente = rutaVigente(original, contexto.entradas, e.id);
    return { original, vigente, vivo: existe(vigente, contexto.notas, contexto.otros) };
  }, [e, contexto]);
  const partes = archivo ? (partirEfecto(e.efecto, archivo.original) ?? partirEfecto(e.efecto, archivo.vigente)) : null;
  const [deshaciendo, setDeshaciendo] = useState(false);
  // Se recalcula con el calendario y el vault: si lo que dejó la operación
  // cambió después, deshacer pisaría ese cambio, así que el botón queda
  // deshabilitado con el motivo. Con los dos alcances juntos (`FUN-M-60`): los
  // ids no se repiten entre los del vault y los personales.
  const archivoCal = useRecordatoriosStore((s) => s.vista);
  const notas = useVaultStore((s) => s.notas);
  const carpetas = useVaultStore((s) => s.carpetas);
  const papelera = useVaultStore((s) => s.papelera);
  const diccionario = usePalabrasDelVault(!deshecha && e.deshacer !== undefined && esDelDiccionario(e.deshacer));
  const motivoNo = useMemo(() => {
    if (!e.deshacer || deshecha) return null;
    return motivoSinDeshacer(
      e.deshacer,
      archivoCal,
      {
        notas: new Set(notas.map((n) => n.id)),
        carpetas: new Set(carpetas.map((c) => c.id)),
        papelera: new Set(papelera.map((p) => p.notaId)),
      },
      diccionario,
    );
  }, [e.deshacer, deshecha, archivoCal, notas, carpetas, papelera, diccionario]);

  const ir = (o: Objetivo) => {
    const tabs = useTabsStore.getState();
    if (o.tipo === "bandeja_personal") {
      // Fuera del vault (`FUN-S-40`): se abre en su pestaña, creándola si falta.
      void import("@/lib/bandejaPersonalPestana")
        .then(({ abrirBandejaPersonal }) => abrirBandejaPersonal())
        .then((id) => router.replace(`/workspace?note=${encodeURIComponent(id)}`));
      return;
    }
    if (o.tipo === "papelera") {
      const layout = usePanelLayoutStore.getState();
      if (layout.activeSection !== "trash") layout.toggleSection("trash");
      return;
    }
    if (o.tipo === "carpeta") {
      const { carpetas: todas } = useVaultStore.getState();
      if (!todas.some((c) => c.id === o.ruta)) {
        avisar(`La carpeta «${o.ruta}» ya no existe (puede haberse renombrado, movido o borrado).`);
        return;
      }
      // Desplegar la carpeta y las de arriba, y mostrar el explorador.
      const expandir: Record<string, boolean> = {};
      const partes = o.ruta.split("/");
      for (let i = 1; i <= partes.length; i++) expandir[partes.slice(0, i).join("/")] = true;
      useVaultStore.setState((s) => ({ expanded: { ...s.expanded, ...expandir } }));
      const layout = usePanelLayoutStore.getState();
      if (layout.activeSection !== "explorer") layout.toggleSection("explorer");
      return;
    }
    if (o.tipo === "recordatorio") {
      if (!useRecordatoriosStore.getState().vista.recordatorios.some((r) => r.id === o.id)) {
        avisar("Ese recordatorio ya no está en el calendario.");
        return;
      }
      useRecordatoriosStore.getState().enfocar(o.fecha, o.id);
    }
    // Una nota o un archivo, donde está hoy (`DEF-219`): si el registro la
    // renombró o la movió después, la ruta nueva.
    const id =
      o.tipo === "nota" ? (archivo?.vigente ?? o.ruta) : o.tipo === "grafo" ? GRAPH_TAB_ID : CALENDAR_TAB_ID;
    if (o.tipo === "nota" && !(archivo?.vivo ?? useVaultStore.getState().notas.some((n) => n.id === o.ruta))) {
      avisar(`«${o.ruta}» ya no existe (puede haberse renombrado o borrado).`);
      return;
    }
    tabs.openNote(id);
    router.replace(`/workspace?note=${encodeURIComponent(id)}`);
  };

  /** Abrir el archivo del enlace con el gesto del clic, como un `[[enlace]]`. */
  const abrirArchivo = (id: string, donde: DondeAbrir) => {
    const tabs = useTabsStore.getState();
    if (donde === "fondo") {
      tabs.openNoteBackground(id);
      return;
    }
    if (donde === "pestana") tabs.splitPaneWithNota(id, tabs.activePaneId, "right");
    else tabs.openNote(id);
    router.replace(`/workspace?note=${encodeURIComponent(id)}`);
  };

  const deshacer = async () => {
    setDeshaciendo(true);
    try {
      const { deshacerEntrada } = await import("@/lib/deshacerIa");
      const r = await deshacerEntrada(e);
      avisar(r.ok ? `Deshecho: ${r.texto}` : r.texto);
    } finally {
      setDeshaciendo(false);
    }
  };

  return (
    <li className={styles.fila} data-resultado={e.resultado} data-deshecha={deshecha || undefined}>
      <p className={styles.cabecera}>
        <span className={styles.op}>{NOMBRE_OP[e.op] ?? e.op}</span>
        {e.resultado !== "hecho" && (
          <span className={styles.marca}>
            {ETIQUETA_RESULTADO[e.resultado]}
            {e.codigo ? ` · ${e.codigo}` : ""}
          </span>
        )}
        <time className={styles.momento} dateTime={e.momento}>
          {momentoCorto(e.momento)}
        </time>
      </p>
      {archivo && partes ? (
        <p className={styles.efecto}>
          {partes.antes}
          <EnlaceArchivo id={archivo.vigente} texto={partes.nombre} vivo={archivo.vivo} abrir={abrirArchivo} />
          {partes.despues}
        </p>
      ) : (
        <>
          <p className={styles.efecto}>{e.efecto}</p>
          {archivo && (
            <p className={styles.efecto}>
              <EnlaceArchivo
                id={archivo.vigente}
                texto={textoDeEnlace(archivo.vigente)}
                vivo={archivo.vivo}
                abrir={abrirArchivo}
              />
            </p>
          )}
        </>
      )}
      {deshecha && <p className={styles.deshecho}>Deshecho a las {horaLocal(new Date(e.deshechaEn!))}.</p>}
      {e.resultado === "hecho" && (e.objetivo || (e.deshacer && !deshecha)) && (
        <div className={styles.acciones}>
          {e.objetivo && !deshecha && (
            <button type="button" className={styles.botonSecundario} onClick={() => ir(e.objetivo!)}>
              Ir
            </button>
          )}
          {e.deshacer && !deshecha && (
            <button
              type="button"
              className={styles.boton}
              title={motivoNo ? `No se puede deshacer: ${motivoNo}` : `Deshacer: ${describir(e.deshacer)}`}
              disabled={motivoNo !== null || deshaciendo}
              onClick={() => void deshacer()}
            >
              {deshaciendo ? "Deshaciendo…" : "Deshacer"}
            </button>
          )}
        </div>
      )}
      {motivoNo && e.resultado === "hecho" && <p className={styles.sinDeshacer}>No se puede deshacer: {motivoNo}.</p>}
    </li>
  );
}
