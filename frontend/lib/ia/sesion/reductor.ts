/**
 * El reductor de sesiones (`FUN-XL-06`): aplica un evento del protocolo a la
 * vista de una sesión. Función pura, sin efectos: la usa
 * `stores/panelClaudeStore.ts` y la prueba `scripts/test-sesion-reductor.mjs`.
 *
 * Qué arma (spec § 4):
 * - **Elementos** en orden: marcas centradas, globos del usuario, globos de la
 *   IA (uno por bloque de texto, con streaming), rastros de pasos entre globos,
 *   compuertas de permiso y mensajes del sistema.
 * - **Pasos**, incluidos los que no son herramientas (`Paso.especial`): el
 *   razonamiento, los reintentos, el plan y los avisos de la cola.
 * - **Agentes**: un evento con `agente` va a ese subagente (su actividad, sus
 *   pasos, su conversación en vivo) y **no** a la conversación principal. La
 *   compuerta de un permiso que pide un agente sí va a la de la sesión, porque
 *   es donde se responde.
 * - **La línea de actividad** y el **estado**, que no se escriben evento por
 *   evento sino que se **derivan** del estado acumulado (`recalcular`): así un
 *   permiso que se resuelve devuelve la línea a lo que estaba antes, sin que
 *   nadie tenga que recordarlo. El «desde» de cada situación es la hora en que
 *   empezó (la del paso, la del permiso…), no un cronómetro.
 *
 * Inmutable: devuelve una vista nueva y deja igual lo que no cambió (los
 * elementos, los pasos y los agentes que no se tocaron conservan su identidad,
 * y también las colecciones enteras que el evento no tocó: un delta de texto
 * no cambia `pasos`). Un evento de otra sesión devuelve la misma vista.
 *
 * Lineal: cada evento copia solo lo que toca, y una lista de eventos
 * (`reducirTodos`, redibujar desde el registro) se aplica sobre un borrador
 * privado que entrega una sola vista al final. Lo que antes salía de recorrer
 * la vista entera (los pasos en curso, el globo de un bloque, la compuerta de
 * un permiso) sale de un índice que se mantiene aparte (`Indice`).
 *
 * Además de los eventos del protocolo, entiende dos **eventos locales**
 * (`EventoLocal`) que aplica el store cuando la pestaña hace algo que el
 * adaptador no anuncia: avisar sin interrumpir y «Enviar ahora». No pasan por el
 * registro de Rust; al redibujar desde él se pierden y está bien: son ayudas
 * para leer el turno en curso.
 */
import type { ClasePaso, DecisionPlan, EventoSesion, IdAgente, IdPaso, IdPermiso, IdPregunta, IdTurno, ItemPlan } from "./protocolo";
import type { Actividad, Elemento, FilaMod, MapaPasos, Paso, PanelMod, VistaAgente, VistaMods, VistaSesion } from "./modelo";
import { cubetaDe, cubetaNueva, modsVacios, pasoDe, todosLosPasos, vistaVacia } from "./modelo";
import { duracion, fechaLocal, gerundio, minutoArriba, nombreModoPermisos, nombreVentana, textoTareasFondo } from "./formato";

/** Eventos que no vienen del adaptador sino de la propia pestaña. */
export type EventoLocal =
  /** Se mandó la orden `avisar`: un paso «Le avisaste «…»» sobre la hifa. */
  | { tipo: "local_aviso"; sesion: string; ts: number; aviso: string; texto: string }
  /** Se mandó `enviar_ahora`: el turno que se corte dirá por qué. */
  | { tipo: "local_enviar_ahora"; sesion: string; ts: number }
  /**
   * Se volvió a lanzar el proceso (*Retomar*): la vista deja de estar terminada y
   * espera el `hola` del adaptador nuevo, como una sesión que arranca.
   */
  | { tipo: "local_relanzada"; sesion: string; ts: number }
  /**
   * El adaptador respondió que no pudo con una orden de la pestaña (`enviar`,
   * `enviar_ahora`, `comando`): un mensaje del sistema con el motivo. Si la orden
   * es la de un comando que ya se ve en la conversación, su error ya está ahí.
   */
  | { tipo: "local_orden_fallida"; sesion: string; ts: number; orden: string; error?: string }
  /**
   * Lo manda Mycelium (Rust), no el adaptador (`DEF-233`): el complemento de la
   * sesión dejó de llamar al canal (`conectado: false`; Claude Code lo recargó y
   * no pudo volver a conectarse, o se colgó) o volvió a hacerlo (`true`).
   */
  | { tipo: "local_canal"; sesion: string; ts: number; conectado: boolean };

/** Lo que dice la conversación cuando el complemento se desconecta (`DEF-233`). */
export const TEXTO_DESCONECTADA =
  "El complemento se desconectó: el panel ya no recibe lo que pasa en la sesión ni le llegan tus mensajes. " +
  "Termina la sesión y retómala para reconectarla; mientras tanto, sigue funcionando en «Ver la terminal cruda».";

export type EventoReductor = EventoSesion | EventoLocal;

// ── El borrador: copia al escribir, con índices ─────────────────────────────

type Borrador = VistaSesion;

/**
 * Lo que el reductor sabe de una vista sin recorrerla: qué pasos siguen en
 * curso, dónde está cada globo y cada compuerta. Se arma una vez (O(n)) la
 * primera vez que se reduce una vista y después se mantiene evento a evento.
 * Vive fuera de la vista (React no lo ve, no se guarda) y vale solo para los
 * objetos `pasos` y `elementos` para los que se armó: si alguien reduce una
 * vista vieja, o una que se armó a mano, se vuelve a armar.
 */
type Indice = {
  pasos: MapaPasos;
  elementos: Elemento[];
  /** Orden de llegada de cada paso: desempata como lo hacía `Object.values` (a igual `inicio`, gana el último). */
  orden: Map<IdPaso, number>;
  enCurso: Set<IdPaso>;
  /** Los pasos `plan` de la sesión (sin agente) que todavía no tienen el plan colgado. */
  planSinPlan: Set<IdPaso>;
  hayPlan: boolean;
  /** Id del aviso → el paso que lo muestra. */
  avisos: Map<string, IdPaso>;
  /** Id del globo → su posición en `elementos` (los elementos no se quitan ni se reordenan). */
  globos: Map<string, number>;
  /** Posiciones de los globos que siguen escribiéndose. */
  abiertos: Set<number>;
  /** Id del permiso → la posición de su compuerta. */
  compuertas: Map<IdPermiso, number>;
  /** Id de la pregunta de Claude → la posición de su tarjeta (`DEF-229`). */
  tarjetas: Map<IdPregunta, number>;
  /** Id del comando → la posición de su elemento. */
  comandos: Map<string, number>;
  /** Las órdenes cuyo comando ya está en la conversación. */
  ordenesComando: Set<string>;
  /** El rastro (id del elemento `pasos`) donde se ve cada paso de la conversación. */
  rastroDePaso: Map<IdPaso, string>;
  /** Los pasos que muestran cada subagente (el que lo lanzó, el de su fin). */
  pasosDeAgente: Map<IdAgente, Set<IdPaso>>;
};

/** El índice de cada vista, por su lista de elementos (ver `indiceDe`). */
const indices = new WeakMap<Elemento[], Indice>();

/** Qué colecciones de la vista ya se copiaron en esta pasada (se copian una sola vez, al primer cambio). */
type Ctx = {
  idx: Indice;
  elementos: boolean;
  pasos: boolean;
  /** Las cubetas de pasos ya copiadas en esta pasada. */
  cubetas: Set<number>;
  agentes: boolean;
  pendientes: boolean;
  versiones: boolean;
};

/** El índice de la vista: el que dejó la pasada anterior o, si no es de estos objetos, uno nuevo. */
function indiceDe(v: VistaSesion): Indice {
  const previo = indices.get(v.elementos);
  if (previo && previo.pasos === v.pasos && previo.elementos === v.elementos) {
    // Se lo lleva esta pasada: si la vista vieja se vuelve a reducir, se arma otro.
    indices.delete(v.elementos);
    return previo;
  }
  const idx: Indice = {
    pasos: v.pasos,
    elementos: v.elementos,
    orden: new Map(),
    enCurso: new Set(),
    planSinPlan: new Set(),
    hayPlan: false,
    avisos: new Map(),
    globos: new Map(),
    abiertos: new Set(),
    compuertas: new Map(),
    tarjetas: new Map(),
    comandos: new Map(),
    ordenesComando: new Set(),
    rastroDePaso: new Map(),
    pasosDeAgente: new Map(),
  };
  // Sin el orden de llegada (las cubetas no lo guardan): por hora de inicio,
  // que es lo que desempata `buscarUltimo` a igual inicio solo en casos raros.
  for (const p of todosLosPasos(v.pasos).sort((a, b) => a.inicio - b.inicio)) indexarPaso(idx, p);
  v.elementos.forEach((e, i) => indexarElemento(idx, i, e));
  return idx;
}

function indexarPaso(idx: Indice, p: Paso) {
  if (!idx.orden.has(p.id)) idx.orden.set(p.id, idx.orden.size);
  if (p.estado === "en_curso") idx.enCurso.add(p.id);
  else idx.enCurso.delete(p.id);
  if (p.clase === "plan" && !p.plan && !p.agente) idx.planSinPlan.add(p.id);
  else idx.planSinPlan.delete(p.id);
  if (p.plan) idx.hayPlan = true;
  if (p.aviso && !idx.avisos.has(p.aviso.id)) idx.avisos.set(p.aviso.id, p.id);
  for (const a of p.agentes ?? []) {
    let pasos = idx.pasosDeAgente.get(a);
    if (!pasos) idx.pasosDeAgente.set(a, (pasos = new Set()));
    pasos.add(p.id);
  }
}

