/**
 * El modo `!` desde la pestaña de Claude (`FUN-XL-06`, orden `bash`,
 * capacidad `bash`): `!git status` en el compositor corre el comando como en
 * la consola, sin pasar por el modelo.
 *
 * La API de hooks no tiene un modo bash (`$.prompt.submit` lo manda al modelo
 * como texto, y `$.prompt.fill` con `!` delante tampoco entra al modo: probado
 * con Claude Code 2.1.332 el 2026-11-28). Así que se **teclea** en el prompt de
 * la terminal oculta, con cuidado:
 *
 * 1. Con la sesión quieta, sin permisos pendientes, sin un comando corriendo,
 *    sin un panel de otro mod con el teclado y sin un diálogo (`fill` lo dice).
 * 2. `$.prompt.fill("")` vacía el prompt; un Retroceso (`salir`) saca del modo
 *    `!` si quedó puesto (en un prompt vacío normal, no hace nada).
 * 3. `!` (`modo`): en un prompt vacío entra al modo y no queda en el texto. Si
 *    queda como texto, no entró: se limpia y se intenta una vez más.
 * 4. El comando (`texto`) y, si el prompt dice exactamente eso, Enter.
 * 5. El acuse es el `session.append` con `<bash-input>` que escribe el motor.
 *    Si en vez de eso llega un `prompt.submit` con el comando (se perdió el
 *    modo), se descarta: el comando nunca llega al modelo como mensaje.
 *
 * El adaptador nunca manda bytes: avisa `bash_teclas { bash, paso }` y Rust
 * escribe lo de ese paso de una lista cerrada (`panel_claude/bash.rs`), y el
 * texto del comando es el que Rust recibió en la orden, validado allí también.
 */

/** Lo más largo que se acepta (una línea de consola). */
export const TOPE_COMANDO = 2000;

/** Por qué un comando no se puede teclear, o `null` si se puede. */
export function bashInvalido(comando) {
  if (typeof comando !== "string" || !comando.trim()) return "Falta el comando.";
  if (comando.length > TOPE_COMANDO) return `El comando es demasiado largo (más de ${TOPE_COMANDO} caracteres).`;
  if (/[\r\n]/.test(comando)) return "El modo ! corre una sola línea: escribe el comando en una línea.";
  // Ningún carácter de control (Tab, Esc, Supr…): serían teclas, no texto.
  if ([...comando].some(esControl)) return "El comando lleva caracteres de control: escríbelo sin ellos.";
  return null;
}

/** Un carácter de control (C0, Supr, C1) o un separador de línea Unicode (U+2028, U+2029). */
function esControl(c) {
  const n = c.codePointAt(0) ?? 0;
  return n < 0x20 || (n >= 0x7f && n <= 0x9f) || n === 0x2028 || n === 0x2029;
}

const ENTRADA = /^<bash-input>([\s\S]*)<\/bash-input>$/;
const SALIDA = /<bash-stdout>([\s\S]*?)<\/bash-stdout>/;
const ERRORES = /<bash-stderr>([\s\S]*?)<\/bash-stderr>/;

/** El texto de un mensaje de `session.append` (su primer bloque de texto). */
export function textoDeMensaje(m) {
  const c = m?.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  const b = c.find((x) => x && x.type === "text" && typeof x.text === "string");
  return b ? b.text : "";
}

/**
 * Lo que es un mensaje del modo `!` en la transcripción (`door: "command"`):
 * `{ entrada }` el comando, `{ salida, errores }` lo que imprimió, o `null`.
 */
export function leerBash(texto) {
  if (typeof texto !== "string") return null;
  const t = texto.trim();
  const e = ENTRADA.exec(t);
  if (e) return { entrada: e[1] };
  const s = SALIDA.exec(t);
  const r = ERRORES.exec(t);
  if (!s && !r) return null;
  return { salida: s ? s[1] : "", errores: r ? r[1].replace(/^\n+/, "") : "" };
}

/** Si el texto con que empieza un turno es la salida de un `!` (no lleva globo del usuario). */
export function esTextoBash(texto) {
  return typeof texto === "string" && /^\s*<bash-(input|stdout|stderr)>/.test(texto);
}

/** Lo que se muestra de la salida: lo normal y, debajo, lo de error. */
export function salidaBash({ salida, errores }) {
  const partes = [salida?.replace(/\s+$/, ""), errores?.replace(/\s+$/, "")].filter(Boolean);
  return partes.join("\n");
}
