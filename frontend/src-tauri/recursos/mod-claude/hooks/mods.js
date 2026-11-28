/**
 * La interfaz de los otros mods, para el panel de Mycelium (`FUN-XL-06`, spec
 * § 10.1; capacidad `mods`, evento `ui_mod`).
 *
 * El adaptador oye lo que dibujan los demás mods del servicio con `ui.render`
 * —la franja entera en `AbovePromptList` y los paneles con `{ component: "Pane",
 * plugin: "*" }`— y lo devuelve intacto: la terminal oculta se dibuja igual.
 * Este módulo decide **qué** se manda y **cuándo**:
 *
 * - **Nada sin suscripción.** La pestaña pide `mods_suscribir { activo }`
 *   mientras la franja o la vista «Mods» están a la vista. Sin ella, cada hook
 *   solo guarda la referencia del último dibujo (sin serializar nada).
 * - **Juntado**: como mucho un envío por segundo (`JUNTAR_MS`). Los relojes de
 *   los mods vuelven a dibujar cada pocos segundos; sin juntar eran 150–220
 *   KB por minuto (prueba del 2026-11-28).
 * - **Solo lo que cambió**, por fila de la franja y por panel. El `handle` de un
 *   botón cambia en cada dibujo y a Mycelium no le sirve: se reemplaza por el
 *   mod dueño antes de comparar. Al suscribirse se olvida lo enviado y sale todo.
 * - **Qué panel está a la vista**: la terminal dibuja uno solo a la vez (los
 *   demás son pestañas detrás), así que el último que se dibujó es el que está a
 *   la vista. Uno que se cierra (`ui.close`) sale con `cerrado`.
 * - **Con qué comando se abrió** un panel: el último `command.run` de ese mod
 *   antes de su primer dibujo, para que la pestaña lo vuelva a abrir.
 *
 * - **Pulsar un botón** de otro mod (`mods_pulsar`, capacidad `mods_pulsar`):
 *   ver «Pulsar los botones de otros mods», abajo.
 */

/** Lo mínimo entre dos envíos. */
const JUNTAR_MS = 1000;
/** Cuánto antes del primer dibujo de un panel puede haber corrido su comando. */
const VENTANA_COMANDO_MS = 15_000;
/** Paneles cerrados que se recuerdan (para no crecer sin tope). */
const TOPE_PANELES = 24;

/**
 * Las acciones del motor que se le pueden prestar a un botón para pulsarlo, en
 * orden de preferencia. Sus atajos los resuelve Mycelium con los de la persona
 * (`MYCELIUM_PANEL_ATAJOS`, `panel_claude/pulsar.rs`).
 */
export const ACCIONES_PRESTABLES = ["app:diffFileListDown", "app:diffFileListUp"];
/** Cuánto se espera, desde la orden, a que el botón se dibuje armado y se pulse. */
export const PULSAR_PLAZO_MS = 3000;

/**
 * El JSON de un dibujo, sin lo que cambia en cada dibujo y no le sirve a
 * Mycelium. Una acción de las que se prestan tampoco viaja: no se distingue la
 * prestada de la propia del mod una vez que el motor copia el árbol, y a la
 * pestaña no le sirve ninguna de las dos.
 */
function serializar(valor) {
  return JSON.stringify(valor, (k, v) => {
    if (k === "press" && v && typeof v === "object") return { mod: v.plugin };
    if (k === "part" || k === "hover") return undefined;
    if (k === "action" && ACCIONES_PRESTABLES.includes(v)) return undefined;
    return v;
  });
}

/** El estado de la captura; `emitir` manda un evento por el canal. */
export function crearMods(emitir) {
  return {
    emitir,
    /** El nombre de este mod: su franja y sus paneles no se capturan. */
    propio: "mycelium-panel",
    suscrito: false,
    programado: false,
    ultimoEnvio: 0,
    /** Lo último que dibujó la franja (la referencia, sin serializar). */
    banda: null,
    bandaSucia: false,
    /** Lo enviado de la franja: mod → JSON, y los datos sueltos. */
    enviadoFilas: new Map(),
    enviadoBanda: "",
    /** Paneles por id: { id, mod, arbol, columnas, ubicacion, titulo, comando, sucio, cerrado }. */
    paneles: new Map(),
    /** El panel a la vista (su id) y el último informado. */
    aLaVista: null,
    /** Lo enviado de cada panel: id → JSON del árbol y de los datos. */
    enviadoPaneles: new Map(),
    /** Qué mod agregó cada comando (de `$.command.list`). */
    comandoDe: new Map(),
    /** Los últimos comandos de cada mod: mod → { nombre, argumentos, ts }. */
    ultimoComando: new Map(),
    /** Las acciones que se pueden prestar y su atajo: acción → acorde (de Mycelium). */
    atajos: {},
    /** La pulsación en curso (`mods_pulsar`), o null: una a la vez. */
    pulsar: null,
  };
}

