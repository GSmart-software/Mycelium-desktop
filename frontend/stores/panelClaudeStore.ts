import { useRef } from "react";
import { create } from "zustand";
import type { EventoSesion, IdSesion, OrdenSesion, RespuestaATarjeta, RespuestaOrden } from "@/lib/ia/sesion/protocolo";
import { vistaVacia, type MensajeEnCola, type VistaMods, type VistaSesion } from "@/lib/ia/sesion/modelo";
import { reducirMods, reducirTodos, unirRegistroYVivos, type EventoReductor } from "@/lib/ia/sesion/reductor";
import { EVENTO_TAURI, EVENTO_TAURI_FIN, EVENTO_TAURI_RESPUESTAS, EVENTO_TAURI_TITULO, type ConClave } from "@/lib/ia/sesion/canal";
import { useClaudeUi } from "@/stores/claudeUiStore";
import { panelClaude } from "@/lib/ia/sesion/comandos";
import { sesionDemo } from "@/lib/ia/sesion/demo";
import { bashNoAhora, textoBash } from "@/lib/ia/sesion/bash";
import { hayEnCola, moverEnCola, queSale } from "@/lib/ia/sesion/cola";
import { registrarAdjuntarClaude } from "@/lib/ia/sesion/soltar";
import type { ModoCambiable } from "@/lib/ia/sesion/formato";
import { filasDe, type FilaSesion } from "@/lib/claude/estado";

/**
 * Las sesiones de IA del panel de Claude (`FUN-XL-06`): una `VistaSesion` por
 * sesión, alimentada por los eventos del protocolo.
 *
 * Además de las vistas, guarda lo que es **de Mycelium** y no del adaptador:
 *
 * - **El borrador** del compositor de cada sesión (texto y notas adjuntas), así
 *   «Mencionar en el mensaje» del explorador puede sumarle una nota aunque la
 *   pestaña no esté a la vista, y el texto sobrevive a cambiar de sesión.
 * - **La cola** (`colas`, spec § 4.9). Claude Code solo acepta un pedido con
 *   la sesión quieta; la cola es de Mycelium y decide qué sale y cuándo: el
 *   primero sale **solo** cuando la sesión queda quieta. Vive aparte de la
 *   vista, como el borrador: el reductor no la toca, `olvidar` la conserva y
 *   reordenarla no redibuja la conversación.
 * - **Tareas abierto o cerrado** (§ 4.10), que Mycelium recuerda.
 * - **Lo que dibujan los otros mods** (`mods`, spec § 10.1), aparte de la vista:
 *   cambia cada pocos segundos y no debe redibujar la conversación. Solo llega
 *   mientras alguien lo mira: la franja y la vista «Mods» se suscriben con
 *   `suscribirMods`, y el store pide `mods_suscribir` al primero y lo suelta
 *   con el último (y lo vuelve a pedir si el adaptador se reconecta).
 *
 * Las órdenes al adaptador van por `panelClaude.ordenar`. Las sesiones de
 * **demostración** (`cargarDemo`) no tienen proceso: sus órdenes se simulan con
 * eventos, para desarrollar la pestaña sin Claude Code y para la ayuda.
 *
 * Las firmas `sesiones`, `aplicar` y `olvidar` son el contrato con el cascarón
 * y el tablero: se pueden AGREGAR cosas, no cambiar las que están.
 */

export type BorradorClaude = { texto: string; adjuntos: string[] };

export type ResultadoEnvio = "enviado" | "en_cola" | "no";

