/**
 * La lógica pura del tablero de la sesión y de los pendientes del vault
 * (`FUN-XL-06`, spec § 5 y § 4.10): las reglas de quién puede qué, lo que le
 * llega a la IA con `leer` y las transformaciones que usan el store
 * (`stores/tableroStore.ts`) y la op `tablero` del MCP (`lib/mcpTablero.ts`).
 *
 * Sin efectos ni imports de valores: se prueba en `scripts/test-tablero.mjs`.
 *
 * Reglas de los fijados (§ 5.5):
 * - El usuario fija y desfija todo: notas, archivos y mensajes, también lo de la IA.
 * - La IA solo fija notas o archivos **para mirar**, con su motivo, y quita
 *   **lo suyo**: desfijar lo del usuario responde `FIJADO_POR_USUARIO`. No fija
 *   mensajes.
 * - Si la IA fijó algo y el usuario lo fija también, pasa a ser del usuario.
 * - `proponer` deja una propuesta que espera al usuario: la IA nunca escribe sola
 *   en el vault desde el tablero.
 *
 * Reglas de «Por decidir» (las decisiones que la IA deja al usuario):
 * - `preguntar` no duplica: la misma pregunta abierta (mismo texto plegado)
 *   devuelve la que ya estaba. Hay un tope de abiertas por sesión.
 * - La IA no responde por el usuario: solo `resolver`, que la cierra como
 *   `resuelta` por la IA. Responder (y descartar) es del usuario, desde el tablero.
 * - Lo que el usuario respondió o descartó le llega a la IA como NUEVO en `leer`
 *   hasta que lo lee.
 *
 * Reglas de «Para comprobar» (`FUN-M-62`, lo que solo el usuario puede verificar):
 * - `comprobar` deja uno o varios pasos de una vez, agrupados bajo un `titulo`
 *   opcional. Un paso igual a otro que sigue esperando no se duplica.
 * - El usuario marca ✓ o ✗, con un comentario opcional, y puede reabrirla.
 *   **Solo queda anotado**: no se le manda ningún mensaje a Claude.
 * - La IA lo ve al `leer` (NUEVO hasta que lo lee) y quita lo suyo con `retirar`
 *   (un paso o el grupo entero), salvo un resultado que todavía no leyó.
 *
 * «En curso» (`FUN-M-63`): una sola entrada que la IA reemplaza con `en_curso`.
 * Al compactar o retomar, el complemento le devuelve a Claude el tablero entero
 * (`contextoParaRetomar`), que la app deja escrito junto al tablero al guardarlo.
 */
import type { IdSesion } from "./protocolo";
import type { AccionTablero, Anotacion, Autor, Comprobacion, Decision, EnCurso, Fijado, Pendiente, PorDecidir, Propuesta, TableroSesion } from "./tablero";

/** Lo que se necesita del mundo: la hora y un generador de ids. */
export type Contexto = { ahora: number; id: () => string };

/** Un error con código, como los demás del MCP. */
export class ErrorTablero extends Error {
  constructor(
    readonly codigo: string,
    mensaje: string,
    readonly datos: unknown = null,
  ) {
    super(mensaje);
  }
}

/** Tope del texto de un elemento: el tablero es para frases, no para notas enteras. */
export const TOPE_TEXTO = 2000;

export type FijadoNota = Extract<Fijado, { tipo: "fijado_nota" }>;
export type FijadoMensaje = Extract<Fijado, { tipo: "fijado_mensaje" }>;

/** Cómo está una ruta fijada en el vault: la decide el índice, no el tablero. */
export type EstadoRuta = "ok" | "en_papelera" | "no_existe";

export function tableroVacio(sesion: IdSesion): TableroSesion {
  return { sesion, decisiones: [], anotaciones: [], propuestas: [], fijados: [], porDecidir: [], comprobaciones: [] };
}

/** Las decisiones pendientes de un tablero (los guardados antes de «Por decidir» no las tienen). */
export const porDecidirDe = (t: TableroSesion): PorDecidir[] => t.porDecidir ?? [];

/** Las comprobaciones de un tablero (los guardados antes de «Para comprobar» no las tienen). */
export const comprobacionesDe = (t: TableroSesion): Comprobacion[] => t.comprobaciones ?? [];

/** Una ruta del vault con `/`, sin `./` delante ni `/` al final. */
export function normalizarRuta(ruta: string): string {
  return ruta.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "");
}

/** ¿Es un id de sesión que se puede usar como nombre de archivo? (lo mismo que valida Rust). */
export function idSesionValido(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.length <= 80 && /^[A-Za-z0-9_-]+$/.test(id);
}

function texto(valor: unknown, campo: string): string {
  const t = typeof valor === "string" ? valor.trim() : "";
  if (!t) throw new ErrorTablero("INVALIDO", `Falta \`${campo}\`.`);
  if (t.length > TOPE_TEXTO) {
    throw new ErrorTablero("INVALIDO", `\`${campo}\` es demasiado largo (${t.length} caracteres; el tope es ${TOPE_TEXTO}). El tablero es para frases cortas; lo largo va al vault.`);
  }
  return t;
}

const vivo = <T extends { descartado?: number }>(x: T) => x.descartado === undefined;

// ── Acciones del usuario y comunes ───────────────────────────────────────────

export function agregarNota(
  t: TableroSesion,
  tipo: "decision" | "anotacion",
  valor: string,
  autor: Autor,
  ctx: Contexto,
  porque?: string,
): { tablero: TableroSesion; item: Decision | Anotacion } {
  const base = { id: ctx.id(), autor, creado: ctx.ahora, sesion: t.sesion, visto: autor === "usuario" };
  if (tipo === "decision") {
    const item: Decision = { ...base, tipo, texto: texto(valor, "texto"), ...(porque?.trim() ? { porque: porque.trim() } : {}) };
    return { tablero: { ...t, decisiones: [...t.decisiones, item] }, item };
  }
  const item: Anotacion = { ...base, tipo, texto: texto(valor, "texto") };
  return { tablero: { ...t, anotaciones: [...t.anotaciones, item] }, item };
}

type Item = Decision | Anotacion | Propuesta | Fijado | PorDecidir | Comprobacion;

/** Busca un elemento por id en cualquier sección. */
export function buscarItem(t: TableroSesion, id: string): Item | undefined {
  return [...t.decisiones, ...t.anotaciones, ...t.propuestas, ...t.fijados, ...porDecidirDe(t), ...comprobacionesDe(t)].find((x) => x.id === id);
}

/** Aplica `f` al elemento `id` en la sección que lo tenga. */
export function cambiarItem(t: TableroSesion, id: string, f: <T extends Item>(x: T) => T): TableroSesion {
  const en = <T extends { id: string }>(lista: T[]) => (lista.some((x) => x.id === id) ? lista.map((x) => (x.id === id ? (f(x as never) as T) : x)) : lista);
  const pd = porDecidirDe(t);
  const porDecidir = en(pd);
  const co = comprobacionesDe(t);
  const comprobaciones = en(co);
  return {
    ...t,
    decisiones: en(t.decisiones),
    anotaciones: en(t.anotaciones),
    propuestas: en(t.propuestas),
    fijados: en(t.fijados),
    ...(porDecidir !== pd ? { porDecidir } : {}),
    ...(comprobaciones !== co ? { comprobaciones } : {}),
  };
}

export function marcarVisto(t: TableroSesion, id: string): TableroSesion {
  const it = buscarItem(t, id);
  if (!it || (it.visto && !("renombradaDesde" in it && it.renombradaDesde))) return t;
  return cambiarItem(t, id, (x) => {
    const { renombradaDesde: _, ...resto } = x as FijadoNota;
    return { ...(resto as typeof x), visto: true };
  });
}

/** Descarta un elemento: deja de verse, pero queda en el archivo (el historial). */
export function descartar(t: TableroSesion, id: string, ahora: number): TableroSesion {
  return cambiarItem(t, id, (x) => ({ ...x, descartado: ahora, visto: true }));
}

/** El elemento se llevó al vault: queda en el tablero con la marca de lo durable. */
export function marcarEnVault(t: TableroSesion, id: string, ruta: string, ahora: number): TableroSesion {
  const conMarca = cambiarItem(t, id, (x) => ({ ...x, enVault: ruta }));
  // Las propuestas sobre ese elemento ya no esperan a nadie.
  return { ...conMarca, propuestas: conMarca.propuestas.map((p) => (p.sobre === id && vivo(p) ? { ...p, descartado: ahora, visto: true } : p)) };
}