function programar($, m) {
  if (!m.suscrito || m.programado) return;
  m.programado = true;
  const falta = Math.max(0, JUNTAR_MS - (Date.now() - m.ultimoEnvio));
  $.clock.after(falta, () => {
    m.programado = false;
    try {
      enviar(m);
    } catch {
      // Un dibujo que no se pudo mandar no frena nada.
    }
  });
}

function enviar(m) {
  if (!m.suscrito) return;
  m.ultimoEnvio = Date.now();
  if (m.bandaSucia && m.banda) {
    m.bandaSucia = false;
    const { filas, columnas, trabajando, plegada, superficie, vista } = m.banda;
    const orden = [];
    const cambiadas = [];
    for (const f of filas) {
      if (!f || f.plugin === m.propio) continue;
      orden.push(f.plugin);
      const json = serializar(f.tree ?? null);
      if (json === undefined || m.enviadoFilas.get(f.plugin) === json) continue;
      m.enviadoFilas.set(f.plugin, json);
      cambiadas.push({ mod: f.plugin, arbol: JSON.parse(json) });
    }
    for (const mod of [...m.enviadoFilas.keys()]) if (!orden.includes(mod)) m.enviadoFilas.delete(mod);
    const datos = JSON.stringify({ orden, columnas, trabajando, plegada });
    if (cambiadas.length || datos !== m.enviadoBanda) {
      m.enviadoBanda = datos;
      m.emitir({
        tipo: "ui_mod",
        sitio: "banda",
        ...(superficie ? { superficie } : {}),
        ...(vista ? { vista } : {}),
        ...(columnas !== undefined ? { columnas } : {}),
        orden,
        filas: cambiadas,
        ...(trabajando !== undefined ? { trabajando } : {}),
        ...(plegada !== undefined ? { plegada } : {}),
      });
    }
  }
  for (const p of m.paneles.values()) {
    if (!p.sucio) continue;
    p.sucio = false;
    const enviado = m.enviadoPaneles.get(p.id) ?? { arbol: "", datos: "" };
    const arbol = p.arbol === undefined ? enviado.arbol : serializar(p.arbol ?? null);
    const aLaVista = !p.cerrado && m.aLaVista === p.id;
    const datos = JSON.stringify([p.mod, p.columnas, p.ubicacion, p.titulo, p.comando, aLaVista, !!p.cerrado]);
    if (arbol === enviado.arbol && datos === enviado.datos) continue;
    m.enviadoPaneles.set(p.id, { arbol, datos });
    m.emitir({
      tipo: "ui_mod",
      sitio: "panel",
      ...(p.superficie ? { superficie: p.superficie } : {}),
      panel: p.id,
      mod: p.mod,
      ...(p.titulo ? { titulo: p.titulo } : {}),
      ...(arbol !== enviado.arbol && arbol ? { arbol: JSON.parse(arbol) } : {}),
      ...(p.columnas !== undefined ? { columnas: p.columnas } : {}),
      ...(p.ubicacion ? { ubicacion: p.ubicacion } : {}),
      a_la_vista: aLaVista,
      ...(p.cerrado ? { cerrado: true } : {}),
      ...(p.comando ? { comando: p.comando } : {}),
    });
  }
}

/** El nombre de este mod: lo suyo no se captura. */
export function modsPropio(m, nombre) {
  if (nombre) m.propio = nombre;
}

/** `mods_suscribir`: con `activo`, se olvida lo enviado y sale todo de nuevo. */
export function modsSuscribir($, m, activo) {
  m.suscrito = !!activo;
  if (!m.suscrito) return;
  m.enviadoFilas.clear();
  m.enviadoBanda = "";
  m.enviadoPaneles.clear();
  if (m.banda) m.bandaSucia = true;
  for (const p of m.paneles.values()) p.sucio = true;
  programar($, m);
}

