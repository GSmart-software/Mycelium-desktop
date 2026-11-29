import { create } from "zustand";
import type { EventoSesion, IdSesion, RespuestaOrden } from "@/lib/ia/sesion/protocolo";
import { EVENTO_TAURI, EVENTO_TAURI_RESPUESTAS, type ConClave } from "@/lib/ia/sesion/canal";
import { panelClaude } from "@/lib/ia/sesion/comandos";
import { debeReintentar, mensajePulsar, type ResultadoPulsar } from "@/components/claude/mods/pulsar";
import { usePanelClaude } from "@/stores/panelClaudeStore";

/**
 * Pulsar los botones de los otros mods desde la pestaña de Claude (`FUN-XL-06`,
 * spec § 10.1; orden `mods_pulsar`, capacidad `mods_pulsar`).
 *
 * Aparte de `panelClaudeStore` a propósito: una pulsación dura medio segundo y
 * no debe redibujar la conversación. La franja y la vista «Mods» leen de aquí
 * qué botón se está pulsando (queda marcado, sin animación) y el aviso, si
 * falló.
 *
 * - **Una a la vez por sesión**: el adaptador arma un solo botón.
 * - Manda `mods_pulsar` y espera su `mods_pulsar_fin` (llega con los eventos de
 *   la sesión) o la respuesta de la orden, si no se pudo armar (`ocupado`,
 *   `no_a_la_vista`, `sin_atajo`). Sin nada en `ESPERA_MS`, `sin_respuesta`.
 * - Con `sin_acuse`, `fallo`, `ocupado` o `sin_respuesta`, **un reintento**
 *   automático; si vuelve a fallar, un aviso discreto con el motivo en palabras
 *   (`components/claude/mods/pulsar.ts`), que se va solo.
 */

export type Pulsacion = { mod: string; sitio: "banda" | "panel"; panel?: string; boton: string };

/** Un aviso de una pulsación fallida, y dónde se pulsó (ahí se muestra). */
export type AvisoPulsar = { texto: string; sitio: "banda" | "panel" };

type Estado = {
  /** El botón que se está pulsando en cada sesión. */
  pulsando: Record<IdSesion, Pulsacion | undefined>;
  /** El último aviso de una pulsación fallida, por sesión. */
  avisos: Record<IdSesion, AvisoPulsar | undefined>;
  /** Pulsa un botón de otro mod. Devuelve si corrió. */
  pulsar: (sesion: IdSesion, p: Pulsacion) => Promise<boolean>;
  cerrarAviso: (sesion: IdSesion) => void;
};

/** Lo máximo que se espera el resultado (el adaptador corta a los 3 s). */
const ESPERA_MS = 6000;
const PAUSA_REINTENTO_MS = 400;
const DURA_AVISO_MS = 12_000;

/** Pulsaciones esperando su resultado: id de la orden → resolver. */
const esperas = new Map<string, (r: ResultadoPulsar) => void>();

const nuevoId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

const dormir = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Una orden `mods_pulsar` y su resultado. */
async function intentar(sesion: IdSesion, p: Pulsacion): Promise<ResultadoPulsar> {
  const id = nuevoId();
  const resultado = new Promise<ResultadoPulsar>((resolver) => {
    const plazo = setTimeout(() => {
      esperas.delete(id);
      resolver({ ok: false, error: "sin_respuesta" });
    }, ESPERA_MS);
    esperas.set(id, (r) => {
      clearTimeout(plazo);
      esperas.delete(id);
      resolver(r);
    });
  });
  try {
    await panelClaude.ordenar(sesion, {
      orden: "mods_pulsar",
      id,
      mod: p.mod,
      sitio: p.sitio,
      ...(p.panel ? { panel: p.panel } : {}),
      boton: p.boton,
    });
  } catch (e) {
    esperas.get(id)?.({ ok: false, error: `envio: ${String(e)}` });
  }
  return resultado;
}

const relojesAviso = new Map<IdSesion, ReturnType<typeof setTimeout>>();

export const usePulsarMods = create<Estado>()((set, get) => ({
  pulsando: {},
  avisos: {},

  pulsar: async (sesion, p) => {
    const v = usePanelClaude.getState().sesiones[sesion];
    if (!v || !v.capacidades.includes("mods_pulsar") || v.estado === "terminada") return false;
    if (get().pulsando[sesion]) return false;
    set((s) => ({ pulsando: { ...s.pulsando, [sesion]: p }, avisos: { ...s.avisos, [sesion]: undefined } }));
    let r: ResultadoPulsar;
    if (usePanelClaude.getState().demos[sesion]) {
      // Una demostración no tiene Claude Code detrás: el botón «corre».
      await dormir(300);
      r = { ok: true };
    } else {
      r = await intentar(sesion, p);
      if (!r.ok && debeReintentar(r.error)) {
        await dormir(PAUSA_REINTENTO_MS);
        r = await intentar(sesion, p);
      }
    }
    set((s) => ({
      pulsando: { ...s.pulsando, [sesion]: undefined },
      ...(r.ok ? {} : { avisos: { ...s.avisos, [sesion]: { texto: mensajePulsar(r.error), sitio: p.sitio } } }),
    }));
    if (!r.ok) {
      clearTimeout(relojesAviso.get(sesion));
      relojesAviso.set(
        sesion,
        setTimeout(() => get().cerrarAviso(sesion), DURA_AVISO_MS),
      );
    }
    return r.ok;
  },

  cerrarAviso: (sesion) => {
    clearTimeout(relojesAviso.get(sesion));
    relojesAviso.delete(sesion);
    if (get().avisos[sesion] !== undefined) set((s) => ({ avisos: { ...s.avisos, [sesion]: undefined } }));
  },
}));

let escuchando: Promise<void> | null = null;

/**
 * Instala, una vez por ventana, la escucha de los resultados: `mods_pulsar_fin`
 * entre los eventos de la sesión y las respuestas a las órdenes. La llaman la
 * franja y la vista «Mods» al montarse; llamarla otra vez no hace nada.
 */
export function iniciarEscuchaPulsar(): Promise<void> {
  escuchando ??= (async () => {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const ventana = getCurrentWebviewWindow();
    // Solo lo que emite Rust para esta ventana trae su clave (ver `canal.ts`).
    const clave = await panelClaude.claveEventos();
    await ventana.listen<{ sesion: IdSesion; eventos: EventoSesion[] } & ConClave>(EVENTO_TAURI, ({ payload }) => {
      if (payload?.clave !== clave || !esperas.size || !Array.isArray(payload.eventos)) return;
      for (const e of payload.eventos) {
        if (e.tipo === "mods_pulsar_fin") esperas.get(e.pulsar)?.({ ok: e.ok, ...(e.error ? { error: e.error } : {}) });
      }
    });
    await ventana.listen<{ sesion: IdSesion; respuestas: RespuestaOrden[] } & ConClave>(EVENTO_TAURI_RESPUESTAS, ({ payload }) => {
      if (payload?.clave !== clave || !esperas.size || !Array.isArray(payload.respuestas)) return;
      // Solo las que no se armaron: las armadas terminan en `mods_pulsar_fin`.
      for (const r of payload.respuestas) if (r && !r.ok) esperas.get(r.orden_id)?.({ ok: false, error: r.error });
    });
  })().catch((e) => {
    escuchando = null;
    throw e;
  });
  return escuchando;
}