type Estado = {
  sesiones: Record<IdSesion, VistaSesion>;
  /**
   * Lo que se dice de cada sesión fuera de su conversación (el panel de
   * sesiones, el rail, la barra de estado), derivado de `sesiones`: una fila
   * conserva su identidad mientras no cambie lo que muestra, y el objeto entero
   * también si no cambió ninguna. Suscribirse a esto, no a `sesiones`, que
   * cambia con cada evento.
   */
  filas: Record<IdSesion, FilaSesion>;
  /** Aplica eventos (en orden) a su sesión, creándola si hace falta. */
  aplicar: (sesion: IdSesion, eventos: EventoSesion[]) => void;
  /**
   * Quita de memoria la vista de la sesión y lo que cuelga de ella (borrador,
   * error, mods, si era demostración). No termina el proceso. La cola se
   * conserva: la vista se rehace al recuperar una sesión desprendida.
   */
  olvidar: (sesion: IdSesion) => void;
  /** «Borrar sesión»: quita su cola. */
  olvidarCola: (sesion: IdSesion) => void;

  // ── Agregado por la conversación ──
  borradores: Record<IdSesion, BorradorClaude>;
  /**
   * La cola de cada sesión (§ 4.9), en memoria de esta ventana. La cola sale
   * sola hacia Claude cuando termina el turno, así que solo puede escribirla
   * esta ventana: no va a `localStorage`, que comparten todas las ventanas de
   * la app. Sobrevive a cerrar la pestaña («se guarda con ella») pero no a
   * cerrar la ventana o reiniciar, cuando la sesión termina de todos modos.
   * Leerla con `useCola`.
   */
  colas: Record<IdSesion, readonly MensajeEnCola[]>;
  /** Sesiones de demostración (modo desarrollo): sus órdenes se simulan. El único registro de cuáles son. */
  demos: Record<IdSesion, true>;
  /** El último error al mandar una orden, por sesión (se muestra al pie del compositor). */
  errores: Record<IdSesion, string | undefined>;
  /** Tareas (plan + pendientes) desplegado sobre la línea de actividad. */
  tareasAbiertas: boolean;

  /** Aplica también eventos locales de la pestaña (avisos, «Enviar ahora»). */
  aplicarLocal: (sesion: IdSesion, eventos: EventoReductor[]) => void;
  /** Vuelve a dibujar una sesión desde su registro de eventos (al reabrir la pestaña). */
  redibujar: (sesion: IdSesion) => Promise<void>;
  /** Carga la sesión de demostración (`demo.ts`) con este id. */
  cargarDemo: (sesion: IdSesion) => void;

  fijarBorrador: (sesion: IdSesion, parcial: Partial<BorradorClaude>) => void;
  /** Suma una nota (ruta relativa al vault) como chip del borrador: arrastrar, `@`, «Mencionar en el mensaje». */
  adjuntar: (sesion: IdSesion, ruta: string) => void;
  quitarAdjunto: (sesion: IdSesion, ruta: string) => void;

  /** Envía el borrador: con la sesión quieta, `enviar`; si trabaja, a la cola. */
  enviar: (sesion: IdSesion) => Promise<ResultadoEnvio>;
  encolar: (sesion: IdSesion, texto: string, adjuntos: string[]) => void;
  quitarDeCola: (sesion: IdSesion, id: string) => void;
  moverEnCola: (sesion: IdSesion, id: string, delta: -1 | 1) => void;
  editarEnCola: (sesion: IdSesion, id: string, texto: string) => void;
  /** Lleva un mensaje de la cola (o el borrador, con `id` nulo) de vuelta al compositor. */
  copiarAlCompositor: (sesion: IdSesion, id: string) => void;
  /** «Enviar ahora · interrumpe»: corta el turno y lo envía (§ 4.9). `id` nulo: el borrador. */
  enviarAhora: (sesion: IdSesion, id: string | null) => Promise<void>;
  /** «Avisar sin interrumpir» (solo con la capacidad `avisar`). `id` nulo: el borrador. */
  avisar: (sesion: IdSesion, id: string | null) => Promise<void>;
  /** Manda un texto directo (sin pasar por el borrador): «Enviarlo como mensaje», sugerencias. */
  enviarTexto: (sesion: IdSesion, texto: string, adjuntos?: string[]) => Promise<ResultadoEnvio>;

  interrumpir: (sesion: IdSesion) => Promise<void>;
  responderPermiso: (
    sesion: IdSesion,
    permiso: string,
    decision: "permitir" | "negar",
    opciones?: { siempre?: boolean; motivo?: string },
  ) => Promise<void>;
  /**
   * Responde una pregunta de Claude, o un plan para aprobar (`DEF-229`): si el
   * servicio la aceptó.
   */
  responderPregunta: (sesion: IdSesion, pregunta: string, respuesta: RespuestaATarjeta) => Promise<boolean>;
  /** Corre `/model <id>` (solo con la sesión quieta, § 4.6). */
  cambiarModelo: (sesion: IdSesion, modelo: string) => Promise<void>;
  /** Cambia el modo de permisos de la sesión (`FUN-S-52`). Resuelve con la respuesta del adaptador (si llegó al modo). */
  cambiarModoPermisos: (sesion: IdSesion, modo: ModoCambiable) => Promise<boolean>;
  /** Pide la lista de comandos `/` (al abrir el autocompletado si está vacía). */
  pedirComandos: (sesion: IdSesion) => Promise<void>;
  alternarTareas: (abiertas?: boolean) => void;

  // ── Agregado por la interfaz de los mods ──
  /** Lo que dibujan los otros mods, por sesión (`reducirMods`). */
  mods: Record<IdSesion, VistaMods>;
  /**
   * Que `quien` (la franja, la vista «Mods») mira o deja de mirar los mods de
   * una sesión. Devuelve con qué soltarlo.
   */
  suscribirMods: (sesion: IdSesion, quien: string) => () => void;
  /**
   * Corre un comando `/` de la sesión. Se ve en la conversación, salvo con
   * `silencioso` (volver a abrir el panel de un mod).
   */
  correrComando: (sesion: IdSesion, nombre: string, argumentos?: string, opciones?: { silencioso?: boolean }) => Promise<boolean>;
  /** El adaptador respondió a órdenes (`panel-claude-respuestas`): los fallos de lo que mandó la persona se ven. */
  respuestas: (sesion: IdSesion, respuestas: RespuestaOrden[]) => void;
};

const CLAVE_TAREAS = "mycelium.panelClaude.tareas";

function leerTareas(): boolean {
  try {
    return localStorage.getItem(CLAVE_TAREAS) === "1";
  } catch {
    return false;
  }
}

const nuevoId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** El registro sin la sesión; el mismo si no la tenía (no despierta a nadie). */
function sin<T>(r: Record<IdSesion, T>, sesion: IdSesion): Record<IdSesion, T> {
  if (!(sesion in r)) return r;
  const copia = { ...r };
  delete copia[sesion];
  return copia;
}

/** La cola vacía, con una sola identidad (para los selectores). */
export const SIN_COLA: readonly MensajeEnCola[] = Object.freeze([]) as readonly MensajeEnCola[];

/** Sesiones a las que ya se les mandó el primero de la cola y todavía no arrancaron. */
const saliendo = new Map<IdSesion, number>();

