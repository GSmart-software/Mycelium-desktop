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
 * Pulsar el botón de otro mod no tiene API (spec § 10.1): `mods_pulsar` está en
 * el contrato y responde que todavía no se puede.
 */

/** Lo mínimo entre dos envíos. */
const JUNTAR_MS = 1000;
/** Cuánto antes del primer dibujo de un panel puede haber corrido su comando. */
const VENTANA_COMANDO_MS = 15_000;
/** Paneles cerrados que se recuerdan (para no crecer sin tope). */
const TOPE_PANELES = 24;

/** El JSON de un dibujo, sin lo que cambia en cada dibujo y no le sirve a Mycelium. */
function serializar(valor) {
  return JSON.stringify(valor, (k, v) => {
    if (k === "press" && v && typeof v === "object") return { mod: v.plugin };
    if (k === "part" || k === "hover") return undefined;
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