function indexarElemento(idx: Indice, i: number, e: Elemento) {
  if (e.tipo === "ia") {
    idx.globos.set(e.id, i);
    if (e.completo) idx.abiertos.delete(i);
    else idx.abiertos.add(i);
  } else if (e.tipo === "permiso" && !idx.compuertas.has(e.id)) {
    idx.compuertas.set(e.id, i);
  } else if (e.tipo === "pregunta" && !idx.tarjetas.has(e.id)) {
    idx.tarjetas.set(e.id, i);
  } else if (e.tipo === "comando") {
    idx.comandos.set(e.id, i);
    if (e.orden) idx.ordenesComando.add(e.orden);
  } else if (e.tipo === "pasos") {
    for (const id of e.pasos) idx.rastroDePaso.set(id, e.id);
  }
}

/** La lista de elementos del borrador, copiada la primera vez que se va a cambiar. */
function elementosPropios(b: Borrador, c: Ctx): Elemento[] {
  if (!c.elementos) {
    b.elementos = b.elementos.slice();
    c.elementos = true;
  }
  return b.elementos;
}

function agregarElemento(b: Borrador, c: Ctx, e: Elemento) {
  const lista = elementosPropios(b, c);
  lista.push(e);
  indexarElemento(c.idx, lista.length - 1, e);
}

/** Reemplaza el elemento de esa posición (los demás conservan su identidad). */
function cambiarElemento(b: Borrador, c: Ctx, i: number, e: Elemento) {
  elementosPropios(b, c)[i] = e;
  indexarElemento(c.idx, i, e);
}

/**
 * Guarda un paso (nuevo o reemplazado). Copia, una sola vez por pasada, la
 * lista de cubetas y la cubeta del paso: no el mapa entero (`MapaPasos`).
 */
function ponerPaso(b: Borrador, c: Ctx, p: Paso) {
  const previo = pasoDe(b.pasos, p.id);
  if (!c.pasos) {
    b.pasos = { cubetas: b.pasos.cubetas.slice(), total: b.pasos.total };
    c.pasos = true;
  }
  const pasos = b.pasos as { cubetas: Record<IdPaso, Paso>[]; total: number };
  const k = cubetaDe(p.id);
  if (!c.cubetas.has(k)) {
    pasos.cubetas[k] = cubetaNueva(pasos.cubetas[k]);
    c.cubetas.add(k);
  }
  pasos.cubetas[k][p.id] = p;
  if (!previo) pasos.total += 1;
  if (esDeCambios(p) || (previo && esDeCambios(previo))) b.versionCambios = (b.versionCambios ?? 0) + 1;
  // Solo si se ve en un rastro de la conversación. Uno nuevo todavía no está en
  // ninguno: `agregarPaso` cambia el rastro (y con él, su bloque). Los pasos de un
  // subagente van a su propia conversación, no a la de la sesión.
  subirVersionDePaso(b, c, p.id);
  indexarPaso(c.idx, p);
  // Un subagente que se suma al paso se ve en ese turno desde ahora.
  for (const a of p.agentes ?? []) if (!previo?.agentes?.includes(a)) subirVersionDeAgente(b, c, a);
}

/** Sube la versión del rastro donde se ve el paso, si se ve en uno (`VistaSesion.versionesRastro`). */
function subirVersionDePaso(b: Borrador, c: Ctx, paso: IdPaso) {
  const rastro = c.idx.rastroDePaso.get(paso);
  if (rastro === undefined) return;
  if (!c.versiones) {
    b.versionesRastro = { ...b.versionesRastro };
    c.versiones = true;
  }
  const v = b.versionesRastro!;
  v[rastro] = (v[rastro] ?? 0) + 1;
}

/** Sube la versión de los rastros donde se ve el subagente (cambió algo suyo). */
function subirVersionDeAgente(b: Borrador, c: Ctx, agente: IdAgente) {
  for (const p of c.idx.pasosDeAgente.get(agente) ?? []) subirVersionDePaso(b, c, p);
}

/** Un paso que cuenta para «Cambios n» y las notas tocadas (ver `VistaSesion.versionCambios`). */
const esDeCambios = (p: Paso) => p.clase === "editar" || p.clase === "escribir";

function agentesPropios(b: Borrador, c: Ctx, agente?: IdAgente) {
  if (agente !== undefined) subirVersionDeAgente(b, c, agente);
  if (c.agentes) return;
  b.agentes = { ...b.agentes };
  b.ordenAgentes = b.ordenAgentes.slice();
  c.agentes = true;
}

function pendientesPropios(b: Borrador, c: Ctx): IdPermiso[] {
  if (!c.pendientes) {
    b.permisosPendientes = b.permisosPendientes.slice();
    c.pendientes = true;
  }
  return b.permisosPendientes;
}

/** Los eventos que solo informan y no son «algo que pasó en el turno». */
const INFORMATIVOS = new Set(["consumo", "comandos", "modelo", "modo_permisos", "titulo", "hola", "aviso_visto", "ui_mod", "local_orden_fallida", "tareas_fondo", "local_canal"]);

/** Los eventos que este reductor sabe aplicar; los demás (de un adaptador más nuevo) solo mueven `actualizada`. */
const CONOCIDOS = new Set([
  "hola", "titulo", "modelo", "modo_permisos", "comandos", "mensaje_usuario", "turno_inicio", "pensando", "texto",
  "paso_inicio", "paso_fin", "plan", "permiso_pedido", "permiso_resuelto", "espera_terminal",
  "pregunta", "pregunta_resuelta",
  "agente_inicio", "agente_fin", "reintento", "error", "limite_alcanzado", "consumo", "turno_fin",
  "aviso_visto", "chau", "comando_inicio", "comando_fin", "tareas_fondo", "agente_espera",
  "local_aviso", "local_enviar_ahora", "local_relanzada", "local_orden_fallida", "local_canal",
]);

/** Aplica un evento a la vista. Es `reducirTodos` con un solo evento. */
export function reducir(vista: VistaSesion, evento: EventoReductor): VistaSesion {
  return reducirTodos(vista, [evento]);
}

/**
 * Aplica una lista de eventos en orden y entrega **una** vista nueva: los
 * aplica sobre un borrador privado que copia cada colección (elementos, pasos,
 * agentes) solo la primera vez que la cambia. Así redibujar miles de eventos
 * desde el registro es lineal, y un evento suelto (un delta de texto) cuesta
 * lo que toca, no lo que mide la sesión.
 *
 * Identidad: lo que no cambió conserva su referencia (los `memo` dependen de
 * eso) y la vista que entra no se toca. Si ningún evento es de esta sesión
 * (u todos son `ui_mod`), devuelve la misma vista.
 */
export function reducirTodos(vista: VistaSesion, eventos: readonly EventoReductor[]): VistaSesion {
  let b: Borrador | undefined;
  let c: Ctx | undefined;
  for (const evento of eventos) {
    if (evento.sesion !== vista.id) continue;
    // Lo que dibujan los otros mods va aparte (`reducirMods`): no toca la sesión.
    if (evento.tipo === "ui_mod") continue;
    if (esVacio(b ?? vista, evento)) continue;
    if (!b || !c) {
      b = { ...vista };
      c = { idx: indiceDe(vista), elementos: false, pasos: false, cubetas: new Set(), agentes: false, pendientes: false, versiones: false };
    }
    aplicar(b, c, evento);
  }
  if (!b || !c) return vista;
  c.idx.pasos = b.pasos;
  c.idx.elementos = b.elementos;
  indices.set(b.elementos, c.idx);
  return b;
}

/**
 * Un evento que no cambia nada de lo que se ve y se ignora entero (ni siquiera
 * mueve `actualizada`, así la vista conserva su identidad): «pensando» de un
 * subagente que ya está pensando. Claude Code lo repite (el 40 % de los
 * «pensando» de una sesión real con subagentes); «Pensando desde» se queda con
 * la hora del primero.
 */
function esVacio(v: VistaSesion, evento: EventoReductor): boolean {
  if (evento.tipo !== "pensando" || !evento.agente) return false;
  const a = v.agentes[evento.agente];
  // Uno que terminó y vuelve a pensar no es vacío: lo retomaron (`DEF-228`).
  return !!a && trabaja(a) && a.actividad?.clase === "pensando";
}

/**
 * La pregunta que espera en la terminal sigue sin responder (`DEF-238`): su
 * paso está en curso y el evento es de otra cosa (otro paso del mismo turno que
 * termina). Lo que cierra el paso o el turno, o un mensaje nuevo, sí la termina.
 */
function sigueEsperando(b: Borrador, evento: EventoReductor): boolean {
  const paso = b.esperaTerminal?.paso;
  if (!paso || pasoDe(b.pasos, paso)?.estado !== "en_curso") return false;
  return (evento.tipo === "paso_inicio" || evento.tipo === "paso_fin") && evento.paso !== paso;
}