/**
 * Las órdenes que mandó la persona (`enviar`, `enviar_ahora`, un `comando`
 * visible) y esperan respuesta: si el adaptador no puede, el motivo se ve en la
 * conversación y el texto vuelve al compositor. Id de la orden → de qué sesión y
 * qué texto era.
 */
const vigiladas = new Map<string, { sesion: IdSesion; texto: string; adjuntos: string[] }>();
const MAX_VIGILADAS = 200;
/**
 * Las respuestas a una pregunta de Claude que esperan el acuse del adaptador
 * (`DEF-229`): id de la orden → quien espera. La tarjeta se deshabilita al
 * responder y vuelve si el adaptador la rechaza (faltaba una respuesta, ya no
 * estaba pendiente). Sin acuse en `ESPERA_ACUSE_PREGUNTA_MS`, se da por llegada.
 * También las de `modo_permisos` (`FUN-S-52`), que sin acuse se dan por fallidas.
 */
const acusesPregunta = new Map<string, (ok: boolean) => void>();
const ESPERA_ACUSE_PREGUNTA_MS = 15_000;

/** Quién mira los mods de cada sesión (la franja, la vista «Mods»). */
const miranMods = new Map<IdSesion, Set<string>>();
const ESPERA_SALIDA_MS = 15_000;

