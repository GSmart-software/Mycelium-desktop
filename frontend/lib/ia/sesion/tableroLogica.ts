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
 */
import type { IdSesion } from "./protocolo";
import type { AccionTablero, Anotacion, Autor, Decision, Fijado, Pendiente, Propuesta, TableroSesion } from "./tablero";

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
  return { sesion, decisiones: [], anotaciones: [], propuestas: [], fijados: [] };
}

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

/** Busca un elemento por id en cualquier sección. */
export function buscarItem(t: TableroSesion, id: string): Decision | Anotacion | Propuesta | Fijado | undefined {
  return [...t.decisiones, ...t.anotaciones, ...t.propuestas, ...t.fijados].find((x) => x.id === id);
}

/** Aplica `f` al elemento `id` en la sección que lo tenga. */
export function cambiarItem(t: TableroSesion, id: string, f: <T extends Decision | Anotacion | Propuesta | Fijado>(x: T) => T): TableroSesion {
  const en = <T extends { id: string }>(lista: T[]) => (lista.some((x) => x.id === id) ? lista.map((x) => (x.id === id ? (f(x as never) as T) : x)) : lista);
  return {
    ...t,
    decisiones: en(t.decisiones),
    anotaciones: en(t.anotaciones),
    propuestas: en(t.propuestas),
    fijados: en(t.fijados),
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
      throw new ErrorTablero("INVALIDO", `Acción desconocida: ${String((accion as { accion?: unknown }).accion)}. Las acciones son leer, decidir, anotar, fijar, desfijar, pendiente, completar y proponer.`);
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
    default:
      throw new ErrorTablero("INVALIDO", `Falta \`accion\` o no se conoce («${a}»). Las acciones son leer, decidir, anotar, fijar, desfijar, pendiente, completar y proponer.`);
  }
}

/** Lo del usuario queda leído por la IA (para no marcarlo «nuevo» otra vez). */
function marcarLeidoPorIa(t: TableroSesion, pendientes: Pendiente[]): { tablero: TableroSesion; pendientes: Pendiente[] } {
  const leer = <T extends { autor: Autor; leidoPorIa?: boolean }>(x: T): T => (x.autor === "usuario" && !x.leidoPorIa ? { ...x, leidoPorIa: true } : x);
  return {
    tablero: { ...t, decisiones: t.decisiones.map(leer), anotaciones: t.anotaciones.map(leer), fijados: t.fijados.map(leer) },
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
  const dec = t.decisiones.filter(vivo);
  const ano = t.anotaciones.filter(vivo);
  const fij = t.fijados.filter(vivo);
  const pro = t.propuestas.filter(vivo);
  const enVault = (x: { enVault?: string }) => (x.enVault ? ` · ya en el vault: ${x.enVault}` : "");
  l.push("", `## Decisiones (${dec.length})`);
  for (const d of dec) l.push(`- [${d.id}] (${quien(d)}, ${hora(d.creado)}) ${d.texto}${d.porque ? ` — porque: ${d.porque}` : ""}${enVault(d)}`);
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
  l.push("", `## Pendientes del vault, abiertos (${abiertos.length}) — los mismos en todas las sesiones`);
  for (const p of abiertos) l.push(`- [${p.id}] (${quien(p)}, ${hora(p.creado)}${p.origen ? `, ${p.origen}` : ""}) ${p.texto}`);
  return l.join("\n");
}