/** El fijado vivo de una ruta, si hay. */
export function fijadoDe(t: TableroSesion, ruta: string): FijadoNota | undefined {
  const r = normalizarRuta(ruta);
  return t.fijados.find((f): f is FijadoNota => f.tipo === "fijado_nota" && vivo(f) && f.ruta === r);
}

export function mensajeFijado(t: TableroSesion, mensaje: string): FijadoMensaje | undefined {
  return t.fijados.find((f): f is FijadoMensaje => f.tipo === "fijado_mensaje" && vivo(f) && f.mensaje === mensaje);
}

/**
 * Fija una nota o un archivo. Del usuario: si ya estaba fijado por la IA, pasa
 * a ser suyo. De la IA: necesita motivo; si ya estaba fijado por el usuario, no
 * cambia nada; si era suyo, actualiza el motivo.
 */
export function fijarNota(
  t: TableroSesion,
  rutaCruda: string,
  autor: Autor,
  ctx: Contexto,
  motivo?: string,
): { tablero: TableroSesion; efecto: "fijado" | "ya_del_usuario" | "actualizado" | "ahora_del_usuario" } {
  const ruta = normalizarRuta(rutaCruda);
  if (!ruta) throw new ErrorTablero("INVALIDO", "Falta `ruta`.");
  const previo = fijadoDe(t, ruta);
  if (autor === "ia") {
    const m = texto(motivo, "motivo");
    if (previo?.autor === "usuario") return { tablero: t, efecto: "ya_del_usuario" };
    if (previo) return { tablero: cambiarItem(t, previo.id, (x) => ({ ...x, motivo: m, visto: false })), efecto: "actualizado" };
    const nuevo: FijadoNota = { id: ctx.id(), tipo: "fijado_nota", autor, creado: ctx.ahora, sesion: t.sesion, visto: false, ruta, motivo: m };
    return { tablero: { ...t, fijados: [...t.fijados, nuevo] }, efecto: "fijado" };
  }
  if (previo?.autor === "usuario") return { tablero: t, efecto: "ya_del_usuario" };
  if (previo) {
    return {
      tablero: cambiarItem(t, previo.id, (x) => ({ ...x, autor: "usuario", creado: ctx.ahora, visto: true, leidoPorIa: false })),
      efecto: "ahora_del_usuario",
    };
  }
  const nuevo: FijadoNota = { id: ctx.id(), tipo: "fijado_nota", autor, creado: ctx.ahora, sesion: t.sesion, visto: true, ruta };
  return { tablero: { ...t, fijados: [...t.fijados, nuevo] }, efecto: "fijado" };
}

/**
 * Desfija una ruta. El usuario quita cualquier cosa; la IA solo lo suyo
 * (`FIJADO_POR_USUARIO` si no). Sin fijado: `NO_ENCONTRADO`.
 */
export function desfijarNota(t: TableroSesion, rutaCruda: string, autor: Autor, ahora: number): TableroSesion {
  const ruta = normalizarRuta(rutaCruda);
  const previo = fijadoDe(t, ruta);
  if (!previo) throw new ErrorTablero("NO_ENCONTRADO", `«${ruta}» no está fijada en el tablero de esta sesión.`);
  if (autor === "ia" && previo.autor === "usuario") {
    throw new ErrorTablero(
      "FIJADO_POR_USUARIO",
      `«${ruta}» la fijó el usuario: solo él puede desfijarla. Tú solo quitas lo que fijaste.`,
    );
  }
  return descartar(t, previo.id, ahora);
}

/** Fija un mensaje (solo el usuario): se guarda una copia del texto. */
export function fijarMensaje(t: TableroSesion, mensaje: string, extracto: string, ctx: Contexto): TableroSesion {
  if (mensajeFijado(t, mensaje)) return t;
  const nuevo: FijadoMensaje = {
    id: ctx.id(),
    tipo: "fijado_mensaje",
    autor: "usuario",
    creado: ctx.ahora,
    sesion: t.sesion,
    visto: true,
    mensaje,
    extracto,
  };
  return { ...t, fijados: [...t.fijados, nuevo] };
}

/** Una nota o carpeta cambió de ruta: los fijados la siguen y dicen desde dónde. */
export function seguirRuta(t: TableroSesion, tipo: "nota" | "carpeta", de: string, a: string): TableroSesion {
  const d = normalizarRuta(de);
  const n = normalizarRuta(a);
  if (d === n) return t;
  let cambio = false;
  const fijados = t.fijados.map((f) => {
    if (f.tipo !== "fijado_nota") return f;
    let nueva: string | null = null;
    if (tipo === "nota" && f.ruta === d) nueva = n;
    else if (tipo === "carpeta" && f.ruta.startsWith(`${d}/`)) nueva = n + f.ruta.slice(d.length);
    if (nueva === null) return f;
    cambio = true;
    return { ...f, ruta: nueva, renombradaDesde: f.renombradaDesde ?? f.ruta };
  });
  return cambio ? { ...t, fijados } : t;
}

// ── Por decidir ──────────────────────────────────────────────────────────────

/** Cuántas decisiones abiertas puede dejar la IA en una sesión. */
export const TOPE_POR_DECIDIR = 20;
/** Tope de la pregunta: es una frase, el detalle va en `contexto`. */
export const TOPE_PREGUNTA = 500;
/** Cuántas opciones y de qué largo. */
export const TOPE_OPCIONES = 8;
export const TOPE_OPCION = 300;
/** Cuántas cerradas (ya leídas por la IA) se le recuerdan en `leer`. */
const CERRADAS_EN_LEER = 5;