function aplicar(b: Borrador, c: Ctx, evento: EventoReductor) {
  b.actualizada = evento.ts;
  // Un evento que esta pestaña no conoce (un adaptador más nuevo): se ignora.
  if (!CONOCIDOS.has(evento.tipo)) return;
  const agente = "agente" in evento ? (evento.agente ?? undefined) : undefined;
  // Algo pasó (`FUN-M-64`): no lo que solo informa ni lo que hizo la propia pestaña.
  if (!INFORMATIVOS.has(evento.tipo) && !evento.tipo.startsWith("local_")) b.ultimaNovedad = evento.ts;

  // La espera en la terminal termina en cuanto la sesión hace otra cosa.
  if (b.esperaTerminal && !INFORMATIVOS.has(evento.tipo) && evento.tipo !== "espera_terminal" && !agente && !sigueEsperando(b, evento)) {
    b.esperaTerminal = undefined;
    resolverSistemas(b, c, "terminal");
  }

  switch (evento.tipo) {
    case "hola":
      b.servicio = evento.servicio;
      b.versionAdaptador = evento.version_adaptador;
      b.capacidades = evento.capacidades;
      if (evento.modelo) b.modelo = evento.modelo;
      if (evento.titulo) b.titulo = evento.titulo;
      b.conectada = true;
      b.terminada = undefined;
      // Un adaptador que saluda está conectado (el de una recarga, `DEF-233`).
      b.desconectada = undefined;
      if (!b.ultimoAvance) b.ultimoAvance = evento.ts;
      break;

    case "titulo":
      b.titulo = evento.titulo;
      break;

    case "modelo": {
      const antes = b.modelo;
      b.modelo = evento.modelo;
      if (evento.disponibles?.length) b.modelos = evento.disponibles;
      if (antes && antes !== evento.modelo) {
        const nombre = b.modelos.find((m) => m.id === evento.modelo)?.nombre ?? evento.modelo;
        agregarElemento(b, c, {
          tipo: "marca",
          id: `modelo:${evento.ts}:${b.elementos.length}`,
          texto: `Modelo cambiado a ${nombre} · /model`,
          ts: evento.ts,
          clase: "modelo",
        });
      }
      break;
    }

    case "modo_permisos": {
      const antes = b.modoPermisos;
      b.modoPermisos = evento.modo;
      // El primero (al conectar) no es un cambio.
      if (antes && antes !== evento.modo) {
        agregarElemento(b, c, {
          tipo: "marca",
          id: `modo:${evento.ts}:${b.elementos.length}`,
          texto: `Modo de permisos: ${nombreModoPermisos(evento.modo)}`,
          ts: evento.ts,
          clase: "modo",
        });
      }
      break;
    }

    case "comandos":
      b.comandos = evento.comandos;
      break;

    case "mensaje_usuario": {
      // El aviso del motor de que terminó algo en segundo plano no es de la
      // persona (`DEF-223`). El adaptador ya no lo manda; los registros grabados
      // antes, sí: su fin ya lo contó `agente_fin`, así que no dibuja nada.
      if (esAvisoDeTarea(evento.texto)) break;
      const dia = fechaLocal(evento.ts);
      if (b.ultimoDia !== dia) {
        b.ultimoDia = dia;
        agregarElemento(b, c, { tipo: "marca", id: `dia:${dia}:${b.elementos.length}`, texto: dia, ts: evento.ts, clase: "dia" });
      }
      agregarElemento(b, c, {
        tipo: "usuario",
        id: `u:${evento.turno}:${b.elementos.length}`,
        turno: evento.turno,
        texto: evento.texto,
        adjuntos: evento.adjuntos ?? [],
        ts: evento.ts,
      });
      b.error = undefined;
      b.interrumpido = undefined;
      break;
    }

    case "comando_inicio": {
      if (c.idx.comandos.has(evento.comando)) break; // repetido
      const dia = fechaLocal(evento.ts);
      if (b.ultimoDia !== dia) {
        b.ultimoDia = dia;
        agregarElemento(b, c, { tipo: "marca", id: `dia:${dia}:${b.elementos.length}`, texto: dia, ts: evento.ts, clase: "dia" });
      }
      agregarElemento(b, c, {
        tipo: "comando",
        id: evento.comando,
        nombre: evento.nombre,
        ...(evento.argumentos ? { argumentos: evento.argumentos } : {}),
        ...(evento.clase === "bash" ? { bash: true } : {}),
        ts: evento.ts,
        estado: "corriendo",
        ...(evento.orden ? { orden: evento.orden } : {}),
      });
      b.error = undefined;
      b.interrumpido = undefined;
      break;
    }

    case "comando_fin": {
      const i = c.idx.comandos.get(evento.comando);
      const e = i === undefined ? undefined : b.elementos[i];
      if (i === undefined || e?.tipo !== "comando") break; // sin inicio no se sabe cuál fue
      cambiarElemento(b, c, i, {
        ...e,
        estado: evento.ok ? "ok" : "error",
        fin: evento.ts,
        ...(evento.salida ? { salida: evento.salida } : {}),
        ...(evento.error ? { error: evento.error } : {}),
      });
      break;
    }

    case "local_orden_fallida":
      if (c.idx.ordenesComando.has(evento.orden)) break; // su error ya se ve en el comando
      agregarElemento(b, c, {
        tipo: "sistema",
        id: `orden:${evento.orden}`,
        nivel: "error",
        texto: evento.error ? `No se pudo: ${evento.error}` : "El servicio no pudo hacer lo que le pediste.",
        ts: evento.ts,
      });
      break;

    case "turno_inicio":
      if (agente) {
        retomar(b, tocarAgente(b, c, agente, evento.ts), evento.ts);
        break;
      }
      b.turnoActual = evento.turno;
      b.turnoInicio = evento.ts;
      b.ultimoAvance = evento.ts;
      b.turnos = [...(b.turnos ?? []).filter((t) => t !== evento.turno), evento.turno];
      b.error = undefined;
      b.interrumpido = undefined;
      b.reintento = undefined;
      break;

    case "pensando": {
      if (agente) {
        const a = tocarAgente(b, c, agente, evento.ts);
        retomar(b, a, evento.ts);
        a.actividad = { verbo: "Pensando", desde: evento.ts, tono: "normal", clase: "pensando", pasos: a.pasos };
        break;
      }
      asegurarTurno(b, evento.turno, evento.ts);
      cerrarReintento(b, c, evento.ts);
      let abierto = false;
      for (const id of c.idx.enCurso) {
        const p = pasoDe(b.pasos, id)!; // en curso: está
        if (p.especial === "pensar" && !p.agente) {
          abierto = true;
          break;
        }
      }
      if (!abierto) {
        const id = `pensar:${evento.turno}:${evento.ts}`;
        ponerPaso(b, c, { id, turno: evento.turno, herramienta: "", clase: "otro", inicio: evento.ts, estado: "en_curso", especial: "pensar" });
        agregarPaso(b, c, evento.turno, id);
      }
      b.ultimoAvance = evento.ts;
      break;
    }

    case "texto": {
      if (agente) {
        const a = tocarAgente(b, c, agente, evento.ts);
        // Solo un texto con algo retoma: el cierre vacío de un globo no es trabajo nuevo.
        if (evento.delta) retomar(b, a, evento.ts);
        a.elementos = escribirTextoEn(a.elementos ?? [], evento.turno, evento.bloque, evento.delta, evento.fin, evento.ts, agente, `${agente}:`);
        if (!trabaja(a)) break;
        a.actividad = evento.fin
          ? { verbo: "Pensando", desde: evento.ts, tono: "normal", clase: "pensando", pasos: a.pasos }
          : a.actividad?.clase === "escribiendo"
            ? a.actividad
            : { verbo: "Escribiendo la respuesta", desde: evento.ts, tono: "normal", clase: "escribiendo", pasos: a.pasos };
        break;
      }
      asegurarTurno(b, evento.turno, evento.ts);
      cerrarPensar(b, c, evento.ts);
      cerrarReintento(b, c, evento.ts);
      escribirGlobo(b, c, evento.turno, evento.bloque, evento.delta, evento.fin, evento.ts);
      if (evento.fin) b.ultimoAvance = evento.ts;
      break;
    }

    case "paso_inicio": {
      const paso: Paso = {
        id: evento.paso,
        turno: evento.turno,
        herramienta: evento.herramienta,
        clase: evento.clase,
        objeto: evento.objeto,
        entrada: evento.entrada,
        inicio: evento.ts,
        estado: "en_curso",
        agente,
      };
      if (agente) {
        const a = tocarAgente(b, c, agente, evento.ts);
        retomar(b, a, evento.ts);
        ponerPaso(b, c, paso);
        a.pasos += 1;
        a.elementos = agregarPasoEn((a.elementos ?? []).slice(), evento.turno, paso.id);
        a.actividad = {
          verbo: gerundio(evento.clase),
          objeto: evento.objeto ?? (evento.clase === "mcp" || evento.clase === "otro" ? evento.herramienta : undefined),
          desde: evento.ts,
          tono: "normal",
          clase: "paso",
          clasePaso: evento.clase,
          destino: { tipo: "paso", id: paso.id },
          pasos: a.pasos,
        };
        break;
      }
      asegurarTurno(b, evento.turno, evento.ts);
      cerrarPensar(b, c, evento.ts);
      cerrarReintento(b, c, evento.ts);
      cerrarTextosAbiertos(b, c);
      // Un paso que ya existía (el adaptador lo repite) se actualiza sin duplicarlo en el rastro.
      const previo = pasoDe(b.pasos, paso.id);
      ponerPaso(b, c, previo ? { ...previo, ...paso, agentes: previo.agentes, plan: previo.plan } : paso);
      if (!previo) agregarPaso(b, c, evento.turno, paso.id);
      break;
    }

    case "paso_fin": {
      const previo = pasoDe(b.pasos, evento.paso);
      if (!previo) break; // sin inicio no se sabe qué fue: se ignora
      ponerPaso(b, c, {
        ...previo,
        fin: evento.ts,
        estado: evento.negado ? "negado" : evento.ok ? "ok" : "error",
        resumen: evento.resumen ?? previo.resumen,
        salida: evento.salida ?? previo.salida,
        diferencia: evento.diferencia ?? previo.diferencia,
      });
      // La pregunta de ese paso ya no espera: se contestó en la terminal cruda.
      for (const id of pendientesDePregunta(b)) {
        const i = c.idx.tarjetas.get(id);
        const e = i === undefined ? undefined : b.elementos[i];
        if (e?.tipo === "pregunta" && e.paso === evento.paso) resolverPregunta(b, c, id, "terminal", undefined, evento.ts);
      }
      const ag = agente ?? previo.agente;
      if (ag) {
        const a = tocarAgente(b, c, ag, evento.ts);
        if (trabaja(a)) {
          a.actividad = { verbo: "Pensando", desde: evento.ts, tono: "normal", clase: "pensando", pasos: a.pasos };
        }
        break;
      }
      b.ultimoAvance = evento.ts;
      break;
    }

    case "plan": {
      b.plan = evento.items;
      asegurarTurno(b, evento.turno, evento.ts);
      const posicion = posicionDelPlan(evento.items);
      const info = { total: evento.items.length, posicion, primero: !c.idx.hayPlan };
      // Si TodoWrite llegó como paso, el plan se le cuelga; si no, un paso propio.
      const candidato = buscarUltimo(b, c, c.idx.planSinPlan, (p) => p.turno === evento.turno);
      if (candidato) {
        ponerPaso(b, c, { ...candidato, plan: info });
      } else {
        const id = `plan:${evento.turno}:${evento.ts}`;
        ponerPaso(b, c, {
          id,
          turno: evento.turno,
          herramienta: "TodoWrite",
          clase: "plan",
          inicio: evento.ts,
          fin: evento.ts,
          estado: "ok",
          especial: "plan",
          plan: info,
        });
        cerrarPensar(b, c, evento.ts);
        agregarPaso(b, c, evento.turno, id);
      }
      b.ultimoAvance = evento.ts;
      break;
    }

    case "permiso_pedido": {
      asegurarTurno(b, evento.turno, evento.ts);
      cerrarPensar(b, c, evento.ts);
      cerrarTextosAbiertos(b, c);
      if (!b.permisosPendientes.includes(evento.permiso)) pendientesPropios(b, c).push(evento.permiso);
      if (!c.idx.compuertas.has(evento.permiso)) {
        agregarElemento(b, c, {
          tipo: "permiso",
          id: evento.permiso,
          turno: evento.turno,
          pedido: evento.pedido,
          estado: "pendiente",
          ts: evento.ts,
          paso: evento.paso,
          agente,
        });
      }
      if (agente) {
        const a = tocarAgente(b, c, agente, evento.ts);
        retomar(b, a, evento.ts);
        a.estado = "esperando_permiso";
      }
      break;
    }

    case "permiso_resuelto": {
      if (b.permisosPendientes.includes(evento.permiso)) {
        b.permisosPendientes = b.permisosPendientes.filter((p) => p !== evento.permiso);
        c.pendientes = true;
      }
      let delAgente: IdAgente | undefined;
      const i = c.idx.compuertas.get(evento.permiso);
      const e = i === undefined ? undefined : b.elementos[i];
      if (i !== undefined && e?.tipo === "permiso") {
        delAgente = e.agente;
        cambiarElemento(b, c, i, {
          ...e,
          estado: evento.decision === "permitir" ? "permitido" : "negado",
          por: evento.por,
          resuelto: evento.ts,
        });
      }
      if (delAgente && b.agentes[delAgente]?.estado === "esperando_permiso") {
        const a = tocarAgente(b, c, delAgente, evento.ts);
        let otro = false;
        for (const j of c.idx.compuertas.values()) {
          const x = b.elementos[j];
          if (x.tipo === "permiso" && x.agente === delAgente && x.estado === "pendiente") {
            otro = true;
            break;
          }
        }
        if (!otro) a.estado = "trabajando";
      }
      b.ultimoAvance = evento.ts;
      break;
    }

    case "pregunta": {
      asegurarTurno(b, evento.turno, evento.ts);
      cerrarPensar(b, c, evento.ts);
      cerrarTextosAbiertos(b, c);
      // La pregunta se responde aquí: lo que avisaba que esperaba en la terminal ya no vale.
      if (b.esperaTerminal) {
        b.esperaTerminal = undefined;
        resolverSistemas(b, c, "terminal");
      }
      const pendientes = pendientesDePregunta(b);
      if (!pendientes.includes(evento.pregunta)) b.preguntasPendientes = [...pendientes, evento.pregunta];
      if (!c.idx.tarjetas.has(evento.pregunta)) {
        agregarElemento(b, c, {
          tipo: "pregunta",
          id: evento.pregunta,
          turno: evento.turno,
          preguntas: evento.preguntas,
          ...(evento.clase === "plan" ? { clase: "plan" as const, ...(evento.plan ? { plan: evento.plan } : {}) } : {}),
          estado: "pendiente",
          ts: evento.ts,
          ...(evento.paso ? { paso: evento.paso } : {}),
          ...(agente ? { agente } : {}),
        });
      }
      if (agente) {
        const a = tocarAgente(b, c, agente, evento.ts);
        retomar(b, a, evento.ts);
        a.estado = "esperando_respuesta";
      }
      break;
    }

    case "pregunta_resuelta":
      resolverPregunta(b, c, evento.pregunta, evento.por, evento.respuestas, evento.ts, evento.plan, evento.motivo);
      b.ultimoAvance = evento.ts;
      break;

    case "espera_terminal":
      // Con una pregunta en la pestaña, el aviso del motor es el de ese mismo diálogo.
      if (pendientesDePregunta(b).length > 0) break;
      // Con la pregunta ya a la vista, el aviso genérico del motor es el de ella;
      // si llegó antes, la pregunta lo reemplaza (`DEF-238`).
      if (b.esperaTerminal?.paso && !evento.paso) break;
      if (b.esperaTerminal && evento.paso) resolverSistemas(b, c, "terminal");
      b.esperaTerminal = { desde: evento.ts, detalle: evento.detalle, ...(evento.paso ? { paso: evento.paso } : {}) };
      cerrarTextosAbiertos(b, c);
      agregarElemento(b, c, {
        tipo: "sistema",
        id: `terminal:${evento.ts}:${b.elementos.length}`,
        nivel: "aviso",
        clase: "terminal",
        texto:
          evento.detalle ??
          "Es una pregunta que esta pestaña todavía no sabe mostrar. Respóndela en la terminal y vuelve: la sesión sigue aquí.",
        ...(evento.paso ? { sinLlegar: { preguntas: evento.preguntas ?? [], ...(evento.version_servicio ? { version: evento.version_servicio } : {}) } } : {}),
        ts: evento.ts,
      });
      break;

    case "agente_inicio": {
      agentesPropios(b, c, evento.agente);
      const previo = b.agentes[evento.agente];
      const a: VistaAgente = {
        ...(previo ?? { id: evento.agente, pasos: 0 }),
        id: evento.agente,
        tipoAgente: evento.tipo_agente || previo?.tipoAgente || "Subagente",
        tarea: evento.tarea || previo?.tarea || "",
        estado: previo?.estado ?? "trabajando",
        inicio: previo?.inicio ?? evento.ts,
        // Anunciado otra vez (retomado, `DEF-228`): conserva de dónde salió.
        padrePaso: evento.padre_paso ?? previo?.padrePaso,
        transcripcion: evento.transcripcion ?? previo?.transcripcion,
        turno: previo?.turno ?? b.turnoActual,
        actividad: previo?.actividad ?? { verbo: "Pensando", desde: evento.ts, tono: "normal", clase: "pensando", pasos: 0 },
      };
      if (previo) retomar(b, a, evento.ts);
      b.agentes[evento.agente] = a;
      if (!b.ordenAgentes.includes(evento.agente)) b.ordenAgentes.push(evento.agente);
      const padre = evento.padre_paso ? pasoDe(b.pasos, evento.padre_paso) : undefined;
      if (padre) {
        const p = padre;
        const lista = p.agentes ?? [];
        if (!lista.includes(evento.agente)) ponerPaso(b, c, { ...p, agentes: [...lista, evento.agente] });
      }
      break;
    }

    case "agente_fin": {
      // El mismo fin repetido no cambia nada (ni deja otro «Terminó …»).
      const antes = b.agentes[evento.agente];
      if (antes && !trabaja(antes) && antes.fin === evento.ts) break;
      const a = tocarAgente(b, c, evento.agente, evento.ts);
      a.estado = evento.ok ? "terminado" : "error";
      a.fin = evento.ts;
      a.pasos = evento.pasos ?? a.pasos;
      // Un agente retomado (`DEF-228`) cuenta su tramo: desde que volvió a trabajar
      // y los pasos de ahí en adelante. El primer «Terminó …» queda como estaba.
      a.duracionMs = evento.duracion_ms ?? evento.ts - (a.tramo ?? a.inicio);
      const pasosTramo = Math.max(0, a.pasos - (a.pasosAntes ?? 0));
      a.actividad = {
        verbo: evento.ok ? "Terminó" : "Falló",
        detalle: evento.ok ? "su resultado volvió a la sesión" : undefined,
        desde: evento.ts,
        tono: evento.ok ? "quieta" : "error",
        clase: "terminado",
        pasos: a.pasos,
      };
      const devolvio = `devolvio:${evento.agente}`;
      a.elementos = [
        ...(a.elementos ?? []),
        {
          tipo: "marca",
          // La primera vez, el id de siempre; las siguientes (retomado), con su hora.
          id: a.elementos?.some((e) => e.id === devolvio) ? `${devolvio}:${evento.ts}` : devolvio,
          texto: `Devolvió el resultado a la sesión · ${pasosTramo} pasos · ${duracion(a.duracionMs)}`,
          ts: evento.ts,
          clase: "devolvio",
        },
      ];
      // En la conversación, donde terminó: «Terminó Explore: … · 4 pasos · 9 s»
      // (`DEF-222`). Mientras trabajaba estaba en el bloque «Subagentes» del final.
      // Lleva lo que muestra (tipo, tarea, pasos, duración) para no depender
      // del agente, que puede retomarse y cambiar.
      const id = `fin-agente:${evento.agente}:${evento.ts}`;
      if (!pasoDe(b.pasos, id)) {
        const turno = b.turnoActual ?? a.turno ?? b.turnos?.at(-1) ?? "sin-turno";
        ponerPaso(b, c, {
          id,
          turno,
          herramienta: "",
          clase: "agente",
          inicio: evento.ts,
          fin: evento.ts,
          estado: evento.ok ? "ok" : "error",
          especial: "agente_fin",
          agentes: [evento.agente],
          texto: a.tipoAgente,
          objeto: a.tarea || undefined,
          resumen: `${pasosTramo === 1 ? "1 paso" : `${pasosTramo} pasos`} · ${duracion(a.duracionMs)}`,
        });
        agregarPaso(b, c, turno, id);
      }
      b.ultimoAvance = evento.ts;
      break;
    }

    case "reintento": {
      const turno = b.turnoActual ?? "sin-turno";
      const id = b.reintento?.paso ?? `reintento:${turno}:${evento.ts}`;
      const texto = evento.motivo ?? "La API no respondió.";
      if (!pasoDe(b.pasos, id)) agregarPaso(b, c, turno, id);
      ponerPaso(b, c, {
        id,
        turno,
        herramienta: "",
        clase: "otro",
        inicio: pasoDe(b.pasos, id)?.inicio ?? evento.ts,
        estado: "en_curso",
        especial: "reintento",
        texto,
        resumen: `Reintento ${evento.intento}${evento.maximo ? ` de ${evento.maximo}` : ""}`,
      });
      b.reintento = { intento: evento.intento, maximo: evento.maximo, aLas: evento.a_las, motivo: evento.motivo, desde: evento.ts, paso: id };
      break;
    }

    case "error":
      b.error = { mensaje: evento.mensaje, codigo: evento.codigo, ts: evento.ts };
      cerrarReintento(b, c, evento.ts, true);
      agregarElemento(b, c, {
        tipo: "sistema",
        id: `error:${evento.ts}:${b.elementos.length}`,
        nivel: "error",
        clase: "error",
        texto: evento.mensaje,
        detalle: evento.codigo,
        ts: evento.ts,
      });
      break;

    case "limite_alcanzado":
      if (!b.limite || b.limite.ventana !== evento.ventana) {
        b.limite = { ventana: evento.ventana, vuelve: evento.vuelve, ts: evento.ts };
        agregarElemento(b, c, sistemaLimite(evento.ventana, evento.vuelve, evento.ts, b.elementos.length));
      }
      break;

    case "consumo": {
      b.consumo = evento.consumo;
      const lleno = evento.consumo.limites.find((l) => l.usado >= 100);
      if (lleno && !b.limite) {
        b.limite = { ventana: lleno.ventana, vuelve: lleno.reinicia, ts: evento.ts };
        agregarElemento(b, c, sistemaLimite(lleno.ventana, lleno.reinicia, evento.ts, b.elementos.length));
      } else if (b.limite) {
        const mismo = evento.consumo.limites.find((l) => l.ventana === b.limite?.ventana);
        if (mismo && mismo.usado < 100) b.limite = undefined;
      }
      break;
    }

    case "turno_fin": {
      const inicio = b.turnoInicio ?? evento.ts;
      const ms = evento.duracion_ms ?? Math.max(0, evento.ts - inicio);
      const interrumpido = evento.motivo === "interrumpido";
      // Lo que quedó en curso se cierra: el razonamiento, los textos, los pasos.
      for (const id of [...c.idx.enCurso]) {
        const p = pasoDe(b.pasos, id)!; // en curso: está
        if (p.agente) continue;
        if (p.especial === "pensar") ponerPaso(b, c, { ...p, estado: "ok", fin: evento.ts });
        else if (p.especial === "reintento") ponerPaso(b, c, { ...p, estado: "error", fin: evento.ts });
        else if (p.especial === "aviso") ponerPaso(b, c, { ...p, estado: "ok", aviso: p.aviso && { ...p.aviso, estado: "no_visto" } });
        else if (p.turno === evento.turno || interrumpido)
          ponerPaso(b, c, { ...p, estado: "error", fin: evento.ts, cortado: true, paraEnviar: interrumpido && b.paraEnviar });
      }
      cerrarTextosAbiertos(b, c);
      for (const id of pendientesDePregunta(b)) resolverPregunta(b, c, id, "terminal", undefined, evento.ts);
      if (evento.motivo === "terminado") {
        agregarElemento(b, c, { tipo: "marca", id: `fin:${evento.turno}`, texto: `Turno terminado · ${duracion(ms)}`, ts: evento.ts, clase: "fin" });
      } else if (interrumpido) {
        const enviar = b.paraEnviar === true;
        agregarElemento(b, c, {
          tipo: "marca",
          id: `int:${evento.turno}`,
          texto: enviar ? "Interrumpido para enviar tu mensaje" : "Interrumpido por ti",
          ts: evento.ts,
          clase: enviar ? "interrumpido_enviar" : "interrumpido",
        });
        b.interrumpido = evento.ts;
      }
      b.paraEnviar = undefined;
      b.reintento = undefined;
      b.turnoActual = undefined;
      b.turnoInicio = undefined;
      b.ultimoTurnoMs = ms;
      b.ultimoTurnoFin = evento.ts;
      break;
    }

    case "tareas_fondo": {
      const antes = b.tareasFondo ?? [];
      const nuevas = evento.tareas ?? [];
      const iguales =
        antes.length === nuevas.length &&
        antes.every((t, i) => t.id === nuevas[i].id && t.desde === nuevas[i].desde && t.comando === nuevas[i].comando && t.descripcion === nuevas[i].descripcion);
      if (!iguales) {
        b.tareasFondo = nuevas.length ? nuevas : undefined;
        // Lo que espera un subagente (`DEF-231`) dice la tarea que queda.
        for (const id of b.ordenAgentes) {
          const a = b.agentes[id];
          if (a.actividad?.clase === "fondo") {
            const act = actividadDeEspera(b, id, a.actividad.desde, a.pasos);
            if (act.objeto !== a.actividad.objeto || act.verbo !== a.actividad.verbo) tocarAgente(b, c, id, evento.ts).actividad = act;
          }
        }
      }
      break;
    }

    case "agente_espera": {
      // Su turno terminó, pero el agente sigue: espera algo suyo en segundo
      // plano (`DEF-231`). No sale del bloque «Subagentes»: dice qué espera.
      const a = tocarAgente(b, c, evento.agente, evento.ts);
      if (!trabaja(a)) retomar(b, a, evento.ts);
      const tareas = (b.tareasFondo ?? []).filter((t) => t.agente === evento.agente);
      const desde = tareas.length ? Math.min(...tareas.map((t) => t.desde)) : evento.ts;
      a.actividad = actividadDeEspera(b, evento.agente, desde, a.pasos);
      break;
    }

    case "aviso_visto": {
      const id = c.idx.avisos.get(evento.aviso);
      const p = id === undefined ? undefined : pasoDe(b.pasos, id);
      if (p?.aviso) ponerPaso(b, c, { ...p, estado: "ok", fin: evento.ts, aviso: { ...p.aviso, estado: "visto" } });
      break;
    }

    case "chau":
      b.terminada = evento.ts;
      cerrarTextosAbiertos(b, c);
      for (const id of [...c.idx.enCurso]) {
        const p = pasoDe(b.pasos, id)!; // en curso: está
        ponerPaso(b, c, { ...p, estado: "error", fin: evento.ts, cortado: true });
      }
      for (const id of b.ordenAgentes) {
        const a = b.agentes[id];
        if (trabaja(a)) {
          agentesPropios(b, c, id);
          b.agentes[id] = { ...a, estado: "error", fin: evento.ts };
        }
      }
      b.permisosPendientes = [];
      c.pendientes = true;
      for (const i of c.idx.compuertas.values()) {
        const e = b.elementos[i];
        if (e.tipo === "permiso" && e.estado === "pendiente") cambiarElemento(b, c, i, { ...e, estado: "negado", resuelto: evento.ts });
      }
      for (const id of pendientesDePregunta(b)) resolverPregunta(b, c, id, "terminal", undefined, evento.ts);
      // Un comando que no terminó (esperaba en la terminal) se queda sin salida.
      for (const i of c.idx.comandos.values()) {
        const e = b.elementos[i];
        if (e.tipo === "comando" && e.estado === "corriendo") cambiarElemento(b, c, i, { ...e, estado: "error", fin: evento.ts });
      }
      b.turnoActual = undefined;
      b.esperaTerminal = undefined;
      b.reintento = undefined;
      // Sin proceso no queda nada en segundo plano.
      b.tareasFondo = undefined;
      agregarElemento(b, c, {
        tipo: "sistema",
        id: `chau:${evento.ts}`,
        nivel: "info",
        clase: "terminada",
        texto: evento.motivo ?? "",
        ts: evento.ts,
      });
      break;

    case "local_aviso": {
      const turno = b.turnoActual ?? "sin-turno";
      const id = `aviso:${evento.aviso}`;
      ponerPaso(b, c, {
        id,
        turno,
        herramienta: "",
        clase: "otro",
        inicio: evento.ts,
        estado: "en_curso",
        especial: "aviso",
        texto: evento.texto,
        aviso: { id: evento.aviso, estado: "pendiente" },
      });
      agregarPaso(b, c, turno, id);
      break;
    }

    case "local_enviar_ahora":
      b.paraEnviar = true;
      break;

    case "local_canal":
      if (!evento.conectado) {
        // Una sola vez, y no si la sesión ya terminó.
        if (b.desconectada !== undefined || b.terminada !== undefined) break;
        b.desconectada = evento.ts;
        agregarElemento(b, c, {
          tipo: "sistema",
          id: `canal:${evento.ts}:${b.elementos.length}`,
          nivel: "error",
          clase: "error",
          texto: TEXTO_DESCONECTADA,
          ts: evento.ts,
        });
      } else if (b.desconectada !== undefined) {
        b.desconectada = undefined;
        agregarElemento(b, c, {
          tipo: "sistema",
          id: `canal:${evento.ts}:${b.elementos.length}`,
          nivel: "info",
          clase: "info",
          texto: "El complemento volvió a conectarse.",
          ts: evento.ts,
        });
      }
      break;

    case "local_relanzada":
      b.terminada = undefined;
      b.desconectada = undefined;
      b.conectada = false;
      b.actividad = { verbo: "Conectando", desde: evento.ts, tono: "quieta", clase: "conectando" };
      break;
  }

  // La novedad de un subagente que trabaja (`FUN-M-64`): casi todos sus eventos
  // le dan una actividad nueva (con `desde` ahora); el texto que llega no.
  if (agente && !INFORMATIVOS.has(evento.tipo)) {
    const a = b.agentes[agente];
    if (a && trabaja(a) && a.actividad) {
      const act = conNovedad(a.actividad, evento.ts);
      if (act !== a.actividad) tocarAgente(b, c, agente, evento.ts).actividad = act;
    }
  }

  recalcular(b, c);
}