/** `ui.render` de `AbovePromptList`: la franja entera, ya asentada. */
export function modsBanda($, m, e) {
  m.banda = {
    filas: Array.isArray(e.props?.rows) ? e.props.rows : [],
    columnas: e.props?.bodyColumns,
    trabajando: e.props?.isWorking,
    plegada: e.props?.isCollapsed,
    superficie: e.surface,
    vista: e.viewport,
  };
  m.bandaSucia = true;
  programar($, m);
}

/** `ui.render` de un `Pane` de otro mod: `arbol` es lo que dibujó. */
export function modsPanel($, m, e, arbol) {
  const id = e.requestId;
  if (!id || e.plugin === m.propio) return;
  let p = m.paneles.get(id);
  if (!p) {
    p = { id, mod: e.plugin };
    // El comando que lo abrió: el último de ese mod, si fue hace poco.
    const c = m.ultimoComando.get(e.plugin);
    if (c && Date.now() - c.ts < VENTANA_COMANDO_MS) p.comando = { nombre: c.nombre, ...(c.argumentos ? { argumentos: c.argumentos } : {}) };
    m.paneles.set(id, p);
    if (m.paneles.size > TOPE_PANELES) {
      const viejo = [...m.paneles.values()].find((x) => x.cerrado);
      if (viejo) m.paneles.delete(viejo.id);
    }
  }
  p.mod = e.plugin ?? p.mod;
  p.arbol = arbol;
  p.columnas = e.props?.bodyColumns;
  p.ubicacion = e.props?.placement;
  p.titulo = e.props?.title;
  p.superficie = e.surface;
  // Si tiene el teclado en la terminal (Ctrl+X Tab, un clic, `open({ focus })`):
  // el modo `!` no teclea mientras tanto (`modsFocoAjeno`).
  p.foco = e.props?.isFocused === true;
  p.cerrado = false;
  p.sucio = true;
  if (m.aLaVista !== id) {
    const antes = m.paneles.get(m.aLaVista);
    if (antes) antes.sucio = true;
    m.aLaVista = id;
  }
  programar($, m);
}

/** `ui.close`: el panel se cerró (por su mod, por la persona o al descargarse). */
export function modsCerrado($, m, id) {
  const p = m.paneles.get(id);
  if (!p) return;
  p.cerrado = true;
  p.sucio = true;
  if (m.aLaVista === id) m.aLaVista = null;
  programar($, m);
}

/**
 * El mod cuyo panel tiene el teclado en la terminal, o `undefined`. Lo que se
 * teclee en el PTY iría a ese panel y no al prompt (orden `bash`).
 */
export function modsFocoAjeno(m) {
  for (const p of m.paneles.values()) if (p.foco && !p.cerrado) return p.mod;
  return undefined;
}

/** `command.run`: se recuerda el último comando de cada mod. */
export function modsComando(m, e) {
  const nombre = e?.command;
  const mod = nombre ? m.comandoDe.get(nombre) : undefined;
  if (!mod || mod === m.propio) return;
  m.ultimoComando.set(mod, { nombre, argumentos: e.args || undefined, ts: Date.now() });
}

/** La lista de `$.command.list`, para saber de qué mod es cada comando. */
export function modsComandos(m, lista) {
  m.comandoDe.clear();
  for (const c of lista) if (c.plugin) m.comandoDe.set(c.name, c.plugin);
}

// ── Pulsar los botones de otros mods (orden `mods_pulsar`) ─────────────────
//
// No hay API para pulsar el Button de otro mod: su `onPress` vive en el entorno
// de ese mod y el motor solo lo corre desde una superficie (una tecla, un clic,
// o un `ui_press` de una superficie remota, que en una sesión interactiva no
// existe). Pero este adaptador está en la cadena de `ui.render` de los otros
// mods y lo que devuelve es lo que se dibuja: al Button pedido le presta
// `action`, una acción del motor cuyo atajo «lo pulsa desde el prompt», sin foco
// ni Tab. Cuando el árbol armado sale del hook avisa `mods_pulsar_listo` y
// Mycelium escribe ese atajo en el PTY: el motor levanta un `ui.press` genuino
// con el handle del otro mod, y su `onPress` corre como si lo hubiera tocado la
// persona. El hook de `ui.press` sirve de acuse y desarma con otro dibujo.
//
// Las acciones prestables tienen atajo por defecto (ctrl+down / ctrl+up) y su
// manejador del motor solo existe en la lista de archivos del diff: en el prompt
// no hacen nada más. Si el Button ya trae una de ellas como `action` propia, se
// respeta y se usa esa. Una pulsación a la vez.
//
// Fin (`mods_pulsar_fin`, `error`): `no_esta` (el botón no se dibujó en ese
// sitio), `sin_acuse` (se armó pero el atajo no llegó: un diálogo abierto en la
// terminal), `sin_atajo` (la persona dejó la acción sin un atajo que Mycelium
// pueda escribir), `fallo: …` (el dibujo ya era otro). La orden misma responde
// `ocupado` (hay otra en curso) o `no_a_la_vista` (su panel no es el que la
// terminal dibuja).

