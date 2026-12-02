/**
 * El canal entre un adaptador y Mycelium (`FUN-XL-06`). Solo constantes y tipos:
 * lo implementan `src-tauri/src/panel_claude/` (el lado de Mycelium) y el mod
 * `src-tauri/recursos/mod-claude/` (el adaptador de Claude Code).
 *
 * ## Cómo arranca una sesión
 *
 * Mycelium lanza Claude Code **normal**, en un PTY oculto con cwd en el vault:
 *
 *   claude --session-id <uuid> --plugin-dir <recursos>/mod-claude [--resume <uuid>]
 *
 * con estas variables de entorno (`ENTORNO`): la URL del servidor local, un token
 * de arranque y el id. El mod **solo se activa si están las tres**: en una consola
 * cualquiera no hace nada. El mod va dentro de la app, no en el vault: no hay que
 * instalar nada ni puede quedar viejo respecto de Mycelium.
 *
 * ## El servidor (Rust)
 *
 * HTTP/1.1 en `127.0.0.1`, puerto efímero, uno para toda la app. Cada pedido
 * lleva `Authorization: Bearer <token>`; el token identifica la sesión (y su
 * ventana). Sin token válido: 401 y nada más. Cuerpos JSON, tope `TOPE_CUERPO`.
 *
 * | Ruta | Método | Cuerpo | Respuesta |
 * |---|---|---|---|
 * | `/canje` | POST | — | `{ token }`: el token de la sesión (agregado; ver abajo) |
 * | `/eventos` | POST | `EventoSesion[]` (en lote, en orden) | 204 |
 * | `/ordenes?espera=<ms>` | GET | — | `OrdenSesion[]`: espera hasta `espera` (máx. `ESPERA_MAX_MS`) a que haya alguna; vacío si no hubo |
 * | `/respuestas` | POST | `RespuestaOrden[]` | 204 |
 *
 * Rust no interpreta los eventos: los reemite a la ventana dueña de la sesión
 * como el evento Tauri `EVENTO_TAURI` con `{ sesion, eventos }`, y además los
 * agrega al registro de la sesión (`<datos de la app>/panel-claude/<uuid>.jsonl`)
 * para poder redibujarla al reabrir la pestaña o reiniciar la app.
 *
 * ## El token de arranque se canjea una vez (agregado)
 *
 * Todo lo que Claude Code lanza (la herramienta Bash, los servidores MCP) hereda
 * su entorno. Por eso el token de `ENTORNO.token` es **de arranque**: solo sirve
 * para un `POST /canje`, una sola vez, que devuelve el **token de la sesión**.
 * El adaptador lo canjea al arrancar, quita la variable del entorno de Claude
 * Code y usa el de la sesión en todo lo demás; las demás rutas no aceptan el de
 * arranque, y `/canje` no acepta el de la sesión.
 *
 * Si Claude Code recarga el mod en el mismo proceso (`DEF-233`), la copia nueva
 * ya no tiene el de arranque: sigue con el de la sesión, que la anterior dejó en
 * el `$.state` de la sesión (memoria del motor, no el entorno ni el disco). Si
 * el mod se calla igual, Mycelium lo nota (sin pedidos abiertos por
 * `SILENCIO_MAX` de `canal.rs`) y la pestaña recibe `local_canal`.
 */

export const ENTORNO = {
  url: "MYCELIUM_PANEL_URL",
  token: "MYCELIUM_PANEL_TOKEN",
  sesion: "MYCELIUM_PANEL_SESION",
  /** Ruta absoluta del vault, para que el mod relativice las rutas. */
  vault: "MYCELIUM_PANEL_VAULT",
} as const;

export const RUTAS = { eventos: "/eventos", ordenes: "/ordenes", respuestas: "/respuestas", canje: "/canje" } as const;

export const ESPERA_MAX_MS = 25_000;
export const TOPE_CUERPO = 4 * 1024 * 1024;

/**
 * Agregado: todos los eventos Tauri del panel (`EVENTO_TAURI*`) los emite Rust
 * solo a la ventana que corresponde y llevan `clave`, la de esa ventana
 * (`panelClaude.claveEventos()`). El JavaScript de cualquier ventana puede
 * emitir un evento con el mismo nombre, así que los oyentes descartan el que
 * no trae la clave.
 */
export type ConClave = { clave?: string };

/** Evento Tauri con el que llegan los eventos a la ventana: `{ sesion, eventos: EventoSesion[] }`. */
export const EVENTO_TAURI = "panel-claude-eventos";
/** Evento Tauri cuando el proceso de una sesión termina: `{ sesion, codigo }`. */
export const EVENTO_TAURI_FIN = "panel-claude-fin";
/**
 * Evento Tauri con las respuestas del adaptador a las órdenes (lo que llega a
 * `/respuestas`): `{ sesion, respuestas: RespuestaOrden[] }`.
 */
export const EVENTO_TAURI_RESPUESTAS = "panel-claude-respuestas";
/**
 * Evento Tauri con el nombre nuevo de una sesión, a **todas** las ventanas con
 * el panel (`DEF-226`): `{ sesion, titulo }`. El nombre es el de la sesión de
 * Claude Code; lo decide Rust (`titulo_efectivo`).
 */
export const EVENTO_TAURI_TITULO = "panel-claude-titulo";
/**
 * Id de consola del PTY oculto de una sesión (`claude_terminal_cruda`): la consola
 * de siempre (`lib/terminal.ts`) lo abre con `terminal_abrir`, que en Rust
 * **adjunta** en vez de lanzar, y `terminal_cerrar` lo suelta sin matar a Claude.
 */
export const PREFIJO_TERMINAL_CRUDA = "claude-";