/**
 * La actividad de un subagente que espera algo suyo en segundo plano
 * (`DEF-231`): «Esperando: npm test», o cuántas son, o sin saber cuál.
 */
function actividadDeEspera(b: Borrador, agente: IdAgente, desde: number, pasos: number): Actividad {
  const tareas = (b.tareasFondo ?? []).filter((t) => t.agente === agente);
  const una = tareas.length === 1 ? (tareas[0].comando ?? tareas[0].descripcion) : undefined;
  return {
    verbo: tareas.length ? "Esperando" : "Esperando sus tareas en segundo plano",
    objeto: una ?? (tareas.length > 1 ? textoTareasFondo(tareas) : undefined),
    clasePaso: una && tareas[0].comando ? "ejecutar" : undefined,
    desde,
    tono: "normal",
    clase: "fondo",
    pasos,
  };
}

/** Las actividades de alguien que trabaja: llevan `novedad` (`FUN-M-64`). */
const CLASES_TRABAJA = new Set(["pensando", "escribiendo", "paso", "agentes"]);

/**
 * La actividad con su `novedad` al día: el minuto (hacia arriba) del último
 * evento, si llegó después de que empezó. La misma actividad si no cambia.
 */
function conNovedad(a: Actividad, ultima: number | undefined): Actividad {
  const novedad = a.clase && CLASES_TRABAJA.has(a.clase) && ultima !== undefined && ultima > a.desde ? minutoArriba(ultima) : undefined;
  return novedad === a.novedad ? a : { ...a, novedad };
}

