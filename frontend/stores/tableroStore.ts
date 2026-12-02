import { create } from "zustand";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import type { AccionTablero, Pendiente, TableroSesion } from "@/lib/ia/sesion/tablero";
import {
  agregarNota,
  agregarPendiente as agregarPendienteL,
  aplicarIa as aplicarIaL,
  comprobacionesDe,
  completarPendiente,
  contextoParaRetomar,
  descartar as descartarL,
  descartarPorDecidir as descartarPorDecidirL,
  desfijarNota,
  fijadoDe,
  fijarMensaje as fijarMensajeL,
  fijarNota as fijarNotaL,
  idSesionValido,
  marcarComprobacion as marcarComprobacionL,
  marcarEnVault as marcarEnVaultL,
  marcarVisto as marcarVistoL,
  mensajeFijado,
  normalizarRuta,
  pendientesDeArchivo,
  porDecidirAbiertas,
  porDecidirDe,
  reabrirComprobacion as reabrirComprobacionL,
  responderPorDecidir as responderPorDecidirL,
  seguirRuta,
  tableroDeArchivo,
  tableroVacio,
  verEnCurso as verEnCursoL,
  type Contexto,
  type EstadoRuta,
} from "@/lib/ia/sesion/tableroLogica";
import { alCambiarRuta } from "@/lib/seguirRutas";
import { avisar } from "@/stores/avisosStore";
import { useTabsStore, allLeaves } from "@/stores/tabsStore";
import { useVaultSessionStore } from "@/stores/vaultSessionStore";
import { useVaultStore } from "@/stores/vaultStore";

/**
 * El tablero de cada sesión y los pendientes del vault (`FUN-XL-06`, spec § 5 y
 * § 4.10). Las reglas viven en `lib/ia/sesion/tableroLogica.ts`; acá están el
 * estado, la persistencia y quién lo llama:
 *
 * - **Persistencia por vault, en la carpeta de datos de la app** (no en el
 *   vault): comandos `tablero_claude_leer` / `tablero_claude_escribir`
 *   (`tablero_claude.rs`), que guardan `tableros/<sesion>.json` y
 *   `pendientes.json` en la carpeta de ese vault. Un tablero se carga al
 *   pedirlo (`cargar`), se valida (`tableroDeArchivo`) y se guarda diferido
 *   después de cada cambio.
 * - **El contexto para retomar** (`FUN-M-63`): cada tablero se guarda con
 *   `contexto`, el tablero entero en texto (`contextoParaRetomar`, con los
 *   pendientes abiertos). Rust se lo da al complemento cuando Claude compacta o
 *   retoma la sesión (`GET /tablero` del canal); por eso, cuando cambian los
 *   pendientes, se vuelven a guardar los tableros cargados.
 * - **Las rutas fijadas siguen a su nota** cuando se renombra o se mueve
 *   (`lib/seguirRutas.ts`), en los tableros que esta ventana tiene cargados.
 * - **La sesión de Claude «actual»** para el menú del explorador: la pestaña de
 *   Claude enfocada o la última usada (`ultimaSesion`).
 */
