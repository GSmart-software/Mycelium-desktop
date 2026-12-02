/**
 * El modo de permisos de la sesión desde la pestaña (`FUN-S-52`, capacidad
 * `modo_permisos`).
 *
 * **Leerlo** es de la API: `$.state.get({ plugin: "engine", key: "mode" })` y
 * el hook `state.set` con ese mismo par avisan el modo y cada cambio (Shift+Tab
 * en la terminal cruda, Claude que sale del plan al aprobarlo).
 *
 * **Cambiarlo**, no: la API no tiene una llamada para eso, y de comandos solo
 * está `/plan`. Lo que hay es la acción del motor `chat:cycleMode` (Shift+Tab),
 * que pasa al modo siguiente: normal → aceptar ediciones → plan → (omitir
 * permisos, si se lanzó con ese permiso) → (auto, si la cuenta lo tiene) →
 * normal. El adaptador pide a Rust una pulsación por paso (`modo_teclas`) y
 * mira en qué modo quedó, hasta el elegido. Si vuelve al de partida sin
 * pasar por él, ese modo no está en esta sesión.
 */

/** Los modos que la pestaña ofrece, en el orden del ciclo de Claude Code. */
export const MODOS_CAMBIABLES = ["default", "acceptEdits", "plan", "auto"];

/**
 * Omitir permisos (`bypassPermissions`) no se ofrece: Claude Code solo lo deja
 * entrar al ciclo si se lanzó con `--dangerously-skip-permissions` (o
 * `--allow-dangerously-skip-permissions`), y Mycelium no lo lanza así.
 */
export const MODO_OMITIR = "bypassPermissions";

/** Lo más que se pulsa por cambio: el ciclo más largo tiene cinco modos. */
export const TOPE_PULSACIONES = 5;

/** Por qué no se puede pedir `modo`, o `null`. */
export function modoInvalido(modo) {
  if (typeof modo !== "string" || !modo) return "Falta el modo.";
  if (modo === MODO_OMITIR) return "Omitir permisos no se puede activar desde Mycelium: Claude Code lo permite solo si se lanza con --dangerously-skip-permissions.";
  if (!MODOS_CAMBIABLES.includes(modo)) return `Modo desconocido: ${modo}.`;
  return null;
}

/** El nombre de un modo para un mensaje. */
export function nombreModo(modo) {
  switch (modo) {
    case "default":
      return "Normal";
    case "acceptEdits":
      return "Aceptar ediciones";
    case "plan":
      return "Plan";
    case "auto":
      return "Auto";
    case "bypassPermissions":
      return "Omitir permisos";
    case "dontAsk":
      return "No preguntar";
    default:
      return String(modo);
  }
}

/**
 * Recorre el ciclo de modos hasta `objetivo`.
 *
 * @param {object} a
 * @param {string} a.objetivo el modo pedido
 * @param {string | undefined} a.inicial el modo de ahora
 * @param {(actual: string) => Promise<string | null>} a.pulsar pulsa una vez y
 *   devuelve el modo en que quedó, `null` si no cambió a tiempo
 * @param {number} [a.tope]
 * @returns {Promise<{ ok: boolean, modo: string | undefined, pulsaciones: number, motivo?: "no_disponible" | "sin_cambio" | "tope" | "sin_modo" }>}
 */
export async function recorrerModos({ objetivo, inicial, pulsar, tope = TOPE_PULSACIONES }) {
  if (!inicial) return { ok: false, modo: inicial, pulsaciones: 0, motivo: "sin_modo" };
  if (inicial === objetivo) return { ok: true, modo: inicial, pulsaciones: 0 };
  let actual = inicial;
  for (let i = 1; i <= tope; i++) {
    const nuevo = await pulsar(actual);
    if (!nuevo || nuevo === actual) return { ok: false, modo: actual, pulsaciones: i, motivo: "sin_cambio" };
    actual = nuevo;
    if (actual === objetivo) return { ok: true, modo: actual, pulsaciones: i };
    // Dio la vuelta entera sin pasar por él: no está en esta sesión.
    if (actual === inicial) return { ok: false, modo: actual, pulsaciones: i, motivo: "no_disponible" };
  }
  return { ok: false, modo: actual, pulsaciones: tope, motivo: "tope" };
}

/** El error de un recorrido que no llegó, para la respuesta de la orden. */
export function errorDeRecorrido(r, objetivo) {
  const quedo = r.modo ? ` La sesión quedó en «${nombreModo(r.modo)}».` : "";
  switch (r.motivo) {
    case "no_disponible":
      return objetivo === "auto"
        ? "El modo Auto no está disponible en esta sesión (depende de tu cuenta y de tu configuración de Claude Code)."
        : `El modo «${nombreModo(objetivo)}» no está disponible en esta sesión.`;
    case "sin_cambio":
      return `Claude Code no cambió de modo: puede haber un diálogo abierto (míralo en la terminal cruda) o el modo está fijado por tu configuración.${quedo}`;
    case "sin_modo":
      return "Claude Code no informa el modo de permisos de esta sesión.";
    default:
      return `No se llegó al modo «${nombreModo(objetivo)}».${quedo}`;
  }
}