/**
 * Aplica a lo que dibujan los otros mods (`VistaMods`) un evento `ui_mod`
 * (o `chau`, que deja todo fuera de la vista). Pura, como `reducir`: las filas
 * y los paneles que no cambiaron conservan su identidad, para no volver a
 * dibujarlos. Cualquier otro evento devuelve lo mismo.
 */
export function reducirMods(mods: VistaMods | undefined, evento: EventoReductor): VistaMods | undefined {
  if (evento.tipo === "chau") {
    if (!mods || !mods.paneles.some((p) => p.aLaVista)) return mods;
    return { ...mods, paneles: mods.paneles.map((p) => (p.aLaVista ? { ...p, aLaVista: false } : p)), actualizada: evento.ts };
  }
  if (evento.tipo !== "ui_mod") return mods;
  const m = mods ?? modsVacios(evento.ts);
  if (evento.sitio === "banda") {
    const cambiadas = new Map((evento.filas ?? []).map((f) => [f.mod, f.arbol]));
    const previas = new Map(m.banda.map((f) => [f.mod, f]));
    const orden = evento.orden ?? [...new Set([...m.banda.map((f) => f.mod), ...cambiadas.keys()])];
    const banda: FilaMod[] = [];
    for (const mod of orden) {
      if (cambiadas.has(mod)) banda.push({ mod, arbol: cambiadas.get(mod)! });
      else if (previas.has(mod)) banda.push(previas.get(mod)!);
      // Un mod en el orden sin dibujo conocido todavía: llega con el próximo envío.
    }
    const igual = banda.length === m.banda.length && banda.every((f, i) => f === m.banda[i]);
    const columnas = evento.columnas ?? m.columnasBanda;
    if (igual && columnas === m.columnasBanda) return m;
    return { ...m, banda: igual ? m.banda : banda, columnasBanda: columnas, actualizada: evento.ts };
  }
  if (evento.sitio === "panel" && evento.panel) {
    const id = evento.panel;
    const i = m.paneles.findIndex((p) => p.id === id);
    const previo = i >= 0 ? m.paneles[i] : undefined;
    const aLaVista = evento.a_la_vista ?? (evento.cerrado ? false : (previo?.aLaVista ?? true));
    const panel: PanelMod = {
      id,
      mod: evento.mod ?? previo?.mod ?? "",
      titulo: evento.titulo ?? previo?.titulo,
      arbol: evento.arbol !== undefined ? evento.arbol : previo?.arbol,
      columnas: evento.columnas ?? previo?.columnas,
      aLaVista,
      cerrado: evento.cerrado ? true : undefined,
      comando: evento.comando ?? previo?.comando,
      actualizado: evento.arbol !== undefined ? evento.ts : (previo?.actualizado ?? evento.ts),
    };
    // Solo un panel a la vista a la vez: el que llega a la vista saca a los demás.
    const paneles = m.paneles.map((p) => (p.id !== id && aLaVista && p.aLaVista ? { ...p, aLaVista: false } : p));
    if (i >= 0) paneles[i] = panel;
    else paneles.push(panel);
    return { ...m, paneles, actualizada: evento.ts };
  }
  return m;
}