export const usePanelClaude = create<Estado>()((setCrudo, get) => {
  /** El `set` del store, que mantiene `filas` al día cada vez que cambian las vistas. */
  const set: typeof setCrudo = (parcial, reemplazar?: boolean) =>
    setCrudo((s) => {
      const r = typeof parcial === "function" ? parcial(s) : parcial;
      if (!r || r === s || !("sesiones" in r) || !r.sesiones || r.sesiones === s.sesiones) return r;
      const filas = filasDe(s.filas, r.sesiones);
      return filas === s.filas ? r : { ...r, filas };
    }, reemplazar as false);
  /** Cambia la vista de una sesión (creándola si hace falta). */
  const cambiarVista = (sesion: IdSesion, fn: (v: VistaSesion) => VistaSesion) => {
    set((s) => ({ sesiones: { ...s.sesiones, [sesion]: fn(s.sesiones[sesion] ?? vistaVacia(sesion, Date.now())) } }));
    despuesDeCambiar(sesion);
  };

  const colaDe = (sesion: IdSesion): readonly MensajeEnCola[] => get().colas[sesion] ?? SIN_COLA;

  /** Cambia la cola de una sesión (sin tocar su vista). Una cola vacía se quita. */
  const fijarCola = (sesion: IdSesion, fn: (c: readonly MensajeEnCola[]) => readonly MensajeEnCola[]) => {
    const previa = colaDe(sesion);
    const nueva = fn(previa);
    if (nueva === previa || (nueva.length === 0 && previa.length === 0)) return;
    set((s) => {
      const colas = { ...s.colas };
      if (nueva.length) colas[sesion] = nueva;
      else delete colas[sesion];
      return { colas };
    });
    despuesDeCambiar(sesion);
  };

  /** Tras cada cambio: la cola sale sola con la sesión quieta; si la sesión terminó, queda «No se envió». */
  const despuesDeCambiar = (sesion: IdSesion) => {
    const v = get().sesiones[sesion];
    if (!v) return;
    if (v.estado !== "quieta" && v.turnoActual) saliendo.delete(sesion);
    const sale = queSale(v, colaDe(sesion));
    if (!sale) return;
    if (sale.tipo === "no_enviados") {
      fijarCola(sesion, (c) => c.map((m) => ({ ...m, noEnviado: true })));
      return;
    }
    const primero = sale.mensaje;
    const enviadoEn = saliendo.get(sesion);
    if (enviadoEn !== undefined && Date.now() - enviadoEn < ESPERA_SALIDA_MS) return;
    saliendo.set(sesion, Date.now());
    fijarCola(sesion, (c) => c.filter((m) => m.id !== primero.id));
    // Si no sale, el texto vuelve al compositor con el motivo al pie (`ordenar`):
    // ya no está en la cola y no se pierde. Así también el primer mensaje de una
    // sesión nueva, que es un mensaje en cola más.
    void ordenar(sesion, { orden: "enviar", id: nuevoId(), texto: primero.texto, adjuntos: primero.adjuntos }).then((ok) => {
      if (ok) return;
      saliendo.delete(sesion);
      devolverAlCompositor(sesion, primero);
    });
  };

  /** Suma un texto y sus adjuntos al borrador del compositor (después de lo que ya tenga). */
  const devolverAlCompositor = (sesion: IdSesion, m: BorradorClaude) => {
    const previo = get().borradores[sesion] ?? { texto: "", adjuntos: [] };
    get().fijarBorrador(sesion, {
      texto: previo.texto ? `${previo.texto}\n${m.texto}` : m.texto,
      adjuntos: [...new Set([...previo.adjuntos, ...m.adjuntos])],
    });
  };

  /** Manda una orden (o la simula, en una demostración). Un error queda al pie del compositor. */
  const ordenar = async (sesion: IdSesion, orden: OrdenSesion): Promise<boolean> => {
    if (get().demos[sesion]) {
      simularOrden(sesion, orden);
      return true;
    }
    vigilar(sesion, orden);
    try {
      await panelClaude.ordenar(sesion, orden);
      if (get().errores[sesion]) set((s) => ({ errores: { ...s.errores, [sesion]: undefined } }));
      return true;
    } catch (e) {
      vigiladas.delete(orden.id);
      set((s) => ({ errores: { ...s.errores, [sesion]: `No se pudo enviar la orden: ${String(e)}` } }));
      return false;
    }
  };

  /** Recuerda una orden de la persona hasta su respuesta (ver `vigiladas`). */
  const vigilar = (sesion: IdSesion, orden: OrdenSesion) => {
    let texto: string | null = null;
    let adjuntos: string[] = [];
    if (orden.orden === "enviar" || orden.orden === "enviar_ahora") {
      texto = orden.texto;
      adjuntos = orden.adjuntos ?? [];
    } else if (orden.orden === "bash") {
      texto = `!${orden.comando}`;
    } else if (orden.orden === "responder_pregunta" || orden.orden === "modo_permisos") {
      // Sin texto que devolver al compositor: solo que, si falla, se diga por qué.
      texto = "";
    } else if (orden.orden === "comando" && !orden.silencioso) {
      texto = `/${orden.nombre.replace(/^\//, "")}${orden.argumentos ? ` ${orden.argumentos}` : ""}`;
    }
    if (texto === null) return;
    if (vigiladas.size >= MAX_VIGILADAS) {
      const primera = vigiladas.keys().next().value;
      if (primera !== undefined) vigiladas.delete(primera);
    }
    vigiladas.set(orden.id, { sesion, texto, adjuntos });
  };

  /** Lo mínimo para que una sesión de demostración responda a lo que se hace en la pestaña. */
  const simularOrden = (sesion: IdSesion, orden: OrdenSesion) => {
    const v = get().sesiones[sesion];
    if (!v) return;
    const ts = Date.now();
    const turno = `demo-${ts}`;
    const ev: EventoSesion[] = [];
    switch (orden.orden) {
      case "enviar":
      case "enviar_ahora":
        if (v.turnoActual) ev.push({ tipo: "turno_fin", sesion, ts, turno: v.turnoActual, motivo: "interrumpido" });
        for (const p of v.permisosPendientes) ev.push({ tipo: "permiso_resuelto", sesion, ts, permiso: p, decision: "negar", por: "usuario" });
        ev.push(
          { tipo: "mensaje_usuario", sesion, ts: ts + 1, turno, texto: orden.texto, adjuntos: orden.adjuntos },
          { tipo: "turno_inicio", sesion, ts: ts + 2, turno },
          { tipo: "texto", sesion, ts: ts + 3, turno, bloque: "b", delta: "Esta es una sesión de demostración: no hay Claude Code detrás.", fin: true },
          { tipo: "turno_fin", sesion, ts: ts + 4, turno, motivo: "terminado", duracion_ms: 4 },
        );
        break;
      case "interrumpir":
        if (v.turnoActual) ev.push({ tipo: "turno_fin", sesion, ts, turno: v.turnoActual, motivo: "interrumpido" });
        break;
      case "responder_permiso": {
        ev.push({ tipo: "permiso_resuelto", sesion, ts, permiso: orden.permiso, decision: orden.decision, por: "usuario" });
        const el = v.elementos.find((e) => e.tipo === "permiso" && e.id === orden.permiso);
        const paso = el && el.tipo === "permiso" ? el.paso : undefined;
        if (paso) ev.push({ tipo: "paso_fin", sesion, ts: ts + 1, turno: v.turnoActual ?? "", paso, ok: orden.decision === "permitir", negado: orden.decision === "negar", resumen: orden.decision === "permitir" ? "salió con 0" : undefined });
        if (v.turnoActual && v.permisosPendientes.length <= 1) ev.push({ tipo: "turno_fin", sesion, ts: ts + 2, turno: v.turnoActual, motivo: "terminado" });
        break;
      }
      case "responder_pregunta":
        ev.push({ tipo: "pregunta_resuelta", sesion, ts, pregunta: orden.pregunta, por: "usuario", respuestas: orden.respuestas, plan: orden.plan, motivo: orden.motivo });
        break;
      case "modelo":
        ev.push({ tipo: "modelo", sesion, ts, modelo: orden.modelo });
        break;
      case "modo_permisos":
        ev.push({ tipo: "modo_permisos", sesion, ts, modo: orden.modo });
        break;
      case "bash":
        ev.push(
          { tipo: "comando_inicio", sesion, ts, comando: `bash:${orden.id}`, nombre: orden.comando, clase: "bash", orden: orden.id },
          { tipo: "comando_fin", sesion, ts: ts + 1, comando: `bash:${orden.id}`, ok: true, salida: "Esta es una sesión de demostración: no hay una consola detrás." },
        );
        break;
      case "avisar":
        ev.push({ tipo: "aviso_visto", sesion, ts: ts + 1, aviso: orden.aviso });
        break;
      default:
        break;
    }
    if (ev.length) setTimeout(() => get().aplicar(sesion, ev), 0);
  };

  const quitarDelBorrador = (sesion: IdSesion) =>
    set((s) => ({ borradores: { ...s.borradores, [sesion]: { texto: "", adjuntos: [] } } }));

  /** El texto y los adjuntos de un mensaje de la cola, o del borrador si `id` es nulo (y los saca de ahí). */
  const tomar = (sesion: IdSesion, id: string | null): BorradorClaude | null => {
    if (id === null) {
      const b = get().borradores[sesion];
      if (!b || (!b.texto.trim() && b.adjuntos.length === 0)) return null;
      quitarDelBorrador(sesion);
      return { texto: b.texto.trim(), adjuntos: b.adjuntos };
    }
    const m = colaDe(sesion).find((x) => x.id === id);
    if (!m) return null;
    fijarCola(sesion, (c) => c.filter((x) => x.id !== id));
    return { texto: m.texto, adjuntos: m.adjuntos };
  };

  const enviarTexto = async (sesion: IdSesion, texto: string, adjuntos: string[] = []): Promise<ResultadoEnvio> => {
    const v = get().sesiones[sesion];
    if (!v || !v.capacidades.includes("escribir") || v.estado === "terminada" || v.estado === "limite") return "no";
    if (!texto.trim() && adjuntos.length === 0) return "no";
    // `!comando`: el modo `!` de la consola, sin pasar por el modelo. Con la
    // sesión ocupada no se encola: se dice por qué y el texto queda en el compositor.
    const bash = textoBash(texto, adjuntos);
    if (bash) {
      const motivo = "error" in bash ? bash.error : bashNoAhora(v, colaDe(sesion));
      if (motivo !== null || !("comando" in bash)) {
        get().aplicarLocal(sesion, [{ tipo: "local_orden_fallida", sesion, ts: Date.now(), orden: `bash-${nuevoId()}`, error: motivo ?? undefined }]);
        return "no";
      }
      const ok = await ordenar(sesion, { orden: "bash", id: nuevoId(), comando: bash.comando });
      return ok ? "enviado" : "no";
    }
    if (v.estado === "quieta" && !hayEnCola(colaDe(sesion))) {
      const ok = await ordenar(sesion, { orden: "enviar", id: nuevoId(), texto, adjuntos });
      return ok ? "enviado" : "no";
    }
    get().encolar(sesion, texto, adjuntos);
    return "en_cola";
  };

  const estado: Estado = {
    sesiones: {},
    filas: {},
    borradores: {},
    colas: {},
    demos: {},
    errores: {},
    tareasAbiertas: typeof window === "undefined" ? false : leerTareas(),
    mods: {},

    aplicar: (sesion, eventos) => {
      // Lo que dibujan los mods va a su lugar, sin tocar la vista de la sesión.
      const deMods = eventos.filter((e) => e.tipo === "ui_mod" || e.tipo === "chau");
      if (deMods.length) {
        set((s) => {
          const previos = s.mods[sesion];
          const nuevos = deMods.reduce<VistaMods | undefined>((m, e) => reducirMods(m, e), previos);
          return nuevos === previos || !nuevos ? s : { mods: { ...s.mods, [sesion]: nuevos } };
        });
      }
      // Las pulsaciones de sus botones (`mods_pulsar_*`) las sigue `pulsarModsStore`.
      const aparte = (e: EventoSesion) => e.tipo === "ui_mod" || e.tipo.startsWith("mods_pulsar_") || e.tipo === "bash_teclas" || e.tipo === "modo_teclas";
      const resto = eventos.some(aparte) ? eventos.filter((e) => !aparte(e)) : eventos;
      // El lote entero en una pasada: una sola vista nueva, no una por evento.
      if (resto.length) cambiarVista(sesion, (v) => reducirTodos(v, resto));
      // Un adaptador que vuelve a saludar (retomar) no sabe que alguien miraba.
      if (miranMods.get(sesion)?.size && resto.some((e) => e.tipo === "hola")) {
        void ordenar(sesion, { orden: "mods_suscribir", id: nuevoId(), activo: true });
      }
    },
    aplicarLocal: (sesion, eventos) => cambiarVista(sesion, (v) => reducirTodos(v, eventos)),
    olvidarCola: (sesion) => fijarCola(sesion, () => []),
    olvidar: (sesion) => {
      saliendo.delete(sesion);
      set((s) => ({
        sesiones: sin(s.sesiones, sesion),
        mods: sin(s.mods, sesion),
        borradores: sin(s.borradores, sesion),
        errores: sin(s.errores, sesion),
        demos: sin(s.demos, sesion),
      }));
    },

    redibujar: async (sesion) => {
      const eventos = await panelClaude.registro(sesion);
      set((s) => {
        // Redibujar es lineal: los eventos se aplican sobre un borrador y sale una sola vista.
        const v = reducirTodos(vistaVacia(sesion, Date.now()), eventos);
        return { sesiones: { ...s.sesiones, [sesion]: v } };
      });
      despuesDeCambiar(sesion);
    },

    cargarDemo: (sesion) => {
      set((s) => {
        const v = reducirTodos(vistaVacia(sesion, Date.now()), sesionDemo(sesion));
        return { sesiones: { ...s.sesiones, [sesion]: v }, demos: { ...s.demos, [sesion]: true } };
      });
    },

    fijarBorrador: (sesion, parcial) =>
      set((s) => {
        const previo = s.borradores[sesion] ?? { texto: "", adjuntos: [] };
        return { borradores: { ...s.borradores, [sesion]: { ...previo, ...parcial } } };
      }),
    adjuntar: (sesion, ruta) =>
      set((s) => {
        const previo = s.borradores[sesion] ?? { texto: "", adjuntos: [] };
        if (previo.adjuntos.includes(ruta)) return s;
        return { borradores: { ...s.borradores, [sesion]: { ...previo, adjuntos: [...previo.adjuntos, ruta] } } };
      }),
    quitarAdjunto: (sesion, ruta) =>
      set((s) => {
        const previo = s.borradores[sesion];
        if (!previo) return s;
        return { borradores: { ...s.borradores, [sesion]: { ...previo, adjuntos: previo.adjuntos.filter((r) => r !== ruta) } } };
      }),

    enviar: async (sesion) => {
      const b = get().borradores[sesion];
      if (!b) return "no";
      const r = await enviarTexto(sesion, b.texto.trim(), b.adjuntos);
      if (r !== "no") quitarDelBorrador(sesion);
      return r;
    },
    enviarTexto,

    encolar: (sesion, texto, adjuntos) =>
      fijarCola(sesion, (c) => [...c, { id: nuevoId(), texto, adjuntos, creado: Date.now() }]),
    quitarDeCola: (sesion, id) => fijarCola(sesion, (c) => c.filter((m) => m.id !== id)),
    moverEnCola: (sesion, id, delta) =>
      fijarCola(sesion, (c) => moverEnCola(c, id, delta)),
    editarEnCola: (sesion, id, texto) =>
      fijarCola(sesion, (c) => c.map((m) => (m.id === id ? { ...m, texto } : m))),
    copiarAlCompositor: (sesion, id) => {
      const m = colaDe(sesion).find((x) => x.id === id);
      if (!m) return;
      devolverAlCompositor(sesion, m);
      get().quitarDeCola(sesion, id);
    },

    enviarAhora: async (sesion, id) => {
      const v = get().sesiones[sesion];
      if (!v) return;
      const m = tomar(sesion, id);
      if (!m) return;
      if (v.estado === "quieta") {
        await ordenar(sesion, { orden: "enviar", id: nuevoId(), texto: m.texto, adjuntos: m.adjuntos });
        return;
      }
      get().aplicarLocal(sesion, [{ tipo: "local_enviar_ahora", sesion, ts: Date.now() }]);
      // Lo que salga con la sesión quieta tras el corte es este mensaje, no el primero de la cola.
      saliendo.set(sesion, Date.now());
      await ordenar(sesion, { orden: "enviar_ahora", id: nuevoId(), texto: m.texto, adjuntos: m.adjuntos });
    },

    avisar: async (sesion, id) => {
      const v = get().sesiones[sesion];
      if (!v || !v.capacidades.includes("avisar")) return;
      const m = tomar(sesion, id);
      if (!m) return;
      const aviso = nuevoId();
      get().aplicarLocal(sesion, [{ tipo: "local_aviso", sesion, ts: Date.now(), aviso, texto: m.texto }]);
      await ordenar(sesion, { orden: "avisar", id: nuevoId(), aviso, texto: m.texto });
    },

    interrumpir: async (sesion) => {
      await ordenar(sesion, { orden: "interrumpir", id: nuevoId() });
    },

    responderPermiso: async (sesion, permiso, decision, opciones = {}) => {
      await ordenar(sesion, {
        orden: "responder_permiso",
        id: nuevoId(),
        permiso,
        decision,
        ...(opciones.siempre ? { siempre: true } : {}),
        ...(opciones.motivo ? { motivo: opciones.motivo } : {}),
      });
    },

    responderPregunta: async (sesion, pregunta, respuesta) => {
      const id = nuevoId();
      const acuse = new Promise<boolean>((resolver) => {
        acusesPregunta.set(id, resolver);
        setTimeout(() => {
          if (acusesPregunta.delete(id)) resolver(true);
        }, ESPERA_ACUSE_PREGUNTA_MS);
      });
      if (!(await ordenar(sesion, { orden: "responder_pregunta", id, pregunta, ...respuesta }))) {
        acusesPregunta.delete(id);
        return false;
      }
      return acuse;
    },

    cambiarModelo: async (sesion, modelo) => {
      const v = get().sesiones[sesion];
      // Solo para esta sesión: `/model` cambiaría el modelo predeterminado del
      // usuario y abriría un diálogo en la terminal oculta (ver la orden en
      // `protocolo.ts`). Sin la capacidad `modelo`, el adaptador no sabe hacerlo.
      if (!v || v.estado !== "quieta" || !v.capacidades.includes("modelo")) return;
      await ordenar(sesion, { orden: "modelo", id: nuevoId(), modelo });
    },

    cambiarModoPermisos: async (sesion, modo) => {
      const v = get().sesiones[sesion];
      if (!v || v.estado === "terminada" || !v.capacidades.includes("modo_permisos")) return false;
      // Con acuse, como una pregunta: el selector deja de decir «Cambiando…»
      // cuando el adaptador responde (el motivo de un fallo se ve en la conversación).
      const id = nuevoId();
      const acuse = new Promise<boolean>((resolver) => {
        acusesPregunta.set(id, resolver);
        setTimeout(() => {
          if (acusesPregunta.delete(id)) resolver(false);
        }, ESPERA_ACUSE_PREGUNTA_MS);
      });
      if (!(await ordenar(sesion, { orden: "modo_permisos", id, modo }))) {
        acusesPregunta.delete(id);
        return false;
      }
      return acuse;
    },

    pedirComandos: async (sesion) => {
      const v = get().sesiones[sesion];
      if (!v || !v.capacidades.includes("comandos")) return;
      await ordenar(sesion, { orden: "pedir_comandos", id: nuevoId() });
    },

    alternarTareas: (abiertas) => {
      const valor = abiertas ?? !get().tareasAbiertas;
      try {
        localStorage.setItem(CLAVE_TAREAS, valor ? "1" : "0");
      } catch {
        // es solo una comodidad
      }
      set({ tareasAbiertas: valor });
    },

    suscribirMods: (sesion, quien) => {
      const quienes = miranMods.get(sesion) ?? new Set<string>();
      miranMods.set(sesion, quienes);
      const antes = quienes.size;
      quienes.add(quien);
      const v = get().sesiones[sesion];
      if (antes === 0 && v?.capacidades.includes("mods") && v.estado !== "terminada") {
        void ordenar(sesion, { orden: "mods_suscribir", id: nuevoId(), activo: true });
      }
      return () => {
        const q = miranMods.get(sesion);
        if (!q?.delete(quien) || q.size > 0) return;
        miranMods.delete(sesion);
        const w = get().sesiones[sesion];
        if (w?.capacidades.includes("mods") && w.estado !== "terminada") {
          void ordenar(sesion, { orden: "mods_suscribir", id: nuevoId(), activo: false });
        }
      };
    },

    correrComando: async (sesion, nombre, argumentos, opciones) => {
      const v = get().sesiones[sesion];
      if (!v || !v.capacidades.includes("comandos") || v.estado === "terminada") return false;
      return ordenar(sesion, {
        orden: "comando",
        id: nuevoId(),
        nombre,
        ...(argumentos ? { argumentos } : {}),
        ...(opciones?.silencioso ? { silencioso: true } : {}),
      });
    },

    respuestas: (sesion, respuestas) => {
      for (const r of respuestas) {
        const acuse = r?.orden_id ? acusesPregunta.get(r.orden_id) : undefined;
        if (acuse) {
          acusesPregunta.delete(r.orden_id);
          acuse(r.ok);
        }
        const vigilada = r?.orden_id ? vigiladas.get(r.orden_id) : undefined;
        if (!vigilada || vigilada.sesion !== sesion) continue;
        vigiladas.delete(r.orden_id);
        if (r.ok) continue;
        get().aplicarLocal(sesion, [{ tipo: "local_orden_fallida", sesion, ts: Date.now(), orden: r.orden_id, error: r.error }]);
        // Lo que escribió vuelve al compositor, si está vacío: corregir un comando mal escrito es más fácil.
        const b = get().borradores[sesion];
        if ((vigilada.texto || vigilada.adjuntos.length) && (!b || (!b.texto.trim() && b.adjuntos.length === 0))) {
          get().fijarBorrador(sesion, { texto: vigilada.texto, adjuntos: vigilada.adjuntos });
        }
      }
    },
  };
  return estado;
});