/** `MYCELIUM_PANEL_ATAJOS`: `{ acción: acorde }` de las acciones que se pueden prestar. */
export function modsAtajos(m, texto) {
  m.atajos = {};
  if (!texto) return;
  try {
    const v = JSON.parse(texto);
    if (!v || typeof v !== "object") return;
    for (const a of ACCIONES_PRESTABLES) if (typeof v[a] === "string" && v[a]) m.atajos[a] = v[a];
  } catch {
    // Sin atajos: no se declara `mods_pulsar`.
  }
}

/** Si el adaptador puede pulsar botones (capacidad `mods_pulsar`). */
export function modsPuedePulsar(m) {
  return Object.keys(m.atajos).length > 0;
}

/**
 * La dirección de un Button (`e.element` en `ui.press`): su `key`, o su
 * `label`, o su único hijo de texto, como la resuelve el motor.
 */
export function direccion(n) {
  const p = n?.props ?? {};
  if (typeof p.key === "string") return p.key;
  if (typeof p.label === "string") return p.label;
  const h = n?.children ?? p.children;
  if (typeof h === "string") return h;
  if (Array.isArray(h) && h.length === 1 && typeof h[0] === "string") return h[0];
  return undefined;
}

/** Recorre un árbol de dibujo; `f(nodo)` devuelve true para cortar. */
function recorrer(n, f) {
  if (!n || typeof n !== "object") return false;
  if (Array.isArray(n)) return n.some((x) => recorrer(x, f));
  if (f(n)) return true;
  return recorrer(n.children, f) || recorrer(n.props?.children, f);
}

/** Las acciones prestables que ya usa algún botón dibujado (que no sea el de la pulsación `p`). */
function accionesEnUso(m, p) {
  const usadas = new Set();
  const mirar = (arbol) =>
    recorrer(arbol, (n) => {
      const a = n.type === "Button" ? n.props?.action : undefined;
      if (typeof a === "string" && ACCIONES_PRESTABLES.includes(a) && !(direccion(n) === p.boton && n.press?.plugin === p.mod)) usadas.add(a);
      return false;
    });
  for (const f of m.banda?.filas ?? []) mirar(f?.tree);
  const panel = m.aLaVista ? m.paneles.get(m.aLaVista) : undefined;
  if (panel) mirar(panel.arbol);
  return usadas;
}

function sitioCoincide(p, sitio, e) {
  if (e.plugin !== p.mod || sitio !== p.sitio) return false;
  return sitio === "banda" || !p.panel || p.panel === e.requestId;
}

/**
 * En `ui.render` de la fila de un mod en la franja (`banda`) o de su `Pane`
 * (`panel`): devuelve el árbol con el Button pedido armado, o el mismo `r` si no
 * hay pulsación para él. Nunca tira: ante cualquier problema, `r` intacto.
 */
export function modsArmar(m, sitio, e, r) {
  const p = m.pulsar;
  if (!p || !r || p.fase === "fin") return r;
  try {
    if (!sitioCoincide(p, sitio, e)) return r;
    let hallado = null;
    const copiar = (n) => {
      if (!n || typeof n !== "object") return n;
      if (Array.isArray(n)) return n.map(copiar);
      const c = { ...n };
      if (n.props) c.props = { ...n.props };
      if (n.children) c.children = copiar(n.children);
      if (n.props?.children) c.props.children = copiar(n.props.children);
      if (!hallado && n.type === "Button" && direccion(n) === p.boton && n.press?.plugin === p.mod) hallado = c;
      return c;
    };
    const armado = copiar(r);
    if (!hallado) return r;
    if (!p.accion) {
      const propia = hallado.props?.action;
      if (typeof propia === "string" && m.atajos[propia]) {
        p.accion = propia;
      } else {
        const usadas = accionesEnUso(m, p);
        p.accion = ACCIONES_PRESTABLES.find((a) => m.atajos[a] && !usadas.has(a)) ?? ACCIONES_PRESTABLES.find((a) => m.atajos[a]) ?? null;
      }
      if (!p.accion) return r;
    }
    hallado.props = { ...(hallado.props ?? {}), action: p.accion };
    if (p.fase === "armando") {
      p.fase = "listo";
      m.emitir({ tipo: "mods_pulsar_listo", pulsar: p.id, accion: p.accion, acorde: m.atajos[p.accion] });
    }
    return armado;
  } catch {
    return r;
  }
}