// ── Ayudas del reductor ─────────────────────────────────────────────────────

/**
 * El aviso con que Claude Code le cuenta a Claude que terminó un subagente o un
 * comando en segundo plano: un mensaje `user` que empieza con
 * `<task-notification>` (`DEF-223`). Es lo mismo que `esAvisoDeTarea` del mod.
 */
export function esAvisoDeTarea(texto: string | undefined): boolean {
  return typeof texto === "string" && /^\s*<task-notification>/.test(texto);
}

/** Un turno que llega sin `turno_inicio` (una transcripción, un evento perdido) igual abre el turno. */
function asegurarTurno(b: Borrador, turno: IdTurno, ts: number) {
  if (b.turnoActual === turno || b.terminada) return;
  if (b.turnoActual === undefined && b.ultimoTurnoFin !== undefined && b.turnos?.includes(turno)) return; // tardío
  b.turnoActual = turno;
  b.turnoInicio ??= ts;
  b.ultimoAvance ??= ts;
  b.turnos = [...(b.turnos ?? []).filter((t) => t !== turno), turno];
  b.interrumpido = undefined;
}

/** Si el agente está trabajando (o esperando un permiso suyo). */
function trabaja(a: VistaAgente): boolean {
  return a.estado === "trabajando" || a.estado === "esperando_permiso" || a.estado === "esperando_respuesta";
}

/** Las preguntas sin responder (una vista guardada antes de `DEF-229` no trae la lista). */
const pendientesDePregunta = (v: VistaSesion): IdPregunta[] => v.preguntasPendientes ?? [];

/**
 * La pregunta deja de esperar (`DEF-229`): respondida si se sabe qué se
 * respondió; si no (cortada, o en la terminal sin saber qué), cerrada. Su
 * subagente, si era el que preguntaba, vuelve a trabajar.
 */
function resolverPregunta(
  b: Borrador,
  c: Ctx,
  id: IdPregunta,
  por: "usuario" | "terminal",
  respuestas: Record<string, string> | undefined,
  ts: number,
  decision?: DecisionPlan,
  motivo?: string,
) {
  const pendientes = pendientesDePregunta(b);
  if (pendientes.includes(id)) b.preguntasPendientes = pendientes.filter((p) => p !== id);
  const i = c.idx.tarjetas.get(id);
  const e = i === undefined ? undefined : b.elementos[i];
  if (i === undefined || e?.tipo !== "pregunta" || e.estado !== "pendiente") return;
  cambiarElemento(b, c, i, {
    ...e,
    estado: respuestas || decision ? "respondida" : "cerrada",
    por,
    resuelto: ts,
    ...(respuestas ? { respuestas } : {}),
    ...(decision ? { decision } : {}),
    ...(motivo ? { motivo } : {}),
  });
  const ag = e.agente ? b.agentes[e.agente] : undefined;
  if (ag?.estado === "esperando_respuesta") {
    const otra = b.preguntasPendientes.some((p) => {
      const j = c.idx.tarjetas.get(p);
      const x = j === undefined ? undefined : b.elementos[j];
      return x?.tipo === "pregunta" && x.agente === e.agente;
    });
    if (!otra) tocarAgente(b, c, e.agente!, ts).estado = "trabajando";
  }
}

/**
 * Un agente que terminó (o falló) y vuelve a hacer algo: Claude lo retomó con
 * `SendMessage` en lugar de lanzar otro (`DEF-228`). Vuelve a trabajar, con un
 * tramo nuevo que empieza ahora; conserva sus pasos y su conversación. Antes
 * seguía «terminado» y no volvía al bloque «Subagentes» mientras trabajaba.
 */
function retomar(b: Borrador, a: VistaAgente, ts: number) {
  if (trabaja(a)) return;
  a.estado = "trabajando";
  a.tramo = ts;
  a.pasosAntes = a.pasos;
  a.fin = undefined;
  a.duracionMs = undefined;
  a.turno = b.turnoActual ?? a.turno;
  a.actividad = { verbo: "Pensando", desde: ts, tono: "normal", clase: "pensando", pasos: a.pasos };
}

/** El agente, copiado para modificarlo (lo crea si llegó un evento suyo antes de su inicio). */
function tocarAgente(b: Borrador, c: Ctx, id: IdAgente, ts: number): VistaAgente {
  agentesPropios(b, c, id);
  const previo = b.agentes[id];
  const a: VistaAgente = previo
    ? { ...previo }
    : { id, tipoAgente: "Subagente", tarea: "", estado: "trabajando", inicio: ts, pasos: 0, turno: b.turnoActual };
  b.agentes[id] = a;
  if (!b.ordenAgentes.includes(id)) b.ordenAgentes.push(id);
  return a;
}