type Estado = {
  tableros: Record<IdSesion, TableroSesion>;
  pendientes: Pendiente[];
  /** Cuántos elementos nuevos (no vistos) tiene el tablero de una sesión. */
  nuevos: (sesion: IdSesion) => number;

  // ── Agregado por la rama del tablero ──
  /** El vault cuyo estado está cargado. */
  vault: string | null;
  /** La última pestaña de Claude que estuvo activa (para el menú del explorador). */
  ultimaSesion: IdSesion | null;
  /** Carga el tablero de una sesión desde el vault (una vez). */
  cargar: (sesion: IdSesion) => Promise<void>;
  /** El usuario anota algo (Anotación o Decisión). */
  anotar: (sesion: IdSesion, tipo: "anotacion" | "decision", texto: string) => void;
  /** Descarta un elemento (queda en el archivo, no se ve). */
  descartar: (sesion: IdSesion, id: string) => void;
  marcarVisto: (sesion: IdSesion, id: string) => void;
  /** El elemento se llevó al vault, a la nota `ruta`. */
  marcarEnVault: (sesion: IdSesion, id: string, ruta: string) => void;
  /** Fija una nota o archivo por su ruta (el usuario). */
  fijarNota: (sesion: IdSesion, ruta: string) => void;
  /** Desfija una ruta (el usuario: cualquier cosa). */
  desfijarNota: (sesion: IdSesion, ruta: string) => void;
  /** ¿Está fijada esta ruta en el tablero de la sesión? */
  estaFijada: (sesion: IdSesion, ruta: string) => boolean;
  /** Fija un mensaje con una copia de su texto (solo el usuario). */
  fijarMensaje: (sesion: IdSesion, mensaje: string, texto: string) => void;
  desfijarMensaje: (sesion: IdSesion, mensaje: string) => void;
  mensajeEstaFijado: (sesion: IdSesion, mensaje: string) => boolean;
  /** Pendientes del vault. */
  agregarPendiente: (texto: string, sesion?: IdSesion, origen?: string) => void;
  alternarPendiente: (id: string) => void;
  descartarPendiente: (id: string) => void;
  marcarPendienteVisto: (id: string) => void;
  /** Cuántos pendientes abiertos hay. */
  abiertos: () => number;
  /** Cuántas decisiones de «Por decidir» esperan al usuario en una sesión. */
  porDecidir: (sesion: IdSesion) => number;
  /**
   * El usuario responde una de «Por decidir»: queda respondida y como Decisión
   * suya. Devuelve el mensaje para Claude (lo manda quien llama, por el
   * compositor). Lanza `ErrorTablero` si ya estaba cerrada.
   */
  responderPorDecidir: (sesion: IdSesion, id: string, respuesta: string) => string;
  /** El usuario descarta una de «Por decidir». */
  descartarPorDecidir: (sesion: IdSesion, id: string) => void;
  /**
   * «Para comprobar» (`FUN-M-62`): el usuario marca ✓ (`ok`) o ✗ (`falla`), con
   * un comentario opcional. Solo queda anotado: no se le manda nada a Claude.
   */
  marcarComprobacion: (sesion: IdSesion, id: string, resultado: "ok" | "falla", comentario?: string) => void;
  /** La vuelve a dejar esperando. */
  reabrirComprobacion: (sesion: IdSesion, id: string) => void;
  /** El usuario vio «En curso» (`FUN-M-63`). */
  verEnCurso: (sesion: IdSesion) => void;
  /** Una acción de la IA (`mycelium_tablero`). Lanza `ErrorTablero`. */
  aplicarIa: (sesion: IdSesion, accion: AccionTablero, tituloSesion?: string) => Promise<unknown>;
  /**
   * «Borrar sesión»: olvida el tablero de la sesión en memoria y cancela su
   * guardado pendiente (el archivo lo borra Rust). Los pendientes quedan: son del vault.
   */
  olvidarSesion: (sesion: IdSesion) => void;
};

const ESPERA_GUARDADO_MS = 400;

const nuevoId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);

const ctx = (): Contexto => ({ ahora: Date.now(), id: nuevoId });

async function invocar<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

// ── Guardado diferido, por archivo ───────────────────────────────────────────

const temporizadores = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Archivos que no se pudieron leer por algo que no es daño (un error de disco):
 * no se guardan, para no pisar con lo de memoria lo que sigue ahí. Clave: la
 * sesión, o `""` para los pendientes.
 */
const sinGuardar = new Set<string>();

/**
 * Lo que hacer con un error al leer: si Rust apartó un archivo dañado
 * (`APARTADO`, `tablero_claude.rs`), se avisa y se sigue de cero; si es otra
 * cosa, se avisa y ese archivo no se guarda hasta reabrir el vault.
 */
function alFallarLectura(clave: string, e: unknown): void {
  const texto = String(e instanceof Error ? e.message : e);
  if (texto.startsWith("APARTADO:")) {
    avisar(texto.slice("APARTADO:".length).trim());
    return;
  }
  sinGuardar.add(clave);
  console.warn("[tablero] no se pudo leer", clave || "pendientes", e);
  avisar(`No se pudo leer ${clave ? "el tablero de la sesión" : "la lista de pendientes"}: lo que cambies no se guardará hasta reabrir el vault.`);
}