/** La cola de una sesión (§ 4.9), con un selector estrecho: no cambia con la vista. */
export function useCola(sesion: IdSesion): readonly MensajeEnCola[] {
  return usePanelClaude((s) => s.colas[sesion] ?? SIN_COLA);
}

// ── Suscribirse a una parte de la vista ─────────────────────────────────────
//
// La vista de una sesión cambia con cada evento (un delta de texto, una lectura
// de consumo). Quien se suscribe a la vista entera se vuelve a dibujar con cada
// uno; con estos ganchos, solo cuando cambia lo que lee (`DEF-221`).

/**
 * Una parte de la vista de la sesión: `elegir` devuelve un campo o algo
 * derivado que conserve su identidad (un texto, un número, un campo de la
 * vista). `undefined` si la sesión no tiene vista.
 */
export function useVista<T>(sesion: IdSesion, elegir: (v: VistaSesion) => T): T | undefined {
  return usePanelClaude((s) => {
    const v = s.sesiones[sesion];
    return v === undefined ? undefined : elegir(v);
  });
}

/**
 * La vista de la sesión, pero renovada solo cuando cambia alguno de `campos`
 * (o lo que devuelve `clave`, si se da): entre medio se devuelve la anterior,
 * con los demás campos como estaban. Para quien lee varios campos de la vista
 * y debe declararlos todos: un campo que lee y no está en la lista se queda viejo.
 */