/** Agrega un paso al rastro del final de la conversación, o abre uno nuevo si lo último no es un rastro de ese turno. */
function agregarPaso(b: Borrador, c: Ctx, turno: IdTurno, paso: IdPaso) {
  const i = b.elementos.length - 1;
  const ultimo = b.elementos[i];
  if (ultimo?.tipo === "pasos" && ultimo.turno === turno) {
    cambiarElemento(b, c, i, { ...ultimo, pasos: [...ultimo.pasos, paso] });
  } else {
    agregarElemento(b, c, { tipo: "pasos", id: `r:${paso}`, turno, pasos: [paso] });
  }
}

/** Lo mismo sobre una lista suelta (la conversación en vivo de un subagente), que se modifica. */
function agregarPasoEn(lista: Elemento[], turno: IdTurno, paso: IdPaso): Elemento[] {
  const ultimo = lista[lista.length - 1];
  if (ultimo?.tipo === "pasos" && ultimo.turno === turno) {
    lista[lista.length - 1] = { ...ultimo, pasos: [...ultimo.pasos, paso] };
  } else {
    lista.push({ tipo: "pasos", id: `r:${paso}`, turno, pasos: [paso] });
  }
  return lista;
}

/** Suma un delta al globo de su bloque en la conversación (o lo crea), sin recorrerla. */
function escribirGlobo(b: Borrador, c: Ctx, turno: IdTurno, bloque: string, delta: string, fin: boolean | undefined, ts: number) {
  const id = `ia:${turno}:${bloque}`;
  const i = c.idx.globos.get(id);
  const e = i === undefined ? undefined : b.elementos[i];
  if (i !== undefined && e?.tipo === "ia") {
    cambiarElemento(b, c, i, { ...e, texto: e.texto + delta, completo: e.completo || fin === true });
    return;
  }
  if (!delta && fin) return; // un cierre de un bloque vacío no dibuja un globo vacío
  agregarElemento(b, c, { tipo: "ia", id, turno, texto: delta, completo: fin === true, ts, agente: undefined });
}

/** Suma un delta al globo de su bloque en una lista suelta (la de un subagente), o lo crea. */
function escribirTextoEn(
  lista: Elemento[],
  turno: IdTurno,
  bloque: string,
  delta: string,
  fin: boolean | undefined,
  ts: number,
  agente: IdAgente | undefined,
  prefijo: string,
): Elemento[] {
  const id = `ia:${prefijo}${turno}:${bloque}`;
  for (let i = lista.length - 1; i >= 0; i--) {
    const e = lista[i];
    if (e.tipo === "ia" && e.id === id) {
      const copia = lista.slice();
      copia[i] = { ...e, texto: e.texto + delta, completo: e.completo || fin === true };
      return copia;
    }
  }
  if (!delta && fin) return lista; // un cierre de un bloque vacío no dibuja un globo vacío
  return [...lista, { tipo: "ia", id, turno, texto: delta, completo: fin === true, ts, agente }];
}

function cerrarPensar(b: Borrador, c: Ctx, ts: number) {
  let abiertos: Paso[] | undefined;
  for (const id of c.idx.enCurso) {
    const p = pasoDe(b.pasos, id)!; // en curso: está
    if (p.especial === "pensar" && !p.agente) (abiertos ??= []).push(p);
  }
  if (abiertos) for (const p of abiertos) ponerPaso(b, c, { ...p, estado: "ok", fin: ts });
}

function cerrarReintento(b: Borrador, c: Ctx, ts: number, fallo = false) {
  if (!b.reintento) return;
  const p = pasoDe(b.pasos, b.reintento.paso);
  if (p) ponerPaso(b, c, { ...p, estado: fallo ? "error" : "ok", fin: ts });
  b.reintento = undefined;
}

/** Un globo sin `fin` se da por completo cuando la IA pasa a otra cosa. */
function cerrarTextosAbiertos(b: Borrador, c: Ctx) {
  if (!c.idx.abiertos.size) return;
  for (const i of [...c.idx.abiertos]) {
    const e = b.elementos[i];
    if (e.tipo === "ia") cambiarElemento(b, c, i, { ...e, completo: true });
  }
}

/** Da por resueltos los mensajes del sistema de esa clase (pasa una vez por espera: no hace falta índice). */
function resolverSistemas(b: Borrador, c: Ctx, clase: "terminal") {
  for (let i = 0; i < b.elementos.length; i++) {
    const e = b.elementos[i];
    if (e.tipo === "sistema" && e.clase === clase && !e.resuelto) cambiarElemento(b, c, i, { ...e, resuelto: true });
  }
}

function sistemaLimite(ventana: string, vuelve: string | undefined, ts: number, n: number): Elemento {
  return {
    tipo: "sistema",
    id: `limite:${ventana}:${ts}:${n}`,
    nivel: "error",
    clase: "limite",
    texto: `Alcanzaste el límite ${nombreVentana(ventana)}.`,
    vuelve,
    ts,
  };
}

/** El paso de `ids` que cumple `cond` y empezó último (a igual inicio, el que llegó último). */
function buscarUltimo(b: Borrador, c: Ctx, ids: Iterable<IdPaso>, cond: (p: Paso) => boolean): Paso | undefined {
  let mejor: Paso | undefined;
  for (const id of ids) {
    const p = pasoDe(b.pasos, id);
    if (!p || !cond(p)) continue;
    if (!mejor || p.inicio > mejor.inicio || (p.inicio === mejor.inicio && (c.idx.orden.get(p.id) ?? 0) > (c.idx.orden.get(mejor.id) ?? 0))) mejor = p;
  }
  return mejor;
}

/** En qué ítem va el plan: el en curso (1-based), o cuántos están hechos. */
export function posicionDelPlan(items: readonly ItemPlan[]): number {
  const i = items.findIndex((x) => x.estado === "en_curso");
  return i >= 0 ? i + 1 : items.filter((x) => x.estado === "hecho").length;
}

const msDe = (iso: string | undefined): number | undefined => {
  if (!iso) return undefined;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? undefined : t;
};

/**
 * Deriva el estado y la línea de actividad de lo acumulado (§ 4.3 y § 7). El
 * orden es la prioridad: lo que pide al usuario primero, después lo que está
 * pasando, y al final la quietud.
 */
function recalcular(b: Borrador, c: Ctx) {
  const fijar = (estado: VistaSesion["estado"], nueva: Actividad) => {
    b.estado = estado;
    const a = conNovedad(nueva, b.ultimaNovedad);
    // La misma actividad conserva su identidad (no hace falta redibujar la línea).
    const v = b.actividad;
    const igual =
      v.verbo === a.verbo &&
      v.objeto === a.objeto &&
      v.detalle === a.detalle &&
      v.desde === a.desde &&
      v.tono === a.tono &&
      v.clase === a.clase &&
      v.hora === a.hora &&
      v.novedad === a.novedad &&
      v.agente?.tipo === a.agente?.tipo &&
      v.agente?.verbo === a.agente?.verbo &&
      v.agente?.objeto === a.agente?.objeto &&
      v.destino?.tipo === a.destino?.tipo &&
      (v.destino as { id?: string } | undefined)?.id === (a.destino as { id?: string } | undefined)?.id;
    if (!igual) b.actividad = a;
  };

  if (b.terminada !== undefined) {
    fijar("terminada", { verbo: "Terminada", desde: b.terminada, tono: "quieta", clase: "terminada" });
    return;
  }
  if (b.desconectada !== undefined) {
    fijar("error", {
      verbo: "El complemento se desconectó",
      detalle: "Termina la sesión y retómala para reconectarla",
      desde: b.desconectada,
      tono: "error",
      clase: "error",
    });
    return;
  }
  if (!b.conectada) {
    fijar("sin_conexion", b.actividad.clase === "conectando" || !b.actividad.clase ? b.actividad : { verbo: "Conectando", desde: b.creada, tono: "quieta", clase: "conectando" });
    return;
  }
  if (b.limite) {
    fijar("limite", {
      verbo: `Límite ${nombreVentana(b.limite.ventana)} alcanzado`,
      desde: b.limite.ts,
      tono: "error",
      clase: "limite",
      hora: msDe(b.limite.vuelve),
    });
    return;
  }
  const pendiente = b.permisosPendientes[0];
  if (pendiente) {
    const i = c.idx.compuertas.get(pendiente);
    const el = i === undefined ? undefined : b.elementos[i];
    if (el && el.tipo === "permiso") {
      fijar("esperando_permiso", {
        verbo: "Esperando tu permiso",
        objeto: el.pedido.resumen,
        desde: el.ts,
        tono: "aviso",
        clase: "permiso",
        clasePaso: el.pedido.clase,
        destino: { tipo: "permiso", id: el.id },
      });
      return;
    }
  }
  const pregunta = pendientesDePregunta(b)[0];
  if (pregunta) {
    const i = c.idx.tarjetas.get(pregunta);
    const el = i === undefined ? undefined : b.elementos[i];
    if (el && el.tipo === "pregunta") {
      const primera = el.preguntas[0];
      fijar("esperando_respuesta", {
        verbo: el.clase === "plan" ? "Claude pide aprobar el plan" : el.preguntas.length > 1 ? `Claude te hace ${el.preguntas.length} preguntas` : "Claude te hace una pregunta",
        objeto: primera ? (primera.encabezado ?? primera.pregunta) : undefined,
        desde: el.ts,
        tono: "aviso",
        clase: "pregunta",
        destino: { tipo: "pregunta", id: el.id },
      });
      return;
    }
  }
  if (b.esperaTerminal) {
    fijar("esperando_terminal", {
      verbo: "Espera una respuesta en la terminal",
      desde: b.esperaTerminal.desde,
      tono: "aviso",
      clase: "terminal",
    });
    return;
  }
  if (b.error && !b.turnoActual) {
    fijar("error", {
      verbo: "El turno falló",
      detalle: b.error.codigo ? `${b.error.codigo} · ${b.error.mensaje}` : b.error.mensaje,
      desde: b.error.ts,
      tono: "error",
      clase: "error",
    });
    return;
  }
  if (b.reintento) {
    fijar("reintentando", {
      verbo: `Reintento ${b.reintento.intento}${b.reintento.maximo ? ` de ${b.reintento.maximo}` : ""}`,
      detalle: b.reintento.motivo,
      desde: b.reintento.desde,
      hora: b.reintento.aLas,
      tono: "aviso",
      clase: "reintento",
      destino: { tipo: "paso", id: b.reintento.paso },
    });
    return;
  }
  const trabajando = b.ordenAgentes
    .map((id) => b.agentes[id])
    .filter(trabaja);
  if (trabajando.length && b.turnoActual) {
    // El que se movió último es el que se cuenta en la línea.
    const ultimo = trabajando.reduce((x, y) => ((y.actividad?.desde ?? y.inicio) >= (x.actividad?.desde ?? x.inicio) ? y : x));
    const act = ultimo.actividad;
    fijar("esperando_agentes", {
      verbo: `Esperando a ${trabajando.length} ${trabajando.length === 1 ? "agente" : "agentes"}`,
      desde: Math.min(...trabajando.map((a) => a.tramo ?? a.inicio)),
      tono: "normal",
      clase: "agentes",
      destino: { tipo: "agentes" },
      agente: act && (act.clase === "paso" || act.clase === "fondo") ? { tipo: ultimo.tipoAgente, verbo: act.verbo, objeto: act.objeto, clasePaso: act.clasePaso } : act ? { tipo: ultimo.tipoAgente, verbo: act.verbo === "Escribiendo la respuesta" ? "escribiendo" : act.verbo } : undefined,
    });
    return;
  }
  if (b.turnoActual) {
    const enCurso = buscarUltimo(b, c, c.idx.enCurso, (p) => !p.agente && p.especial !== "aviso" && p.especial !== "reintento");
    if (enCurso && enCurso.especial === "pensar") {
      fijar("pensando", { verbo: "Pensando", desde: enCurso.inicio, tono: "normal", clase: "pensando", destino: { tipo: "paso", id: enCurso.id } });
      return;
    }
    if (enCurso) {
      fijar("ejecutando", {
        verbo: gerundio(enCurso.clase),
        objeto: enCurso.objeto ?? (enCurso.clase === "mcp" || enCurso.clase === "otro" ? enCurso.herramienta : undefined),
        desde: enCurso.inicio,
        tono: "normal",
        clase: "paso",
        clasePaso: enCurso.clase,
        destino: { tipo: "paso", id: enCurso.id },
      });
      return;
    }
    let ultimoAbierto = -1;
    for (const i of c.idx.abiertos) if (i > ultimoAbierto) ultimoAbierto = i;
    const escribiendo = ultimoAbierto >= 0 ? b.elementos[ultimoAbierto] : undefined;
    if (escribiendo && escribiendo.tipo === "ia") {
      fijar("escribiendo", { verbo: "Escribiendo la respuesta", desde: escribiendo.ts, tono: "normal", clase: "escribiendo" });
      return;
    }
    fijar("pensando", { verbo: "Pensando", desde: b.ultimoAvance ?? b.turnoInicio ?? b.actualizada, tono: "normal", clase: "pensando" });
    return;
  }
  if (b.interrumpido !== undefined) {
    fijar("quieta", { verbo: "Interrumpido por ti", desde: b.interrumpido, tono: "quieta", clase: "interrumpido" });
    return;
  }
  // Quieta, pero con algo en segundo plano (`FUN-M-64`): es lo que espera.
  const fondo = textoTareasFondo(b.tareasFondo);
  const tardo = b.ultimoTurnoMs !== undefined ? `el último turno tardó ${duracion(b.ultimoTurnoMs)}` : undefined;
  fijar("quieta", {
    verbo: "Lista",
    detalle: fondo && tardo ? `${fondo} · ${tardo}` : (fondo ?? tardo),
    desde: b.ultimoTurnoFin ?? b.ultimoAvance ?? b.creada,
    tono: "quieta",
    clase: "quieta",
  });
}