/** Cierra la pulsación en curso: avisa el resultado y redibuja sin el atajo. */
function terminarPulsar($, m, ok, error) {
  const p = m.pulsar;
  if (!p) return;
  m.pulsar = null;
  p.fase = "fin";
  m.emitir({ tipo: "mods_pulsar_fin", pulsar: p.id, ok, ...(error ? { error } : {}) });
  try {
    $.ui.invalidate("ui.render");
  } catch {
    // El próximo dibujo ya sale sin el atajo.
  }
}

/** La orden `mods_pulsar`: arma la pulsación y pide un dibujo. */
export function modsPulsar($, m, orden) {
  const mod = typeof orden?.mod === "string" ? orden.mod : "";
  const boton = typeof orden?.boton === "string" ? orden.boton : "";
  const sitio = orden?.sitio === "panel" ? "panel" : orden?.sitio === "banda" ? "banda" : null;
  const panel = typeof orden?.panel === "string" && orden.panel ? orden.panel : undefined;
  if (!mod || !boton || !sitio) return { ok: false, error: "Faltan mod, sitio (banda o panel) o boton." };
  if (mod === m.propio) return { ok: false, error: "Los botones propios no se pulsan así." };
  if (!modsPuedePulsar(m)) return { ok: false, error: "sin_atajo" };
  if (m.pulsar) return { ok: false, error: "ocupado" };
  // Solo el panel a la vista se dibuja: el de una pestaña de atrás no se puede armar.
  if (sitio === "panel" && panel && m.aLaVista !== panel) return { ok: false, error: "no_a_la_vista" };
  const p = { id: String(orden.id ?? ""), mod, sitio, boton, panel, fase: "armando", accion: null };
  m.pulsar = p;
  try {
    $.clock.after(PULSAR_PLAZO_MS, () => {
      if (m.pulsar === p) terminarPulsar($, m, false, p.fase === "armando" ? "no_esta" : "sin_acuse");
    });
    $.ui.invalidate("ui.render");
  } catch (err) {
    m.pulsar = null;
    return { ok: false, error: `fallo: ${String(err?.message ?? err).slice(0, 200)}` };
  }
  return { ok: true };
}

/** `mods_pulsar_cancelar` (de Mycelium): no pudo escribir el atajo. */
export function modsPulsarCancelar($, m, orden) {
  const p = m.pulsar;
  if (!p || p.id !== orden?.pulsar) return { ok: true };
  terminarPulsar($, m, false, typeof orden.error === "string" && orden.error ? orden.error.slice(0, 200) : "cancelada");
  return { ok: true };
}

/**
 * `ui.press` de cualquier mod: sin pulsación armada, `next(e)` intacto. Con una,
 * la del botón pedido corre y es el acuse; otra que llega en ese momento por la
 * terminal es el atajo que cayó en un botón armado antes (el motor todavía no
 * redibujó): no corre, se avisa `mods_pulsar_desvio` y la pulsación sigue.
 */
export async function modsPress($, m, e, next) {
  const p = m.pulsar;
  if (!p || p.fase !== "listo" || e?.surface !== "terminal") return next(e);
  if (e.plugin !== p.mod || e.element !== p.boton) {
    m.emitir({ tipo: "mods_pulsar_desvio", pulsar: p.id, mod: e.plugin, elemento: e.element });
    return { element: e.element };
  }
  try {
    const r = await next(e);
    terminarPulsar($, m, true);
    return r;
  } catch (err) {
    // Un dibujo ya reemplazado («no handler is held under handle N»): se
    // informa y no sale a la terminal. Mycelium puede volver a pedirla.
    terminarPulsar($, m, false, `fallo: ${String(err?.message ?? err).slice(0, 200)}`);
    return { element: e.element };
  }
}