export function useVistaPor(
  sesion: IdSesion,
  campos: readonly (keyof VistaSesion)[],
  clave?: (v: VistaSesion) => unknown,
): VistaSesion | undefined {
  const ultima = useRef<{ v: VistaSesion; k: unknown } | undefined>(undefined);
  return usePanelClaude((s) => {
    const v = s.sesiones[sesion];
    if (v === undefined) {
      ultima.current = undefined;
      return undefined;
    }
    const u = ultima.current;
    const k = clave?.(v);
    if (u && (u.v === v || (u.v.id === v.id && Object.is(u.k, k) && campos.every((c) => u.v[c] === v[c])))) return u.v;
    ultima.current = { v, k };
    return v;
  });
}

// «Mencionar» y soltar desde el explorador llegan por `lib/ia/sesion/soltar.ts`.
registrarAdjuntarClaude((sesion, ruta) => usePanelClaude.getState().adjuntar(sesion, ruta));

// ── Rehacer una vista desde su registro ─────────────────────────────────────

/** Las sesiones que se están rehaciendo, con lo que llegó en vivo mientras tanto. */
const rehaciendo = new Map<IdSesion, EventoSesion[]>();

/**
 * Rehace la vista de una sesión desde su registro (`claude_registro`) sin perder
 * lo que llega en vivo mientras se lee (`DEF-228`): esos eventos esperan y van
 * después del registro, sin repetir los que ya estaban en él. Antes, con la
 * sesión trabajando, la vista quedaba con lo vivo solo (sin la conversación
 * ni los subagentes anunciados antes) o perdía lo que llegó en la espera.
 *
 * - `si_falta`: solo si la sesión no tiene vista (abrirla, la ventana propia).
 *   Si no se pudo leer, queda una vista vacía.
 * - `reemplazar`: la vista que hay se tira y se rehace (volver de la ventana
 *   propia). Si no se pudo leer, queda la que había.
 *
 * `antes` corre ya con lo vivo en espera y antes de leer: la ventana propia
 * adopta ahí la sesión, para que nada de lo que le llega desde ese momento
 * arme una vista sin el registro.
 *
 * Devuelve si se pudo leer el registro.
 */
