/**
 * La pestaña de Claude (`FUN-XL-06`, spec § 3.1): sus ids sentinela.
 *
 * Como una consola (`terminal:<uuid>`), cada pestaña de Claude muestra **una**
 * sesión y viaja en el árbol de pestañas como `claude:<id de sesión>`. Una
 * pestaña que todavía no lanzó Claude Code —la pantalla «¿Qué hacemos hoy en el
 * vault?», a la que se llega con **+** o Ctrl+N— lleva un id de borrador
 * (`claude:nueva-<uuid>`): la sesión real nace al enviar el primer mensaje y la
 * pestaña pasa a su id.
 *
 * Vive aparte y sin dependencias, como `lib/terminalBase.ts`: lo importan las
 * pestañas, los panes y el rail, que están siempre montados.
 */

/** Prefijo de las pestañas de Claude en el tabsStore. */
export const CLAUDE_TAB_PREFIX = "claude:";

/** Prefijo de las sesiones que todavía no se lanzaron (la pantalla de sesión nueva). */
const BORRADOR = "nueva-";

export const tabIdDeSesion = (sesion: string) => `${CLAUDE_TAB_PREFIX}${sesion}`;
export const sesionDeTab = (tabId: string) => tabId.slice(CLAUDE_TAB_PREFIX.length);
export const esTabClaude = (tabId: string) => tabId.startsWith(CLAUDE_TAB_PREFIX);

/** Un id de sesión nuevo, sin lanzar. */
export const nuevoBorrador = () => `${BORRADOR}${crypto.randomUUID()}`;
/** ¿Es una pestaña de sesión nueva, sin Claude Code corriendo todavía? */
export const esBorrador = (sesion: string) => sesion.startsWith(BORRADOR);