// ── Rehacer una vista desde su registro ──────────────────────────────────────

/** Si Rust guarda el evento en el registro de la sesión (`se_registra`, `bash_teclas` y `modo_teclas` en `panel_claude`). */
function seRegistra(e: { tipo: string }): boolean {
  return e.tipo !== "ui_mod" && !e.tipo.startsWith("mods_pulsar_") && e.tipo !== "bash_teclas" && e.tipo !== "modo_teclas";
}

/** El evento como texto, con las claves ordenadas: el mismo evento da el mismo texto venga de donde venga. */
function claveDeEvento(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(claveDeEvento).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${claveDeEvento(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * El registro de una sesión más lo que llegó en vivo mientras se leía (`DEF-228`).
 * Rehacer la vista (al abrir una ventana propia, al volver de ella, al abrir una
 * sesión viva sin vista) pide el registro y espera; mientras tanto la sesión
 * sigue y sus eventos llegan en vivo. Rust escribe cada lote en el registro
 * antes de emitirlo, así que los primeros vivos pueden estar ya al final del
 * registro: esos se quitan (sin duplicar un texto) y los demás van después.
 * Antes se perdían: la vista quedaba con el registro solo, o con los vivos solos
 * (sin la conversación ni los subagentes anunciados antes).
 *
 * Al final del registro Rust agrega el nombre de la sesión (`titulo`), que no
 * es del registro: la coincidencia se busca con él y sin él.
 */
export function unirRegistroYVivos<E extends { tipo: string }>(registro: readonly E[], vivos: readonly E[]): E[] {
  if (vivos.length === 0) return registro.slice();
  const vivosRegistrables = vivos.filter(seRegistra).map(claveDeEvento);
  const cola = registro.slice(-(vivosRegistrables.length + 1)).map(claveDeEvento);
  const finales = [cola.length];
  if (registro.at(-1)?.tipo === "titulo") finales.push(cola.length - 1);
  let repetidos = 0;
  for (const fin of finales) {
    for (let n = Math.min(vivosRegistrables.length, fin); n > repetidos; n--) {
      let igual = true;
      for (let i = 0; i < n && igual; i++) igual = cola[fin - n + i] === vivosRegistrables[i];
      if (igual) {
        repetidos = n;
        break;
      }
    }
  }
  let quitar = repetidos;
  const nuevos = vivos.filter((e) => {
    if (quitar > 0 && seRegistra(e)) {
      quitar--;
      return false;
    }
    return true;
  });
  return [...registro, ...nuevos];
}

// ── Lo que se deriva de una vista (para la interfaz) ─────────────────────────

export type CambioDeNota = { ruta: string; agregadas: number; quitadas: number; pasos: IdPaso[] };

/** Las notas que la sesión modificó, con su balance (menú «Cambios n», § 4.4). */
export function cambiosDeSesion(vista: VistaSesion): CambioDeNota[] {
  const porRuta = new Map<string, CambioDeNota>();
  const pasos = todosLosPasos(vista.pasos)
    .filter((p) => (p.clase === "editar" || p.clase === "escribir") && p.estado === "ok")
    .sort((a, b) => a.inicio - b.inicio);
  for (const p of pasos) {
    const ruta = p.diferencia?.ruta ?? p.objeto;
    if (!ruta) continue;
    const c = porRuta.get(ruta) ?? { ruta, agregadas: 0, quitadas: 0, pasos: [] };
    c.agregadas += p.diferencia?.agregadas ?? 0;
    c.quitadas += p.diferencia?.quitadas ?? 0;
    c.pasos.push(p.id);
    porRuta.set(ruta, c);
  }
  return [...porRuta.values()];
}

/** El ítem del plan que se muestra en el chip de la línea de actividad. */
export function pasoDelPlan(plan: readonly ItemPlan[]): { indice: number; total: number; item?: ItemPlan; hechos: number } {
  const i = plan.findIndex((x) => x.estado === "en_curso");
  return { indice: i, total: plan.length, item: i >= 0 ? plan[i] : undefined, hechos: plan.filter((x) => x.estado === "hecho").length };
}

/**
 * La vista de un subagente para verlo en el área central (§ 4.11): sus eventos
 * (de su transcripción) reducidos como si fuera una sesión, con lo que la sesión
 * sabe de él. Si la transcripción no trae nada, se usa su conversación en vivo.
 */
export function vistaDeAgente(sesion: VistaSesion, agente: IdAgente, eventos: readonly EventoSesion[]): VistaSesion {
  const base = { ...vistaVacia(sesion.id, sesion.agentes[agente]?.inicio ?? sesion.creada), conectada: true };
  const propios = eventos
    .map((e) => {
      const copia = { ...e, sesion: sesion.id } as EventoSesion & { agente?: string };
      if (copia.agente === agente) delete copia.agente;
      return copia as EventoSesion;
    })
    .filter((e) => !("agente" in e) || !(e as { agente?: string }).agente);
  let v = reducirTodos(base, propios);
  const vivo = sesion.agentes[agente];
  if (v.elementos.length === 0 && vivo?.elementos?.length) {
    // Sin versiones: no son de estos rastros (`turnoIgual` compara paso por paso).
    v = { ...v, elementos: vivo.elementos, pasos: sesion.pasos, versionesRastro: undefined };
  }
  return v;
}

/** La clase de un paso para el ícono y el nodo (punto, rombo, cuadrado…). */
export function nodoDePaso(p: Paso): "punto" | "rombo" | "cuadrado" | "anillo" | "ambar" | "rojo" | "enlace" {
  if (p.especial === "aviso") return p.aviso?.estado === "no_visto" ? "ambar" : "enlace";
  if (p.especial === "reintento") return p.estado === "error" ? "rojo" : "ambar";
  if (p.cortado) return "ambar";
  if (p.estado === "en_curso") return "anillo";
  if (p.estado === "error") return "rojo";
  if (p.estado === "negado") return "ambar";
  if (p.clase === "editar" || p.clase === "escribir") return "rombo";
  if (p.clase === "ejecutar") return "cuadrado";
  return "punto";
}

export type { ClasePaso };