export async function rehacerDesdeRegistro(
  sesion: IdSesion,
  modo: "si_falta" | "reemplazar",
  antes?: () => Promise<void>,
): Promise<boolean> {
  if (rehaciendo.has(sesion)) return false;
  rehaciendo.set(sesion, []);
  let registro: EventoSesion[] | null = null;
  try {
    if (antes) await antes();
    registro = await panelClaude.registro(sesion);
  } catch {
    registro = null;
  }
  const vivos = rehaciendo.get(sesion) ?? [];
  rehaciendo.delete(sesion);
  const panel = usePanelClaude.getState();
  if (registro && (modo === "reemplazar" || !panel.sesiones[sesion])) {
    if (modo === "reemplazar") panel.olvidar(sesion);
    panel.aplicar(sesion, unirRegistroYVivos(registro, vivos));
    return true;
  }
  if (!registro && modo === "si_falta" && !panel.sesiones[sesion]) panel.aplicar(sesion, []);
  if (vivos.length) panel.aplicar(sesion, vivos);
  return registro !== null;
}

// ── La escucha de los eventos de Rust ───────────────────────────────────────

let escuchando: Promise<void> | null = null;

/**
 * Instala, una vez por ventana, la escucha de los eventos del panel: Rust los
 * reemite a la ventana dueña de la sesión (`canal.ts`). El cascarón la llama al
 * montar la pestaña; llamarla otra vez no hace nada.
 */