function guardar(clave: IdSesion | null): void {
  const k = clave ?? "";
  if (sinGuardar.has(k)) return;
  const previo = temporizadores.get(k);
  if (previo) clearTimeout(previo);
  temporizadores.set(
    k,
    setTimeout(() => {
      temporizadores.delete(k);
      const { vault, tableros, pendientes } = useTablero.getState();
      if (!vault) return;
      const contenido = clave === null ? pendientes : tableros[clave];
      if (contenido === undefined) return;
      // El tablero va con su contexto para retomar (lo lee Rust, no la app).
      const archivo =
        clave === null
          ? { version: 1, datos: contenido }
          : { version: 1, datos: contenido, contexto: contextoParaRetomar(contenido as TableroSesion, pendientes, estadoDeRuta) };
      void invocar("tablero_claude_escribir", {
        ruta: vault,
        sesion: clave,
        contenido: JSON.stringify(archivo, null, 1),
      }).catch((e) => console.warn("[tablero] no se pudo guardar", clave ?? "pendientes", e));
      // Los pendientes están en el contexto de cada tablero: se rehace el de los cargados.
      if (clave === null) for (const s of Object.keys(tableros)) if (cargados.has(s)) guardar(s);
    }, ESPERA_GUARDADO_MS),
  );
}

/** Los `datos` del archivo, sin validar todavía (lo validan `tableroDeArchivo` y `pendientesDeArchivo`). */
function leerJson(texto: string | null): unknown {
  if (!texto) return null;
  try {
    const crudo = JSON.parse(texto) as unknown;
    return typeof crudo === "object" && crudo !== null && "datos" in crudo ? (crudo as { datos: unknown }).datos : null;
  } catch {
    // Un archivo ilegible no impide trabajar: se arranca vacío y el próximo guardado lo rehace.
    return null;
  }
}

/** Une lo cargado con lo que se creó en memoria mientras se cargaba (por id). */
function unir<T extends { id: string }>(delArchivo: T[], enMemoria: T[]): T[] {
  const ids = new Set(delArchivo.map((x) => x.id));
  return [...delArchivo, ...enMemoria.filter((x) => !ids.has(x.id))];
}

const cargados = new Set<IdSesion>();
const cargando = new Map<IdSesion, Promise<void>>();

// ── El estado de una ruta en el vault ────────────────────────────────────────

/** Si una ruta fijada existe, está en la papelera de Mycelium o ya no existe. */
export function estadoDeRuta(rutaCruda: string): EstadoRuta {
  const ruta = normalizarRuta(rutaCruda);
  const v = useVaultStore.getState();
  if (v.notas.some((n) => n.id === ruta) || v.otros.some((o) => o.ruta === ruta)) return "ok";
  if (v.papelera.some((p) => p.rutaOriginal === ruta || p.notaId === ruta)) return "en_papelera";
  return "no_existe";
}