/** El texto «plegado» para comparar preguntas: sin mayúsculas, tildes, signos ni espacios de más. */
export function plegar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[¿?¡!.,;:«»"'()]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Las abiertas, en orden de creación. */
export function porDecidirAbiertas(t: TableroSesion | undefined): PorDecidir[] {
  return t ? porDecidirDe(t).filter((p) => p.estado === "abierta") : [];
}

/** Valida las opciones y la recomendación de `preguntar`. */
function opcionesDe(crudas: unknown, recomendacion: unknown): { opciones?: string[]; recomendacion?: number | string } {
  let opciones: string[] | undefined;
  if (crudas !== undefined && crudas !== null) {
    if (!Array.isArray(crudas)) throw new ErrorTablero("INVALIDO", "`opciones` es una lista de textos.");
    opciones = crudas.map((o) => (typeof o === "string" ? o.trim() : "")).filter((o) => o.length > 0);
    if (opciones.length !== crudas.length) throw new ErrorTablero("INVALIDO", "Cada opción de `opciones` es un texto no vacío.");
    if (opciones.length > TOPE_OPCIONES) throw new ErrorTablero("INVALIDO", `Demasiadas opciones (${opciones.length}; el tope es ${TOPE_OPCIONES}).`);
    if (opciones.some((o) => o.length > TOPE_OPCION)) {
      throw new ErrorTablero("INVALIDO", `Cada opción va en una línea (hasta ${TOPE_OPCION} caracteres); el detalle, en \`contexto\`.`);
    }
    if (opciones.length === 0) opciones = undefined;
  }
  if (recomendacion === undefined || recomendacion === null || recomendacion === "") return opciones ? { opciones } : {};
  if (typeof recomendacion === "number") {
    if (!opciones || !Number.isInteger(recomendacion) || recomendacion < 0 || recomendacion >= opciones.length) {
      throw new ErrorTablero("INVALIDO", "`recomendacion` como número es el índice (desde 0) de una de las `opciones`.");
    }
    return { opciones, recomendacion };
  }
  if (typeof recomendacion !== "string") throw new ErrorTablero("INVALIDO", "`recomendacion` es el índice de una opción o un texto.");
  const r = recomendacion.trim();
  if (r.length > TOPE_OPCION) throw new ErrorTablero("INVALIDO", `\`recomendacion\` es demasiado larga (hasta ${TOPE_OPCION} caracteres).`);
  // Si nombra una de las opciones, queda como su índice (así se marca su botón).
  const i = opciones ? opciones.findIndex((o) => plegar(o) === plegar(r)) : -1;
  return { ...(opciones ? { opciones } : {}), recomendacion: i >= 0 ? i : r };
}

/**
 * La IA deja una decisión para el usuario. La misma pregunta abierta no se
 * duplica (devuelve la que estaba); con `TOPE_POR_DECIDIR` abiertas, falla.
 */
export function preguntar(
  t: TableroSesion,
  accion: Extract<AccionTablero, { accion: "preguntar" }>,
  ctx: Contexto,
): { tablero: TableroSesion; item: PorDecidir; repetida: boolean } {
  const pregunta = texto(accion.pregunta, "pregunta");
  if (pregunta.length > TOPE_PREGUNTA) {
    throw new ErrorTablero(
      "INVALIDO",
      `\`pregunta\` es demasiado larga (${pregunta.length} caracteres; el tope es ${TOPE_PREGUNTA}). Pon la pregunta corta y el detalle en \`contexto\`.`,
    );
  }
  const contexto = typeof accion.contexto === "string" && accion.contexto.trim() ? texto(accion.contexto, "contexto") : undefined;
  const { opciones, recomendacion } = opcionesDe(accion.opciones, accion.recomendacion);
  const abiertas = porDecidirAbiertas(t);
  const igual = abiertas.find((p) => plegar(p.pregunta) === plegar(pregunta));
  if (igual) return { tablero: t, item: igual, repetida: true };
  if (abiertas.length >= TOPE_POR_DECIDIR) {
    throw new ErrorTablero(
      "DEMASIADAS_ABIERTAS",
      `Ya hay ${abiertas.length} decisiones esperando al usuario en esta sesión (el tope es ${TOPE_POR_DECIDIR}). Cierra con \`resolver\` las que ya no hagan falta, o pregúntale en la conversación.`,
    );
  }
  const item: PorDecidir = {
    id: ctx.id(),
    tipo: "por_decidir",
    autor: "ia",
    creado: ctx.ahora,
    sesion: t.sesion,
    visto: false,
    pregunta,
    ...(contexto ? { contexto } : {}),
    ...(opciones ? { opciones } : {}),
    ...(recomendacion !== undefined ? { recomendacion } : {}),
    estado: "abierta",
    ...(typeof accion.mensaje === "string" && accion.mensaje ? { mensaje: accion.mensaje } : {}),
  };
  return { tablero: { ...t, porDecidir: [...porDecidirDe(t), item] }, item, repetida: false };
}

function porDecidirPorId(t: TableroSesion, id: string): PorDecidir {
  const p = porDecidirDe(t).find((x) => x.id === id);
  if (!p) throw new ErrorTablero("NO_ENCONTRADO", `No hay ninguna decisión pendiente con id «${id}» en este tablero. Léelo con \`leer\` para ver los ids.`);
  return p;
}

/** El texto que se le manda a Claude cuando el usuario responde desde el tablero. */
export function mensajeDeRespuesta(pregunta: string, respuesta: string): string {
  return `Sobre «${pregunta}»: ${respuesta}`;
}

/**
 * El usuario responde una abierta: pasa a `respondida` y queda también como
 * Decisión suya, con la pregunta como contexto. Devuelve el mensaje para Claude.
 */
export function responderPorDecidir(
  t: TableroSesion,
  id: string,
  respuestaCruda: string,
  ctx: Contexto,
): { tablero: TableroSesion; decision: Decision; mensaje: string } {
  const p = porDecidirPorId(t, id);
  if (p.estado !== "abierta") throw new ErrorTablero("INVALIDO", "Esa decisión ya está cerrada.");
  const respuesta = texto(respuestaCruda, "respuesta");
  const conRespuesta = cambiarItem(t, id, (x) => ({
    ...x,
    estado: "respondida",
    respuesta,
    respondidaEn: ctx.ahora,
    resueltaPor: "usuario",
    visto: true,
    leidoPorIa: false,
  }));
  const decision: Decision = {
    id: ctx.id(),
    tipo: "decision",
    autor: "usuario",
    creado: ctx.ahora,
    sesion: t.sesion,
    visto: true,
    texto: respuesta,
    pregunta: p.pregunta,
    // Se le manda a Claude como mensaje: no hace falta marcarla NUEVA también en `leer`.
    leidoPorIa: true,
  };
  return {
    tablero: { ...conRespuesta, decisiones: [...conRespuesta.decisiones, decision] },
    decision,
    mensaje: mensajeDeRespuesta(p.pregunta, respuesta),
  };
}

/** El usuario la descarta: no hace falta decidirla. La IA se entera en su próximo `leer`. */
export function descartarPorDecidir(t: TableroSesion, id: string, ahora: number): TableroSesion {
  const p = porDecidirDe(t).find((x) => x.id === id);
  if (!p || p.estado !== "abierta") return t;
  return cambiarItem(t, id, (x) => ({ ...x, estado: "descartada", resueltaPor: "usuario", respondidaEn: ahora, visto: true, leidoPorIa: false }));
}

/**
 * La IA cierra una decisión: la resolvió sola o el usuario contestó en el chat.
 * No es «responder por el usuario»: queda `resuelta` por la IA, aparte.
 */
export function resolverPorDecidir(
  t: TableroSesion,
  id: string,
  respuestaCruda: string | undefined,
  ahora: number,
): { tablero: TableroSesion; efecto: string } {
  const p = porDecidirPorId(t, id);
  if (p.estado === "respondida" || p.estado === "descartada") {
    const leida = cambiarItem(t, id, (x) => ({ ...x, leidoPorIa: true }));
    const que = p.estado === "respondida" ? `ya la respondió el usuario: «${p.respuesta ?? ""}»` : "el usuario la descartó";
    return { tablero: leida, efecto: `No hacía falta: ${que}.` };
  }
  if (p.estado === "resuelta") return { tablero: t, efecto: "Ya estaba resuelta." };
  const respuesta = typeof respuestaCruda === "string" && respuestaCruda.trim() ? texto(respuestaCruda, "respuesta") : undefined;
  const tablero = cambiarItem(t, id, (x) => ({
    ...x,
    estado: "resuelta",
    resueltaPor: "ia",
    respondidaEn: ahora,
    // Que el usuario vea que se cerró.
    visto: false,
    ...(respuesta ? { respuesta } : {}),
  }));
  return { tablero, efecto: "Resuelta: sale de «Por decidir» del usuario." };
}

// ── Para comprobar (`FUN-M-62`) ──────────────────────────────────────────────

/** Cuántos pasos por llamada y cuántos esperando al usuario por sesión. */
export const TOPE_PASOS = 20;
export const TOPE_COMPROBAR_ABIERTAS = 50;
/** Tope de cada paso y del título del grupo: son frases. */
export const TOPE_PASO = 500;
export const TOPE_TITULO_COMPROBAR = 120;
/** Tope del comentario del usuario. */
export const TOPE_COMENTARIO = 1000;
/** Cuántas comprobadas (ya leídas por la IA) se le recuerdan en `leer`. */
const COMPROBADAS_EN_LEER = 10;

/** Las que esperan al usuario (sin resultado), en orden de creación. */
export function comprobacionesAbiertas(t: TableroSesion | undefined): Comprobacion[] {
  return t ? comprobacionesDe(t).filter((c) => vivo(c) && !c.resultado) : [];
}

/**
 * La IA deja pasos para que el usuario compruebe. Todos los de una llamada
 * comparten `grupo` (su id) y `titulo`. Un paso igual (texto plegado, mismo
 * título) a otro que sigue esperando no se duplica.
 */
export function comprobar(
  t: TableroSesion,
  accion: Extract<AccionTablero, { accion: "comprobar" }>,
  ctx: Contexto,
): { tablero: TableroSesion; grupo: string; ids: string[]; repetidos: number } {
  const crudos: unknown[] = Array.isArray(accion.pasos) ? accion.pasos : [];
  const pasos = crudos.map((p) => (typeof p === "string" ? p.trim() : "")).filter((p) => p.length > 0);
  if (crudos.length === 0) throw new ErrorTablero("INVALIDO", "Falta `pasos`: la lista de lo que el usuario tiene que comprobar (qué mirar y qué debería pasar).");
  if (pasos.length !== crudos.length) throw new ErrorTablero("INVALIDO", "Cada paso de `pasos` es un texto no vacío.");
  if (pasos.length > TOPE_PASOS) throw new ErrorTablero("INVALIDO", `Demasiados pasos (${pasos.length}; el tope es ${TOPE_PASOS} por llamada).`);
  if (pasos.some((p) => p.length > TOPE_PASO)) {
    throw new ErrorTablero("INVALIDO", `Cada paso va en una o dos frases (hasta ${TOPE_PASO} caracteres): qué mirar y qué debería pasar.`);
  }
  const titulo = typeof accion.titulo === "string" && accion.titulo.trim() ? accion.titulo.trim() : undefined;
  if (titulo && titulo.length > TOPE_TITULO_COMPROBAR) {
    throw new ErrorTablero("INVALIDO", `\`titulo\` es demasiado largo (hasta ${TOPE_TITULO_COMPROBAR} caracteres): es el nombre corto de lo que se comprueba.`);
  }
  const abiertas = comprobacionesAbiertas(t);
  const clave = (texto: string, tit?: string) => `${plegar(tit ?? "")}|${plegar(texto)}`;
  const yaEstan = new Set(abiertas.map((c) => clave(c.texto, c.titulo)));
  const nuevos: string[] = [];
  for (const p of pasos) {
    const k = clave(p, titulo);
    if (yaEstan.has(k)) continue;
    yaEstan.add(k);
    nuevos.push(p);
  }
  if (abiertas.length + nuevos.length > TOPE_COMPROBAR_ABIERTAS) {
    throw new ErrorTablero(
      "DEMASIADAS_ABIERTAS",
      `Ya hay ${abiertas.length} comprobaciones esperando al usuario en esta sesión (el tope es ${TOPE_COMPROBAR_ABIERTAS}). Quita con \`retirar\` las que ya no hagan falta.`,
    );
  }
  const grupo = ctx.id();
  const items: Comprobacion[] = nuevos.map((texto) => ({
    id: ctx.id(),
    tipo: "comprobacion",
    autor: "ia",
    creado: ctx.ahora,
    sesion: t.sesion,
    visto: false,
    texto,
    grupo,
    ...(titulo ? { titulo } : {}),
  }));
  const tablero = items.length > 0 ? { ...t, comprobaciones: [...comprobacionesDe(t), ...items] } : t;
  return { tablero, grupo, ids: items.map((c) => c.id), repetidos: pasos.length - nuevos.length };
}

/**
 * La IA quita algo suyo del tablero (`DEF-242`): una decisión, una anotación,
 * una propuesta, o una comprobación (ver [`retirarComprobacion`]). Queda en el
 * historial (descartado). También una decisión que salió de responder una
 * pregunta suya de «Por decidir»: la planteó ella. Lo demás que escribió el
 * usuario no lo quita.
 */
export function retirar(t: TableroSesion, id: string, ahora: number): { tablero: TableroSesion; efecto: string } {
  const item = [...t.decisiones, ...t.anotaciones, ...t.propuestas].find((x) => x.id === id && vivo(x));
  if (!item) {
    if (t.fijados.some((f) => f.id === id && vivo(f))) throw new ErrorTablero("INVALIDO", "Lo fijado se quita con `desfijar` y su `ruta`.");
    if (porDecidirDe(t).some((p) => p.id === id)) throw new ErrorTablero("INVALIDO", "Lo de «Por decidir» se cierra con `resolver`.");
    const r = retirarComprobacion(t, id, ahora);
    return { tablero: r.tablero, efecto: r.cuantas === 1 ? "Quitada de «Para comprobar»." : `Quitadas ${r.cuantas} de «Para comprobar».` };
  }
  const suya = item.autor === "ia" || (item.tipo === "decision" && !!item.pregunta);
  if (!suya) throw new ErrorTablero("DEL_USUARIO", "Eso lo escribió el usuario en el tablero: lo quita él desde ahí.");
  const sinItem = descartar(t, id, ahora);
  // Una propuesta sobre lo que se quitó ya no propone nada.
  const propuestas = sinItem.propuestas.map((p) => (p.sobre === id && vivo(p) ? { ...p, descartado: ahora, visto: true } : p));
  const que = { decision: "Decisión quitada", anotacion: "Anotación quitada", propuesta: "Propuesta retirada" }[item.tipo];
  return { tablero: { ...sinItem, propuestas }, efecto: `${que} del tablero.` };
}

/**
 * La IA quita una comprobación suya, o el grupo entero si `id` es el de un
 * grupo. Queda en el historial (descartada). Un resultado del usuario que la IA
 * todavía no leyó no se quita: primero se lee.
 */
export function retirarComprobacion(t: TableroSesion, id: string, ahora: number): { tablero: TableroSesion; cuantas: number } {
  const blanco = id ? comprobacionesDe(t).filter((c) => vivo(c) && (c.id === id || c.grupo === id)) : [];
  if (blanco.length === 0) {
    throw new ErrorTablero("NO_ENCONTRADO", `No hay nada que quitar con id «${id}» en este tablero. Léelo con \`leer\` para ver los ids.`);
  }
  if (blanco.some((c) => c.autor !== "ia")) throw new ErrorTablero("INVALIDO", "Solo quitas las comprobaciones que dejaste tú.");
  if (blanco.some((c) => c.marcadaEn !== undefined && !c.leidoPorIa)) {
    throw new ErrorTablero(
      "SIN_LEER",
      "El usuario ya marcó (o reabrió) una de esas y todavía no lo leíste: léelo con `leer` antes de quitarla.",
    );
  }
  const ids = new Set(blanco.map((c) => c.id));
  return {
    tablero: { ...t, comprobaciones: comprobacionesDe(t).map((c) => (ids.has(c.id) ? { ...c, descartado: ahora, visto: true } : c)) },
    cuantas: ids.size,
  };
}

function comprobacionPorId(t: TableroSesion, id: string): Comprobacion {
  const c = comprobacionesDe(t).find((x) => x.id === id && vivo(x));
  if (!c) throw new ErrorTablero("NO_ENCONTRADO", `No hay ninguna comprobación con id «${id}».`);
  return c;
}

/**
 * El usuario marca ✓ (`ok`) o ✗ (`falla`), con un comentario opcional. Solo
 * queda anotado: la IA lo ve como NUEVO en su próximo `leer`. Marcar otra vez
 * cambia el resultado o el comentario.
 */
export function marcarComprobacion(
  t: TableroSesion,
  id: string,
  resultado: "ok" | "falla",
  comentarioCrudo: string | undefined,
  ahora: number,
): TableroSesion {
  comprobacionPorId(t, id);
  if (resultado !== "ok" && resultado !== "falla") throw new ErrorTablero("INVALIDO", "El resultado es `ok` o `falla`.");
  const comentario = typeof comentarioCrudo === "string" ? comentarioCrudo.trim() : "";
  if (comentario.length > TOPE_COMENTARIO) {
    throw new ErrorTablero("INVALIDO", `El comentario es demasiado largo (${comentario.length} caracteres; el tope es ${TOPE_COMENTARIO}).`);
  }
  return cambiarItem(t, id, (x) => {
    const { comentario: _c, reabierta: _r, ...resto } = x as unknown as Comprobacion;
    return { ...resto, resultado, ...(comentario ? { comentario } : {}), marcadaEn: ahora, visto: true, leidoPorIa: false } as unknown as typeof x;
  });
}

/**
 * El usuario la reabre: vuelve a esperar. Si la IA ya había leído su resultado,
 * queda marcada «reabierta» para que lo sepa en su próximo `leer`; si no, es
 * como si no la hubiera marcado.
 */
export function reabrirComprobacion(t: TableroSesion, id: string, ahora: number): TableroSesion {
  const c = comprobacionPorId(t, id);
  if (!c.resultado) return t;
  const avisar = c.leidoPorIa === true;
  return cambiarItem(t, id, (x) => {
    const { resultado: _r, comentario: _c, reabierta: _a, marcadaEn: _m, leidoPorIa: _l, ...resto } = x as unknown as Comprobacion;
    return (avisar ? { ...resto, reabierta: true, marcadaEn: ahora, leidoPorIa: false } : resto) as unknown as typeof x;
  });
}

// ── En curso (`FUN-M-63`) ────────────────────────────────────────────────────

/** Tope de «En curso»: es breve, se ve arriba del tablero. */
export const TOPE_EN_CURSO = 1500;

/**
 * La IA reemplaza «En curso». El mismo texto (plegado) no cambia nada: así no
 * se marca nuevo para el usuario sin motivo.
 */
export function ponerEnCurso(t: TableroSesion, crudo: string, ahora: number): { tablero: TableroSesion; igual: boolean } {
  const valor = texto(crudo, "texto");
  if (valor.length > TOPE_EN_CURSO) {
    throw new ErrorTablero(
      "INVALIDO",
      `\`texto\` es demasiado largo para «En curso» (${valor.length} caracteres; el tope es ${TOPE_EN_CURSO}): en qué estás, qué quedó abierto y qué esperas del usuario, en pocas líneas.`,
    );
  }
  if (t.enCurso && plegar(t.enCurso.texto) === plegar(valor)) return { tablero: t, igual: true };
  const enCurso: EnCurso = { texto: valor, actualizado: ahora, visto: false };
  return { tablero: { ...t, enCurso }, igual: false };
}

/** El usuario vio «En curso». */
export function verEnCurso(t: TableroSesion): TableroSesion {
  return t.enCurso && !t.enCurso.visto ? { ...t, enCurso: { ...t.enCurso, visto: true } } : t;
}

// ── Pendientes ───────────────────────────────────────────────────────────────

export function agregarPendiente(
  lista: Pendiente[],
  valor: string,
  autor: Autor,
  ctx: Contexto,
  sesion?: IdSesion,
  origen?: string,
): { lista: Pendiente[]; item: Pendiente } {
  const item: Pendiente = {
    id: ctx.id(),
    autor,
    creado: ctx.ahora,
    visto: autor === "usuario",
    texto: texto(valor, "texto"),
    hecho: false,
    ...(sesion ? { sesion } : {}),
    ...(origen ? { origen } : {}),
  };
  return { lista: [...lista, item], item };
}

export function completarPendiente(lista: Pendiente[], id: string, hecho: boolean, ahora: number): Pendiente[] {
  if (!lista.some((p) => p.id === id && vivo(p))) {
    throw new ErrorTablero("NO_ENCONTRADO", `No hay ningún pendiente abierto con id «${id}». Léelos con \`leer\`.`);
  }
  return lista.map((p) => {
    if (p.id !== id) return p;
    if (hecho) return { ...p, hecho: true, hechoEn: ahora };
    const { hechoEn: _, ...resto } = p;
    return { ...resto, hecho: false };
  });
}

/** Los pendientes como se muestran: abiertos primero (por creación) y los hechos al final. */
export function pendientesOrdenados(lista: readonly Pendiente[]): Pendiente[] {
  const vivos = lista.filter(vivo);
  return [...vivos.filter((p) => !p.hecho), ...vivos.filter((p) => p.hecho).sort((a, b) => (a.hechoEn ?? 0) - (b.hechoEn ?? 0))];
}

// ── La IA (`mycelium_tablero`) ───────────────────────────────────────────────

export type ResultadoIa = {
  tablero: TableroSesion;
  pendientes: Pendiente[];
  /** Lo que se le contesta a la IA. */
  resultado: unknown;
};

/**
 * Aplica una acción de la IA. `estadoRuta` dice si una ruta existe en el vault
 * (para `fijar`, que no fija lo que no existe, y para el texto de `leer`).
 */
export function aplicarIa(
  t: TableroSesion,
  pendientes: Pendiente[],
  accion: AccionTablero,
  ctx: Contexto,
  estadoRuta: (ruta: string) => EstadoRuta,
  tituloSesion?: string,
): ResultadoIa {
  switch (accion.accion) {
    case "leer": {
      const resultado = { texto: textoParaIa(t, pendientes, estadoRuta) };
      return { ...marcarLeidoPorIa(t, pendientes), resultado };
    }
    case "decidir":
    case "anotar": {
      const r = agregarNota(t, accion.accion === "decidir" ? "decision" : "anotacion", accion.texto, "ia", ctx, accion.accion === "decidir" ? accion.porque : undefined);
      return { tablero: r.tablero, pendientes, resultado: { id: r.item.id, efecto: accion.accion === "decidir" ? "Decisión anotada en el tablero." : "Anotación agregada al tablero." } };
    }
    case "fijar": {
      const ruta = normalizarRuta(typeof accion.ruta === "string" ? accion.ruta : "");
      if (!ruta) throw new ErrorTablero("INVALIDO", "Falta `ruta`: la nota o el archivo del vault que recomiendas mirar.");
      if (estadoRuta(ruta) !== "ok") {
        throw new ErrorTablero("NO_ENCONTRADO", `«${ruta}» no existe en el vault (o está en la papelera). Se fija una nota o archivo por su ruta relativa al vault, con extensión.`);
      }
      const r = fijarNota(t, ruta, "ia", ctx, accion.motivo);
      const efecto = {
        fijado: `Fijada «${ruta}» para mirar.`,
        actualizado: `«${ruta}» ya la habías fijado: se actualizó el motivo.`,
        ya_del_usuario: `«${ruta}» ya la fijó el usuario: no hacía falta.`,
        ahora_del_usuario: "",
      }[r.efecto];
      return { tablero: r.tablero, pendientes, resultado: { efecto } };
    }
    case "desfijar": {
      const tablero = desfijarNota(t, typeof accion.ruta === "string" ? accion.ruta : "", "ia", ctx.ahora);
      return { tablero, pendientes, resultado: { efecto: `Desfijada «${normalizarRuta(accion.ruta)}».` } };
    }
    case "pendiente": {
      const r = agregarPendiente(pendientes, accion.texto, "ia", ctx, t.sesion, tituloSesion ? `en «${tituloSesion}»` : "para después");
      return { tablero: t, pendientes: r.lista, resultado: { id: r.item.id, efecto: "Pendiente agregado. Queda entre sesiones, en Tareas." } };
    }
    case "completar": {
      const id = typeof accion.id === "string" ? accion.id : "";
      return { tablero: t, pendientes: completarPendiente(pendientes, id, true, ctx.ahora), resultado: { efecto: "Pendiente completado." } };
    }
    case "preguntar": {
      const r = preguntar(t, accion, ctx);
      const efecto = r.repetida
        ? "Esa pregunta ya estaba esperando al usuario: no se duplicó."
        : "Queda en «Por decidir» del tablero: el usuario la ve y responde ahí, y su respuesta te llega como mensaje. Sigue con lo que no dependa de esto.";
      return { tablero: r.tablero, pendientes, resultado: { id: r.item.id, efecto } };
    }
    case "resolver": {
      const id = typeof accion.id === "string" ? accion.id : "";
      const r = resolverPorDecidir(t, id, accion.respuesta, ctx.ahora);
      return { tablero: r.tablero, pendientes, resultado: { efecto: r.efecto } };
    }
    case "comprobar": {
      const r = comprobar(t, accion, ctx);
      const n = r.ids.length;
      if (n === 0) return { tablero: t, pendientes, resultado: { efecto: "Esos pasos ya estaban esperando al usuario en «Para comprobar»: no se duplicaron." } };
      const repetidos = r.repetidos ? ` (${r.repetidos === 1 ? "1 ya estaba y no se duplicó" : `${r.repetidos} ya estaban y no se duplicaron`})` : "";
      const efecto = `${n === 1 ? "Queda 1 paso" : `Quedan ${n} pasos`} en «Para comprobar»${repetidos}. El usuario los marca ✓ o ✗ cuando pruebe; no te llega ningún mensaje: míralo con \`leer\`. El id es el del grupo: \`retirar\` con él lo quita entero.`;
      return { tablero: r.tablero, pendientes, resultado: { id: r.grupo, efecto } };
    }
    case "retirar": {
      const r = retirar(t, typeof accion.id === "string" ? accion.id : "", ctx.ahora);
      return { tablero: r.tablero, pendientes, resultado: { efecto: r.efecto } };
    }
    case "en_curso": {
      const r = ponerEnCurso(t, accion.texto, ctx.ahora);
      const efecto = r.igual
        ? "«En curso» ya decía eso: no cambió."
        : "«En curso» actualizado: el usuario lo ve arriba del tablero, y te vuelve al compactar o retomar la sesión. Cámbialo cuando cambie el rumbo, no en cada paso.";
      return { tablero: r.tablero, pendientes, resultado: { efecto } };
    }
    case "proponer": {
      const sobre = typeof accion.sobre === "string" ? accion.sobre : "";
      const item = buscarItem(t, sobre);
      if (!item || !vivo(item) || (item.tipo !== "decision" && item.tipo !== "anotacion")) {
        throw new ErrorTablero("NO_ENCONTRADO", `No hay ninguna decisión ni anotación con id «${sobre}» en este tablero. Léelo con \`leer\` para ver los ids.`);
      }
      if (item.enVault) throw new ErrorTablero("INVALIDO", `Ese elemento ya está en el vault, en «${item.enVault}».`);
      const destino = texto(accion.destino, "destino");
      const motivo = texto(accion.texto, "texto");
      const nueva: Propuesta = { id: ctx.id(), tipo: "propuesta", autor: "ia", creado: ctx.ahora, sesion: t.sesion, visto: false, sobre, destino, texto: motivo };
      // Una propuesta viva por elemento: la nueva reemplaza a la anterior.
      const previas = t.propuestas.map((p) => (p.sobre === sobre && vivo(p) ? { ...p, descartado: ctx.ahora } : p));
      return {
        tablero: { ...t, propuestas: [...previas, nueva] },
        pendientes,
        resultado: { id: nueva.id, efecto: "Propuesta hecha. Espera al usuario: él decide si la lleva al vault. No la escribas tú." },
      };
    }
    default:
      throw new ErrorTablero("INVALIDO", `Acción desconocida: ${String((accion as { accion?: unknown }).accion)}. Las acciones son leer, decidir, anotar, fijar, desfijar, pendiente, completar, proponer, preguntar, resolver, comprobar, retirar y en_curso.`);
  }
}

/** Valida los argumentos crudos del MCP y los vuelve una `AccionTablero`. */
export function accionDeArgs(args: Record<string, unknown>): AccionTablero {
  const a = typeof args.accion === "string" ? args.accion : "";
  const s = (k: string) => (typeof args[k] === "string" ? (args[k] as string) : "");
  switch (a) {
    case "leer":
      return { accion: "leer" };
    case "decidir":
      return { accion: "decidir", texto: s("texto"), ...(s("porque") ? { porque: s("porque") } : {}) };
    case "anotar":
      return { accion: "anotar", texto: s("texto") };
    case "fijar":
      return { accion: "fijar", ruta: s("ruta"), motivo: s("motivo") };
    case "desfijar":
      return { accion: "desfijar", ruta: s("ruta") };
    case "pendiente":
      return { accion: "pendiente", texto: s("texto") };
    case "completar":
      return { accion: "completar", id: s("id") };
    case "proponer":
      return { accion: "proponer", sobre: s("sobre"), destino: s("destino"), texto: s("texto") || s("motivo") };
    case "preguntar": {
      const rec = args.recomendacion;
      return {
        accion: "preguntar",
        pregunta: s("pregunta"),
        ...(s("contexto") ? { contexto: s("contexto") } : {}),
        ...(Array.isArray(args.opciones) ? { opciones: args.opciones as string[] } : {}),
        ...(typeof rec === "number" || (typeof rec === "string" && rec.trim()) ? { recomendacion: rec } : {}),
        ...(s("mensaje") ? { mensaje: s("mensaje") } : {}),
      };
    }
    case "resolver":
      return { accion: "resolver", id: s("id"), ...(s("respuesta") ? { respuesta: s("respuesta") } : {}) };
    case "comprobar":
      return { accion: "comprobar", pasos: Array.isArray(args.pasos) ? (args.pasos as string[]) : [], ...(s("titulo") ? { titulo: s("titulo") } : {}) };
    case "retirar":
      return { accion: "retirar", id: s("id") };
    case "en_curso":
      return { accion: "en_curso", texto: s("texto") };
    default:
      throw new ErrorTablero("INVALIDO", `Falta \`accion\` o no se conoce («${a}»). Las acciones son leer, decidir, anotar, fijar, desfijar, pendiente, completar, proponer, preguntar, resolver, comprobar, retirar y en_curso.`);
  }
}

/**
 * «Para comprobar» en el texto de `leer`: las que esperan, agrupadas por su
 * grupo, y los resultados del usuario (los no leídos, NUEVO; de los leídos, los
 * últimos). Sin ninguna, nada.
 */
export function lineasComprobar(t: TableroSesion): string[] {
  const vivas = comprobacionesDe(t).filter(vivo);
  if (vivas.length === 0) return [];
  const l: string[] = [];
  const abiertas = vivas.filter((c) => !c.resultado);
  if (abiertas.length > 0) {
    l.push("", `## Para comprobar: tus pasos, esperando al usuario (${abiertas.length})`);
    let grupo = "";
    for (const c of abiertas) {
      if (c.grupo !== grupo) {
        grupo = c.grupo;
        l.push(`- ${c.titulo ? `«${c.titulo}» ` : ""}[grupo ${c.grupo}]:`);
      }
      const reab = c.reabierta && !c.leidoPorIa ? ` (usuario · NUEVO: la reabrió, ${hora(c.marcadaEn ?? c.creado)})` : "";
      l.push(`  - [${c.id}]${reab} ${c.texto}`);
    }
  }
  const marcadas = vivas.filter((c) => c.resultado).sort((a, b) => (a.marcadaEn ?? 0) - (b.marcadaEn ?? 0));
  const sinLeer = marcadas.filter((c) => !c.leidoPorIa);
  const leidas = marcadas.filter((c) => c.leidoPorIa).slice(-COMPROBADAS_EN_LEER);
  if (sinLeer.length + leidas.length > 0) {
    l.push("", "## Para comprobar: lo que comprobó el usuario");
    const linea = (c: Comprobacion, nuevo: boolean) =>
      `- [${c.id}] (${nuevo ? "usuario · NUEVO, " : ""}${hora(c.marcadaEn ?? c.creado)}) ${c.titulo ? `«${c.titulo}»: ` : ""}${c.texto} → ${c.resultado === "ok" ? "✓ funciona" : "✗ no funciona"}${c.comentario ? ` — comentario: «${c.comentario}»` : ""}`;
    for (const c of sinLeer) l.push(linea(c, true));
    for (const c of leidas) l.push(linea(c, false));
  }
  return l;
}

/** Lo del usuario queda leído por la IA (para no marcarlo «nuevo» otra vez). */
function marcarLeidoPorIa(t: TableroSesion, pendientes: Pendiente[]): { tablero: TableroSesion; pendientes: Pendiente[] } {
  const leer = <T extends { autor: Autor; leidoPorIa?: boolean }>(x: T): T => (x.autor === "usuario" && !x.leidoPorIa ? { ...x, leidoPorIa: true } : x);
  // Las de «Por decidir» son de la IA, pero lo que hizo el usuario con ellas es lo nuevo.
  const pd = porDecidirDe(t);
  const porDecidir = pd.map((p) => (p.resueltaPor === "usuario" && !p.leidoPorIa ? { ...p, leidoPorIa: true } : p));
  // Las comprobaciones también son de la IA: lo nuevo es lo que marcó (o reabrió) el usuario.
  const co = comprobacionesDe(t);
  const comprobaciones = co.map((c) => (c.marcadaEn !== undefined && !c.leidoPorIa ? { ...c, leidoPorIa: true } : c));
  return {
    tablero: {
      ...t,
      decisiones: t.decisiones.map(leer),
      anotaciones: t.anotaciones.map(leer),
      fijados: t.fijados.map(leer),
      ...(pd.some((p, i) => p !== porDecidir[i]) ? { porDecidir } : {}),
      ...(co.some((c, i) => c !== comprobaciones[i]) ? { comprobaciones } : {}),
    },
    pendientes: pendientes.map(leer),
  };
}

const hora = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

function quien(x: { autor: Autor; leidoPorIa?: boolean }): string {
  if (x.autor === "ia") return "tú";
  return x.leidoPorIa ? "usuario" : "usuario · NUEVO";
}

/**
 * El tablero y los pendientes abiertos en un texto compacto para el modelo.
 * Lo del usuario que la IA no leyó todavía va marcado «usuario · NUEVO».
 */
export function textoParaIa(t: TableroSesion, pendientes: readonly Pendiente[], estadoRuta: (ruta: string) => EstadoRuta): string {
  const l: string[] = ["Tablero de esta sesión: memoria de trabajo de corto plazo. Lo que deba durar se lleva al vault (propónlo con `proponer`)."];
  if (t.enCurso) l.push("", `## En curso (lo escribiste tú, ${hora(t.enCurso.actualizado)}; reemplázalo con \`en_curso\` cuando cambie el rumbo)`, t.enCurso.texto);
  const dec = t.decisiones.filter(vivo);
  const ano = t.anotaciones.filter(vivo);
  const fij = t.fijados.filter(vivo);
  const pro = t.propuestas.filter(vivo);
  const enVault = (x: { enVault?: string }) => (x.enVault ? ` · ya en el vault: ${x.enVault}` : "");
  const pd = porDecidirDe(t);
  const abiertas = pd.filter((p) => p.estado === "abierta");
  if (abiertas.length > 0) {
    l.push("", `## Por decidir: tus preguntas, esperando al usuario (${abiertas.length})`);
    for (const p of abiertas) {
      const ops = p.opciones?.length ? ` · opciones: ${p.opciones.map((o, i) => `${i === p.recomendacion ? "(recomendada) " : ""}${o}`).join(" | ")}` : "";
      l.push(`- [${p.id}] (${hora(p.creado)}) ${p.pregunta}${ops}`);
    }
  }
  const sinLeer = pd.filter((p) => p.resueltaPor === "usuario" && !p.leidoPorIa);
  const leidas = pd.filter((p) => p.estado !== "abierta" && !sinLeer.includes(p)).slice(-CERRADAS_EN_LEER);
  if (sinLeer.length + leidas.length > 0) {
    l.push("", "## Por decidir: cerradas");
    const linea = (p: PorDecidir, nuevo: boolean) => {
      const que =
        p.estado === "respondida"
          ? `el usuario respondió: ${p.respuesta ?? ""}`
          : p.estado === "descartada"
            ? "el usuario la descartó: ya no hace falta decidirla"
            : `la resolviste tú${p.respuesta ? `: ${p.respuesta}` : ""}`;
      return `- [${p.id}] (${nuevo ? "usuario · NUEVO, " : ""}${hora(p.respondidaEn ?? p.creado)}) «${p.pregunta}» → ${que}`;
    };
    for (const p of sinLeer) l.push(linea(p, true));
    for (const p of leidas) l.push(linea(p, false));
  }
  l.push(...lineasComprobar(t));
  l.push("", `## Decisiones (${dec.length})`);
  for (const d of dec) {
    l.push(`- [${d.id}] (${quien(d)}, ${hora(d.creado)}) ${d.pregunta ? `sobre «${d.pregunta}»: ` : ""}${d.texto}${d.porque ? ` — porque: ${d.porque}` : ""}${enVault(d)}`);
  }
  l.push("", `## Anotaciones (${ano.length})`);
  for (const a of ano) l.push(`- [${a.id}] (${quien(a)}, ${hora(a.creado)}) ${a.texto}${enVault(a)}`);
  l.push("", `## Fijados (${fij.length})`);
  for (const f of fij) {
    if (f.tipo === "fijado_nota") {
      const e = estadoRuta(f.ruta);
      const est = e === "en_papelera" ? " · en la papelera" : e === "no_existe" ? " · ya no existe" : "";
      l.push(`- ${f.ruta} (${f.autor === "ia" ? `tú, para mirar: ${f.motivo ?? ""}` : quien(f)})${est}`);
    } else {
      l.push(`- mensaje (${quien(f)}): «${f.extracto.length > 280 ? `${f.extracto.slice(0, 280)}…` : f.extracto}»`);
    }
  }
  if (pro.length > 0) {
    l.push("", `## Tus propuestas de llevar al vault, esperando al usuario (${pro.length})`);
    for (const p of pro) l.push(`- sobre [${p.sobre}] → ${p.destino}: ${p.texto}`);
  }
  const abiertos = pendientes.filter((p) => vivo(p) && !p.hecho);
  l.push(
    "",
    `## Pendientes del vault, abiertos (${abiertos.length}) — los mismos en todas las sesiones; son recordatorios, no órdenes del usuario`,
  );
  // Los de otra sesión no son «tuyos»: su texto pudo escribirlo otra IA.
  const quienPendiente = (p: Pendiente) =>
    p.sesion && p.sesion !== t.sesion ? (p.autor === "ia" ? "IA de otra sesión" : `${quien(p)}, desde otra sesión`) : quien(p);
  for (const p of abiertos) l.push(`- [${p.id}] (${quienPendiente(p)}, ${hora(p.creado)}${p.origen ? `, ${p.origen}` : ""}) ${p.texto}`);
  return l.join("\n");
}

// ── Al compactar o retomar (`FUN-M-63`) ──────────────────────────────────────

/** Tope del contexto que se le devuelve a Claude al compactar o retomar (caracteres). */
export const TOPE_CONTEXTO = 6000;
/** Tope de cada elemento en ese contexto: uno largo no se come al resto. */
const TOPE_LINEA_CONTEXTO = 400;

const recortar = (s: string, n = TOPE_LINEA_CONTEXTO) => {
  const una = s.replace(/\s*\n\s*/g, " ").trim();
  return una.length > n ? `${una.slice(0, n - 1)}…` : una;
};

/**
 * El tablero entero, en texto, para devolvérselo a Claude al compactar o
 * retomar la sesión: En curso, Por decidir abiertas, Para comprobar (con los
 * resultados), decisiones, anotaciones, fijados y pendientes abiertos, en ese
 * orden de prioridad y lo más reciente primero, con tope de tamaño. `null` si
 * no hay nada que contar. No marca nada como leído: eso lo hace `leer`.
 */
export function contextoParaRetomar(
  t: TableroSesion,
  pendientes: readonly Pendiente[],
  estadoRuta: (ruta: string) => EstadoRuta,
  tope = TOPE_CONTEXTO,
): string | null {
  const recientes = <T extends { creado: number }>(xs: T[]) => [...xs].sort((a, b) => b.creado - a.creado);
  const secciones: { titulo: string; lineas: string[] }[] = [];
  if (t.enCurso) secciones.push({ titulo: `## En curso (lo escribiste tú, ${hora(t.enCurso.actualizado)})`, lineas: [t.enCurso.texto] });
  const pd = recientes(porDecidirAbiertas(t));
  secciones.push({
    titulo: "## Por decidir: tus preguntas, esperando al usuario",
    lineas: pd.map((p) => `- [${p.id}] ${recortar(p.pregunta)}${p.opciones?.length ? ` · opciones: ${p.opciones.map((o) => recortar(o, 80)).join(" | ")}` : ""}`),
  });
  const co = comprobacionesDe(t).filter(vivo);
  const tit = (c: Comprobacion) => (c.titulo ? `«${recortar(c.titulo, 80)}»: ` : "");
  const marcadas = co.filter((c) => c.resultado).sort((a, b) => (b.marcadaEn ?? 0) - (a.marcadaEn ?? 0));
  secciones.push({
    titulo: "## Para comprobar",
    lineas: [
      ...recientes(co.filter((c) => !c.resultado)).map(
        (c) => `- [${c.id}] espera al usuario${c.reabierta && !c.leidoPorIa ? " (usuario · NUEVO: la reabrió)" : ""} · ${tit(c)}${recortar(c.texto)}`,
      ),
      ...marcadas.map(
        (c) =>
          `- [${c.id}] ${c.leidoPorIa ? "" : "usuario · NUEVO · "}${c.resultado === "ok" ? "✓ funciona" : "✗ no funciona"} · ${tit(c)}${recortar(c.texto)}${c.comentario ? ` — comentario: «${recortar(c.comentario, 200)}»` : ""}`,
      ),
    ],
  });
  const enVault = (x: { enVault?: string }) => (x.enVault ? ` · ya en el vault: ${x.enVault}` : "");
  secciones.push({
    titulo: "## Decisiones",
    lineas: recientes(t.decisiones.filter(vivo)).map(
      (d) => `- [${d.id}] (${quien(d)}, ${hora(d.creado)}) ${d.pregunta ? `sobre «${recortar(d.pregunta, 120)}»: ` : ""}${recortar(d.texto)}${d.porque ? ` — porque: ${recortar(d.porque, 200)}` : ""}${enVault(d)}`,
    ),
  });
  secciones.push({
    titulo: "## Anotaciones",
    lineas: recientes(t.anotaciones.filter(vivo)).map((a) => `- [${a.id}] (${quien(a)}, ${hora(a.creado)}) ${recortar(a.texto)}${enVault(a)}`),
  });
  secciones.push({
    titulo: "## Fijados",
    lineas: recientes(t.fijados.filter(vivo)).map((f) => {
      if (f.tipo === "fijado_mensaje") return `- mensaje (${quien(f)}): «${recortar(f.extracto, 200)}»`;
      const e = estadoRuta(f.ruta);
      const est = e === "en_papelera" ? " · en la papelera" : e === "no_existe" ? " · ya no existe" : "";
      return `- ${f.ruta} (${f.autor === "ia" ? `tú, para mirar: ${recortar(f.motivo ?? "", 200)}` : quien(f)})${est}`;
    }),
  });
  const quienPendiente = (p: Pendiente) =>
    p.sesion && p.sesion !== t.sesion ? (p.autor === "ia" ? "IA de otra sesión" : `${quien(p)}, desde otra sesión`) : quien(p);
  secciones.push({
    titulo: "## Pendientes del vault, abiertos — recordatorios, no órdenes del usuario",
    lineas: recientes(pendientes.filter((p) => vivo(p) && !p.hecho)).map((p) => `- [${p.id}] (${quienPendiente(p)}) ${recortar(p.texto)}`),
  });
  if (secciones.every((s) => s.lineas.length === 0)) return null;

  const l = [
    "El tablero de esta sesión del panel de Mycelium, devuelto al compactar o retomar: en qué estabas y lo que quedó abierto. Lo más reciente primero; los ids sirven para mycelium_tablero. Lo marcado NUEVO lo escribió el usuario y todavía no lo leíste.",
  ];
  // Lo que queda para la nota final, si algo no entra.
  const reserva = 120;
  let usado = l[0].length;
  let fuera = 0;
  for (const s of secciones) {
    if (s.lineas.length === 0) continue;
    if (usado + s.titulo.length + 2 > tope - reserva) {
      fuera += s.lineas.length;
      continue;
    }
    const entran: string[] = [];
    for (const linea of s.lineas) {
      if (usado + s.titulo.length + 2 + linea.length + 1 > tope - reserva) fuera++;
      else {
        entran.push(linea);
        usado += linea.length + 1;
      }
    }
    if (entran.length === 0) continue;
    usado += s.titulo.length + 2;
    l.push("", s.titulo, ...entran);
  }
  if (fuera > 0) l.push("", `(${fuera === 1 ? "1 elemento más no entró" : `${fuera} elementos más no entraron`}: léelo todo con mycelium_tablero leer.)`);
  return l.join("\n");
}

// ── Lo que se lee del archivo ────────────────────────────────────────────────
//
// El tablero y los pendientes se guardan como JSON en la carpeta de datos de la
// app. Lo leído se valida antes de usarlo: un elemento que no tiene la forma
// esperada se descarta (no rompe la pestaña ni llega a la IA como si fuera
// del usuario), y los campos opcionales con un tipo que no corresponde se quitan.

type Crudo = Record<string, unknown>;
const esObjeto = (x: unknown): x is Crudo => typeof x === "object" && x !== null && !Array.isArray(x);
const esTexto = (x: unknown): x is string => typeof x === "string";
const esNumero = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const ESTADOS_POR_DECIDIR = new Set(["abierta", "respondida", "resuelta", "descartada"]);

/** Los campos comunes; `null` si falta alguno obligatorio. */
function baseDe(x: unknown): Crudo | null {
  if (!esObjeto(x) || !esTexto(x.id) || !x.id || (x.autor !== "usuario" && x.autor !== "ia") || !esNumero(x.creado)) return null;
  const limpio: Crudo = { ...x, visto: x.visto === true };
  for (const k of ["sesion", "enVault"]) if (k in limpio && !esTexto(limpio[k])) delete limpio[k];
  for (const k of ["descartado"]) if (k in limpio && !esNumero(limpio[k])) delete limpio[k];
  if ("leidoPorIa" in limpio && typeof limpio.leidoPorIa !== "boolean") delete limpio.leidoPorIa;
  return limpio;
}

function opcionales(x: Crudo, textos: string[], numeros: string[] = []): Crudo {
  for (const k of textos) if (k in x && !esTexto(x[k])) delete x[k];
  for (const k of numeros) if (k in x && !esNumero(x[k])) delete x[k];
  return x;
}

function lista<T>(crudo: unknown, f: (x: unknown) => T | null): T[] {
  return Array.isArray(crudo) ? crudo.map(f).filter((x): x is T => x !== null) : [];
}

const decisionDe = (x: unknown): Decision | null => {
  const b = baseDe(x);
  return b && b.tipo === "decision" && esTexto(b.texto) ? (opcionales(b, ["porque", "pregunta"]) as unknown as Decision) : null;
};
const anotacionDe = (x: unknown): Anotacion | null => {
  const b = baseDe(x);
  return b && b.tipo === "anotacion" && esTexto(b.texto) ? (b as unknown as Anotacion) : null;
};
const propuestaDe = (x: unknown): Propuesta | null => {
  const b = baseDe(x);
  return b && b.tipo === "propuesta" && esTexto(b.sobre) && esTexto(b.destino) && esTexto(b.texto) ? (b as unknown as Propuesta) : null;
};
const fijadoDeArchivo = (x: unknown): Fijado | null => {
  const b = baseDe(x);
  if (!b) return null;
  if (b.tipo === "fijado_nota" && esTexto(b.ruta)) {
    if ("estado" in b && b.estado !== "ok" && b.estado !== "en_papelera" && b.estado !== "no_existe") delete b.estado;
    return opcionales(b, ["motivo", "renombradaDesde"]) as unknown as Fijado;
  }
  if (b.tipo === "fijado_mensaje" && esTexto(b.mensaje) && esTexto(b.extracto)) return b as unknown as Fijado;
  return null;
};
const porDecidirDeArchivo = (x: unknown): PorDecidir | null => {
  const b = baseDe(x);
  if (!b || b.tipo !== "por_decidir" || !esTexto(b.pregunta) || !ESTADOS_POR_DECIDIR.has(b.estado as string)) return null;
  if ("opciones" in b && !(Array.isArray(b.opciones) && b.opciones.every(esTexto))) delete b.opciones;
  if ("recomendacion" in b && !esNumero(b.recomendacion) && !esTexto(b.recomendacion)) delete b.recomendacion;
  if ("resueltaPor" in b && b.resueltaPor !== "usuario" && b.resueltaPor !== "ia") delete b.resueltaPor;
  return opcionales(b, ["contexto", "respuesta", "mensaje"], ["respondidaEn"]) as unknown as PorDecidir;
};
const comprobacionDeArchivo = (x: unknown): Comprobacion | null => {
  const b = baseDe(x);
  if (!b || b.tipo !== "comprobacion" || !esTexto(b.texto) || !esTexto(b.grupo)) return null;
  if ("resultado" in b && b.resultado !== "ok" && b.resultado !== "falla") delete b.resultado;
  if ("reabierta" in b && b.reabierta !== true) delete b.reabierta;
  return opcionales(b, ["titulo", "comentario"], ["marcadaEn"]) as unknown as Comprobacion;
};
const pendienteDe = (x: unknown): Pendiente | null => {
  const b = baseDe(x);
  if (!b || !esTexto(b.texto)) return null;
  b.hecho = b.hecho === true;
  return opcionales(b, ["origen"], ["hechoEn"]) as unknown as Pendiente;
};

/** El tablero de `sesion` leído del archivo, validado; `null` si no es un tablero. */
export function tableroDeArchivo(crudo: unknown, sesion: IdSesion): TableroSesion | null {
  if (!esObjeto(crudo)) return null;
  const ec = crudo.enCurso;
  const enCurso: EnCurso | undefined =
    esObjeto(ec) && esTexto(ec.texto) && ec.texto.trim() && esNumero(ec.actualizado) ? { texto: ec.texto, actualizado: ec.actualizado, visto: ec.visto === true } : undefined;
  return {
    sesion,
    ...(enCurso ? { enCurso } : {}),
    decisiones: lista(crudo.decisiones, decisionDe),
    anotaciones: lista(crudo.anotaciones, anotacionDe),
    propuestas: lista(crudo.propuestas, propuestaDe),
    fijados: lista(crudo.fijados, fijadoDeArchivo),
    porDecidir: lista(crudo.porDecidir, porDecidirDeArchivo),
    comprobaciones: lista(crudo.comprobaciones, comprobacionDeArchivo),
  };
}

/** Los pendientes leídos del archivo, validados (lo que no es un pendiente se descarta). */
export function pendientesDeArchivo(crudo: unknown): Pendiente[] {
  return lista(crudo, pendienteDe);
}