export function iniciarEscuchaPanelClaude(): Promise<void> {
  escuchando ??= (async () => {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const ventana = getCurrentWebviewWindow();
    // Solo lo que emite Rust para esta ventana trae su clave (ver `canal.ts`).
    const clave = await panelClaude.claveEventos();
    await ventana.listen<{ sesion: IdSesion; eventos: EventoSesion[] } & ConClave>(EVENTO_TAURI, ({ payload }) => {
      if (payload?.clave !== clave || !payload.sesion || !Array.isArray(payload.eventos)) return;
      // Mientras se rehace desde el registro, espera para ir después de él.
      const enEspera = rehaciendo.get(payload.sesion);
      if (enEspera) {
        enEspera.push(...payload.eventos);
        return;
      }
      usePanelClaude.getState().aplicar(payload.sesion, payload.eventos);
    });
    // Las respuestas a las órdenes (las de los botones de los mods las sigue también `pulsarModsStore`).
    await ventana.listen<{ sesion: IdSesion; respuestas: RespuestaOrden[] } & ConClave>(EVENTO_TAURI_RESPUESTAS, ({ payload }) => {
      if (payload?.clave !== clave || !payload.sesion || !Array.isArray(payload.respuestas) || vigiladas.size === 0) return;
      usePanelClaude.getState().respuestas(payload.sesion, payload.respuestas);
    });
    // El nombre nuevo de una sesión (`DEF-226`), a todas las ventanas: el de la
    // vista, si esta ventana la tiene, y el de la lista.
    await ventana.listen<{ sesion: IdSesion; titulo: string } & ConClave>(EVENTO_TAURI_TITULO, ({ payload }) => {
      if (payload?.clave !== clave || !payload.sesion || typeof payload.titulo !== "string") return;
      const v = usePanelClaude.getState().sesiones[payload.sesion];
      if (v && v.titulo !== payload.titulo) {
        usePanelClaude.getState().aplicar(payload.sesion, [{ tipo: "titulo", sesion: payload.sesion, ts: v.actualizada, titulo: payload.titulo }]);
      }
      useClaudeUi.getState().setTituloResumen(payload.sesion, payload.titulo);
    });
    await ventana.listen<{ sesion: IdSesion; codigo?: number | null; descartada?: boolean } & ConClave>(EVENTO_TAURI_FIN, ({ payload }) => {
      if (payload?.clave !== clave || !payload.sesion) return;
      // Nadie escribió nada en ella: no queda guardada (`FUN-S-53`).
      if (payload.descartada) {
        const { sesion } = payload;
        void import("@/lib/claude/acciones").then((a) => a.olvidarSinUsar(sesion));
        return;
      }
      const v = usePanelClaude.getState().sesiones[payload.sesion];
      if (v?.estado === "terminada") return;
      const motivo = payload.codigo === undefined || payload.codigo === null ? undefined : `Claude Code se cerró (código ${payload.codigo}).`;
      usePanelClaude.getState().aplicar(payload.sesion, [{ tipo: "chau", sesion: payload.sesion, ts: Date.now(), motivo }]);
    });
  })().catch((e) => {
    escuchando = null;
    throw e;
  });
  return escuchando;
}