export const useTablero = create<Estado>()((set, get) => {
  /** Cambia el tablero de una sesión (creándolo si falta) y lo guarda. */
  const conTablero = (sesion: IdSesion, f: (t: TableroSesion) => TableroSesion) => {
    const actual = get().tableros[sesion] ?? tableroVacio(sesion);
    const nuevo = f(actual);
    if (nuevo === actual && get().tableros[sesion]) return;
    set((s) => ({ tableros: { ...s.tableros, [sesion]: nuevo } }));
    if (!cargados.has(sesion)) void get().cargar(sesion);
    guardar(sesion);
  };
  const conPendientes = (f: (p: Pendiente[]) => Pendiente[]) => {
    const nueva = f(get().pendientes);
    if (nueva === get().pendientes) return;
    set({ pendientes: nueva });
    guardar(null);
  };

  return {
    tableros: {},
    pendientes: [],
    vault: null,
    ultimaSesion: null,
    nuevos: (sesion) => {
      const t = get().tableros[sesion];
      if (!t) return 0;
      return (
        [...t.decisiones, ...t.anotaciones, ...t.propuestas, ...t.fijados, ...porDecidirDe(t), ...comprobacionesDe(t)].filter(
          (x) => !x.visto && x.descartado === undefined,
        ).length + (t.enCurso && !t.enCurso.visto ? 1 : 0)
      );
    },
    porDecidir: (sesion) => porDecidirAbiertas(get().tableros[sesion]).length,

    cargar: (sesion) => {
      if (cargados.has(sesion) || !idSesionValido(sesion)) return Promise.resolve();
      const vault = get().vault;
      if (!vault) return Promise.resolve();
      const en = cargando.get(sesion);
      if (en) return en;
      const p = invocar<string | null>("tablero_claude_leer", { ruta: vault, sesion })
        .then((texto) => {
          if (get().vault !== vault) return;
          cargados.add(sesion);
          const base = tableroDeArchivo(leerJson(texto), sesion);
          const memoria = get().tableros[sesion];
          if (!base) return;
          const unido: TableroSesion = memoria
            ? {
                sesion,
                // «En curso» es uno solo: manda el más reciente.
                ...((memoria.enCurso?.actualizado ?? -1) >= (base.enCurso?.actualizado ?? -1)
                  ? memoria.enCurso
                    ? { enCurso: memoria.enCurso }
                    : {}
                  : { enCurso: base.enCurso }),
                decisiones: unir(base.decisiones, memoria.decisiones),
                anotaciones: unir(base.anotaciones, memoria.anotaciones),
                propuestas: unir(base.propuestas, memoria.propuestas),
                fijados: unir(base.fijados, memoria.fijados),
                porDecidir: unir(porDecidirDe(base), porDecidirDe(memoria)),
                comprobaciones: unir(comprobacionesDe(base), comprobacionesDe(memoria)),
              }
            : base;
          set((s) => ({ tableros: { ...s.tableros, [sesion]: unido } }));
          if (memoria) guardar(sesion);
        })
        .catch((e) => {
          cargados.add(sesion);
          alFallarLectura(sesion, e);
        })
        .finally(() => cargando.delete(sesion));
      cargando.set(sesion, p);
      return p;
    },

    anotar: (sesion, tipo, texto) => conTablero(sesion, (t) => agregarNota(t, tipo, texto, "usuario", ctx()).tablero),
    descartar: (sesion, id) => conTablero(sesion, (t) => descartarL(t, id, Date.now())),
    marcarVisto: (sesion, id) => conTablero(sesion, (t) => marcarVistoL(t, id)),
    marcarEnVault: (sesion, id, ruta) => conTablero(sesion, (t) => marcarEnVaultL(t, id, ruta, Date.now())),
    fijarNota: (sesion, ruta) => conTablero(sesion, (t) => fijarNotaL(t, ruta, "usuario", ctx()).tablero),
    desfijarNota: (sesion, ruta) =>
      conTablero(sesion, (t) => (fijadoDe(t, ruta) ? desfijarNota(t, ruta, "usuario", Date.now()) : t)),
    estaFijada: (sesion, ruta) => {
      const t = get().tableros[sesion];
      return !!t && !!fijadoDe(t, ruta);
    },
    fijarMensaje: (sesion, mensaje, texto) => conTablero(sesion, (t) => fijarMensajeL(t, mensaje, texto, ctx())),
    desfijarMensaje: (sesion, mensaje) =>
      conTablero(sesion, (t) => {
        const f = mensajeFijado(t, mensaje);
        return f ? descartarL(t, f.id, Date.now()) : t;
      }),
    mensajeEstaFijado: (sesion, mensaje) => {
      const t = get().tableros[sesion];
      return !!t && !!mensajeFijado(t, mensaje);
    },

    agregarPendiente: (texto, sesion, origen) =>
      conPendientes((p) => agregarPendienteL(p, texto, "usuario", ctx(), sesion, origen).lista),
    alternarPendiente: (id) =>
      conPendientes((lista) => {
        const p = lista.find((x) => x.id === id);
        return p ? completarPendiente(lista, id, !p.hecho, Date.now()) : lista;
      }),
    descartarPendiente: (id) =>
      conPendientes((lista) => lista.map((p) => (p.id === id ? { ...p, descartado: Date.now(), visto: true } : p))),
    marcarPendienteVisto: (id) =>
      conPendientes((lista) => (lista.some((p) => p.id === id && !p.visto) ? lista.map((p) => (p.id === id ? { ...p, visto: true } : p)) : lista)),
    abiertos: () => get().pendientes.filter((p) => !p.hecho && p.descartado === undefined).length,

    responderPorDecidir: (sesion, id, respuesta) => {
      let mensaje = "";
      conTablero(sesion, (t) => {
        const r = responderPorDecidirL(t, id, respuesta, ctx());
        mensaje = r.mensaje;
        return r.tablero;
      });
      return mensaje;
    },
    descartarPorDecidir: (sesion, id) => conTablero(sesion, (t) => descartarPorDecidirL(t, id, Date.now())),
    marcarComprobacion: (sesion, id, resultado, comentario) =>
      conTablero(sesion, (t) => marcarComprobacionL(t, id, resultado, comentario, Date.now())),
    reabrirComprobacion: (sesion, id) => conTablero(sesion, (t) => reabrirComprobacionL(t, id, Date.now())),
    verEnCurso: (sesion) => conTablero(sesion, verEnCursoL),

    aplicarIa: async (sesion, accion, tituloSesion) => {
      await get().cargar(sesion);
      const t = get().tableros[sesion] ?? tableroVacio(sesion);
      const r = aplicarIaL(t, get().pendientes, accion, ctx(), estadoDeRuta, tituloSesion);
      if (r.tablero !== t) {
        set((s) => ({ tableros: { ...s.tableros, [sesion]: r.tablero } }));
        guardar(sesion);
      }
      if (r.pendientes !== get().pendientes) {
        set({ pendientes: r.pendientes });
        guardar(null);
      }
      return r.resultado;
    },

    olvidarSesion: (sesion) => {
      const t = temporizadores.get(sesion);
      if (t) clearTimeout(t);
      temporizadores.delete(sesion);
      cargados.delete(sesion);
      cargando.delete(sesion);
      sinGuardar.delete(sesion);
      set((s) => {
        const tableros = { ...s.tableros };
        delete tableros[sesion];
        return { tableros, ultimaSesion: s.ultimaSesion === sesion ? null : s.ultimaSesion };
      });
    },
  };
});

// ── El vault abierto: al cambiar, se vacía y se cargan sus pendientes ────────

async function alAbrirVault(vault: string | null): Promise<void> {
  for (const t of temporizadores.values()) clearTimeout(t);
  temporizadores.clear();
  cargados.clear();
  cargando.clear();
  sinGuardar.clear();
  useTablero.setState({ vault, tableros: {}, pendientes: [], ultimaSesion: null });
  if (!vault) return;
  try {
    const texto = await invocar<string | null>("tablero_claude_leer", { ruta: vault, sesion: null });
    if (useTablero.getState().vault !== vault) return;
    const leidos = pendientesDeArchivo(leerJson(texto));
    const enMemoria = useTablero.getState().pendientes;
    useTablero.setState({ pendientes: unir(leidos, enMemoria) });
    if (enMemoria.length > 0) guardar(null);
  } catch (e) {
    if (useTablero.getState().vault === vault) alFallarLectura("", e);
  }
}

/** La sesión de la pestaña de Claude activa del panel enfocado, si la hay. */
export function sesionDePestanaActiva(): IdSesion | null {
  const { root, activePaneId } = useTabsStore.getState();
  const hoja = allLeaves(root).find((h) => h.id === activePaneId);
  const tab = hoja?.tabs.find((t) => t.id === hoja.activeTabId);
  return tab?.notaId.startsWith("claude:") ? tab.notaId.slice("claude:".length).split("/")[0] : null;
}

/** ¿Hay alguna pestaña abierta con esta sesión? */
function hayPestana(sesion: IdSesion): boolean {
  return allLeaves(useTabsStore.getState().root).some((h) => h.tabs.some((t) => t.notaId === `claude:${sesion}`));
}

/**
 * La sesión del menú del explorador (spec § 5.5): la pestaña de Claude enfocada
 * o la última usada que siga abierta. Sin ninguna, `null` y el menú no aparece.
 */
export function sesionParaMenu(): IdSesion | null {
  const activa = sesionDePestanaActiva();
  if (activa) return activa;
  const ultima = useTablero.getState().ultimaSesion;
  return ultima && hayPestana(ultima) ? ultima : null;
}

if (typeof window !== "undefined") {
  let ultimoVault: string | null | undefined;
  const revisarVault = () => {
    const ruta = useVaultSessionStore.getState().rutaActual;
    if (ruta === ultimoVault) return;
    ultimoVault = ruta;
    void alAbrirVault(ruta);
  };
  revisarVault();
  useVaultSessionStore.subscribe(revisarVault);

  useTabsStore.subscribe(() => {
    const s = sesionDePestanaActiva();
    if (s && s !== useTablero.getState().ultimaSesion) useTablero.setState({ ultimaSesion: s });
  });

  alCambiarRuta((tipo, de, a) => {
    const { tableros } = useTablero.getState();
    for (const [sesion, t] of Object.entries(tableros)) {
      const nuevo = seguirRuta(t, tipo, de, a);
      if (nuevo === t) continue;
      useTablero.setState((s) => ({ tableros: { ...s.tableros, [sesion]: nuevo } }));
      guardar(sesion);
    }
  });
}
