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
 * elementos que no se tocaron conservan su identidad, para que React no los
 * vuelva a dibujar). Un evento de otra sesión devuelve la misma vista.
 *
 * Además de los eventos del protocolo, entiende dos **eventos locales**
 * (`EventoLocal`) que aplica el store cuando la pestaña hace algo que el
 * adaptador no anuncia: avisar sin interrumpir y «Enviar ahora». No pasan por el
 * registro de Rust; al redibujar desde él se pierden y está bien: son ayudas
 * para leer el turno en curso.
 */
import type { ClasePaso, EventoSesion, IdAgente, IdPaso, IdTurno, ItemPlan } from "./protocolo";
import type { Actividad, Elemento, FilaMod, Paso, PanelMod, VistaAgente, VistaMods, VistaSesion } from "./modelo";
import { modsVacios, vistaVacia } from "./modelo";
import { duracion, fechaLocal, gerundio, nombreVentana } from "./formato";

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
  | { tipo: "local_relanzada"; sesion: string; ts: number };

export type EventoReductor = EventoSesion | EventoLocal;

type Borrador = VistaSesion;

function clonar(v: VistaSesion): Borrador {
  return {
    ...v,
    elementos: v.elementos.slice(),
    pasos: { ...v.pasos },
    agentes: { ...v.agentes },
    ordenAgentes: v.ordenAgentes.slice(),
    permisosPendientes: v.permisosPendientes.slice(),
  };
}

/** Los eventos que solo informan y no son «algo que pasó en el turno». */
const INFORMATIVOS = new Set(["consumo", "comandos", "modelo", "titulo", "hola", "aviso_visto", "ui_mod"]);

export function reducir(vista: VistaSesion, evento: EventoReductor): VistaSesion {
  if (evento.sesion !== vista.id) return vista;
  // Lo que dibujan los otros mods va aparte (`reducirMods`): no toca la sesión.
  if (evento.tipo === "ui_mod") return vista;
  const b = clonar(vista);
  b.actualizada = evento.ts;
  const agente = "agente" in evento ? (evento.agente ?? undefined) : undefined;

  // La espera en la terminal termina en cuanto la sesión hace otra cosa.
  if (b.esperaTerminal && !INFORMATIVOS.has(evento.tipo) && evento.tipo !== "espera_terminal" && !agente) {
    b.esperaTerminal = undefined;
    resolverSistemas(b, "terminal");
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
        b.elementos.push({
          tipo: "marca",
          id: `modelo:${evento.ts}:${b.elementos.length}`,
          texto: `Modelo cambiado a ${nombre} · /model`,
          ts: evento.ts,
          clase: "modelo",
        });
      }
      break;
    }

    case "comandos":
      b.comandos = evento.comandos;
      break;

    case "mensaje_usuario": {
      const dia = fechaLocal(evento.ts);
      if (b.ultimoDia !== dia) {
        b.ultimoDia = dia;
        b.elementos.push({ tipo: "marca", id: `dia:${dia}:${b.elementos.length}`, texto: dia, ts: evento.ts, clase: "dia" });
      }
      b.elementos.push({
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

    case "turno_inicio":
      if (agente) {
        tocarAgente(b, agente, evento.ts);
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
        const a = tocarAgente(b, agente, evento.ts);
        a.actividad = { verbo: "Pensando", desde: evento.ts, tono: "normal", clase: "pensando", pasos: a.pasos };
        break;
      }
      asegurarTurno(b, evento.turno, evento.ts);
      cerrarReintento(b, evento.ts);
      const abierto = Object.values(b.pasos).find(
        (p) => p.especial === "pensar" && p.estado === "en_curso" && !p.agente,
      );
      if (!abierto) {
        const id = `pensar:${evento.turno}:${evento.ts}`;
        b.pasos[id] = { id, turno: evento.turno, herramienta: "", clase: "otro", inicio: evento.ts, estado: "en_curso", especial: "pensar" };
        agregarPaso(b.elementos, evento.turno, id);
      }
      b.ultimoAvance = evento.ts;
      break;
    }

    case "texto": {
      if (agente) {
        const a = tocarAgente(b, agente, evento.ts);
        a.elementos = escribirTexto(a.elementos ?? [], evento.turno, evento.bloque, evento.delta, evento.fin, evento.ts, agente, `${agente}:`);
        a.actividad = evento.fin
          ? { verbo: "Pensando", desde: evento.ts, tono: "normal", clase: "pensando", pasos: a.pasos }
          : a.actividad?.clase === "escribiendo"
            ? a.actividad
            : { verbo: "Escribiendo la respuesta", desde: evento.ts, tono: "normal", clase: "escribiendo", pasos: a.pasos };
        break;
      }
      asegurarTurno(b, evento.turno, evento.ts);
      cerrarPensar(b, evento.ts);
      cerrarReintento(b, evento.ts);
      b.elementos = escribirTexto(b.elementos, evento.turno, evento.bloque, evento.delta, evento.fin, evento.ts, undefined, "");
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
        const a = tocarAgente(b, agente, evento.ts);
        b.pasos[paso.id] = paso;
        a.pasos += 1;
        a.elementos = agregarPaso((a.elementos ?? []).slice(), evento.turno, paso.id);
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
      cerrarPensar(b, evento.ts);
      cerrarReintento(b, evento.ts);
      cerrarTextosAbiertos(b);
      // Un paso que ya existía (el adaptador lo repite) se actualiza sin duplicarlo en el rastro.
      const previo = b.pasos[paso.id];
      b.pasos[paso.id] = previo ? { ...previo, ...paso, agentes: previo.agentes, plan: previo.plan } : paso;
      if (!previo) agregarPaso(b.elementos, evento.turno, paso.id);
      break;
    }

    case "paso_fin": {
      const previo = b.pasos[evento.paso];
      if (!previo) break; // sin inicio no se sabe qué fue: se ignora
      const actualizado: Paso = {
        ...previo,
        fin: evento.ts,
        estado: evento.negado ? "negado" : evento.ok ? "ok" : "error",
        resumen: evento.resumen ?? previo.resumen,
        salida: evento.salida ?? previo.salida,
        diferencia: evento.diferencia ?? previo.diferencia,
      };
      b.pasos[evento.paso] = actualizado;
      const ag = agente ?? previo.agente;
      if (ag) {
        const a = tocarAgente(b, ag, evento.ts);
        if (a.estado === "trabajando" || a.estado === "esperando_permiso") {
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
      const yaHabia = Object.values(b.pasos).some((p) => p.plan);
      const info = { total: evento.items.length, posicion, primero: !yaHabia };
      // Si TodoWrite llegó como paso, el plan se le cuelga; si no, un paso propio.
      const candidato = buscarUltimo(b, (p) => p.clase === "plan" && p.turno === evento.turno && !p.plan && !p.agente);
      if (candidato) {
        b.pasos[candidato.id] = { ...candidato, plan: info };
      } else {
        const id = `plan:${evento.turno}:${evento.ts}`;
        b.pasos[id] = {
          id,
          turno: evento.turno,
          herramienta: "TodoWrite",
          clase: "plan",
          inicio: evento.ts,
          fin: evento.ts,
          estado: "ok",
          especial: "plan",
          plan: info,
        };
        cerrarPensar(b, evento.ts);
        agregarPaso(b.elementos, evento.turno, id);
      }
      b.ultimoAvance = evento.ts;
      break;
    }

    case "permiso_pedido": {
      asegurarTurno(b, evento.turno, evento.ts);
      cerrarPensar(b, evento.ts);
      cerrarTextosAbiertos(b);
      if (!b.permisosPendientes.includes(evento.permiso)) b.permisosPendientes.push(evento.permiso);
      if (!b.elementos.some((e) => e.tipo === "permiso" && e.id === evento.permiso)) {
        b.elementos.push({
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
        const a = tocarAgente(b, agente, evento.ts);
        a.estado = "esperando_permiso";
      }
      break;
    }

    case "permiso_resuelto": {
      b.permisosPendientes = b.permisosPendientes.filter((p) => p !== evento.permiso);
      let delAgente: IdAgente | undefined;
      b.elementos = b.elementos.map((e) => {
        if (e.tipo !== "permiso" || e.id !== evento.permiso) return e;
        delAgente = e.agente;
        return {
          ...e,
          estado: evento.decision === "permitir" ? "permitido" : "negado",
          por: evento.por,
          resuelto: evento.ts,
        };
      });
      if (delAgente && b.agentes[delAgente]?.estado === "esperando_permiso") {
        const a = tocarAgente(b, delAgente, evento.ts);
        const otro = b.elementos.some((e) => e.tipo === "permiso" && e.agente === delAgente && e.estado === "pendiente");
        if (!otro) a.estado = "trabajando";
      }
      b.ultimoAvance = evento.ts;
      break;
    }

    case "espera_terminal":
      b.esperaTerminal = { desde: evento.ts, detalle: evento.detalle };
      cerrarTextosAbiertos(b);
      b.elementos.push({
        tipo: "sistema",
        id: `terminal:${evento.ts}:${b.elementos.length}`,
        nivel: "aviso",
        clase: "terminal",
        texto:
          evento.detalle ??
          "Es una pregunta que esta pestaña todavía no sabe mostrar. Respóndela en la terminal y vuelve: la sesión sigue aquí.",
        ts: evento.ts,
      });
      break;

    case "agente_inicio": {
      const previo = b.agentes[evento.agente];
      const a: VistaAgente = {
        ...(previo ?? { id: evento.agente, pasos: 0 }),
        id: evento.agente,
        tipoAgente: evento.tipo_agente,
        tarea: evento.tarea,
        estado: "trabajando",
        inicio: previo?.inicio ?? evento.ts,
        padrePaso: evento.padre_paso,
        transcripcion: evento.transcripcion ?? previo?.transcripcion,
        turno: previo?.turno ?? b.turnoActual,
        actividad: previo?.actividad ?? { verbo: "Pensando", desde: evento.ts, tono: "normal", clase: "pensando", pasos: 0 },
      };
      b.agentes[evento.agente] = a;
      if (!b.ordenAgentes.includes(evento.agente)) b.ordenAgentes.push(evento.agente);
      if (evento.padre_paso && b.pasos[evento.padre_paso]) {
        const p = b.pasos[evento.padre_paso];
        const lista = p.agentes ?? [];
        if (!lista.includes(evento.agente)) b.pasos[evento.padre_paso] = { ...p, agentes: [...lista, evento.agente] };
      }
      break;
    }

    case "agente_fin": {
      const a = tocarAgente(b, evento.agente, evento.ts);
      a.estado = evento.ok ? "terminado" : "error";
      a.fin = evento.ts;
      a.pasos = evento.pasos ?? a.pasos;
      a.duracionMs = evento.duracion_ms ?? evento.ts - a.inicio;
      a.actividad = {
        verbo: evento.ok ? "Terminó" : "Falló",
        detalle: evento.ok ? "su resultado volvió a la sesión" : undefined,
        desde: evento.ts,
        tono: evento.ok ? "quieta" : "error",
        clase: "terminado",
        pasos: a.pasos,
      };
      a.elementos = [
        ...(a.elementos ?? []),
        {
          tipo: "marca",
          id: `devolvio:${evento.agente}`,
          texto: `Devolvió el resultado a la sesión · ${a.pasos} pasos · ${duracion(a.duracionMs)}`,
          ts: evento.ts,
          clase: "devolvio",
        },
      ];
      b.ultimoAvance = evento.ts;
      break;
    }

    case "reintento": {
      const turno = b.turnoActual ?? "sin-turno";
      const id = b.reintento?.paso ?? `reintento:${turno}:${evento.ts}`;
      const texto = evento.motivo ?? "La API no respondió.";
      if (!b.pasos[id]) agregarPaso(b.elementos, turno, id);
      b.pasos[id] = {
        id,
        turno,
        herramienta: "",
        clase: "otro",
        inicio: b.pasos[id]?.inicio ?? evento.ts,
        estado: "en_curso",
        especial: "reintento",
        texto,
        resumen: `Reintento ${evento.intento}${evento.maximo ? ` de ${evento.maximo}` : ""}`,
      };
      b.reintento = { intento: evento.intento, maximo: evento.maximo, aLas: evento.a_las, motivo: evento.motivo, desde: evento.ts, paso: id };
      break;
    }

    case "error":
      b.error = { mensaje: evento.mensaje, codigo: evento.codigo, ts: evento.ts };
      cerrarReintento(b, evento.ts, true);
      b.elementos.push({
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
        b.elementos.push(sistemaLimite(evento.ventana, evento.vuelve, evento.ts, b.elementos.length));
      }
      break;

    case "consumo": {
      b.consumo = evento.consumo;
      const lleno = evento.consumo.limites.find((l) => l.usado >= 100);
      if (lleno && !b.limite) {
        b.limite = { ventana: lleno.ventana, vuelve: lleno.reinicia, ts: evento.ts };
        b.elementos.push(sistemaLimite(lleno.ventana, lleno.reinicia, evento.ts, b.elementos.length));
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
      for (const p of Object.values(b.pasos)) {
        if (p.agente || p.estado !== "en_curso") continue;
        if (p.especial === "pensar") b.pasos[p.id] = { ...p, estado: "ok", fin: evento.ts };
        else if (p.especial === "reintento") b.pasos[p.id] = { ...p, estado: "error", fin: evento.ts };
        else if (p.especial === "aviso") b.pasos[p.id] = { ...p, estado: "ok", aviso: p.aviso && { ...p.aviso, estado: "no_visto" } };
        else if (p.turno === evento.turno || interrumpido)
          b.pasos[p.id] = { ...p, estado: "error", fin: evento.ts, cortado: true, paraEnviar: interrumpido && b.paraEnviar };
      }
      cerrarTextosAbiertos(b);
      if (evento.motivo === "terminado") {
        b.elementos.push({ tipo: "marca", id: `fin:${evento.turno}`, texto: `Turno terminado · ${duracion(ms)}`, ts: evento.ts, clase: "fin" });
      } else if (interrumpido) {
        const enviar = b.paraEnviar === true;
        b.elementos.push({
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

    case "aviso_visto": {
      const p = Object.values(b.pasos).find((x) => x.aviso?.id === evento.aviso);
      if (p?.aviso) b.pasos[p.id] = { ...p, estado: "ok", fin: evento.ts, aviso: { ...p.aviso, estado: "visto" } };
      break;
    }

    case "chau":
      b.terminada = evento.ts;
      cerrarTextosAbiertos(b);
      for (const p of Object.values(b.pasos)) {
        if (p.estado === "en_curso") b.pasos[p.id] = { ...p, estado: "error", fin: evento.ts, cortado: true };
      }
      for (const id of b.ordenAgentes) {
        const a = b.agentes[id];
        if (a.estado === "trabajando" || a.estado === "esperando_permiso") b.agentes[id] = { ...a, estado: "error", fin: evento.ts };
      }
      b.permisosPendientes = [];
      b.elementos = b.elementos.map((e) => (e.tipo === "permiso" && e.estado === "pendiente" ? { ...e, estado: "negado", resuelto: evento.ts } : e));
      b.turnoActual = undefined;
      b.esperaTerminal = undefined;
      b.reintento = undefined;
      b.elementos.push({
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
      b.pasos[id] = {
        id,
        turno,
        herramienta: "",
        clase: "otro",
        inicio: evento.ts,
        estado: "en_curso",
        especial: "aviso",
        texto: evento.texto,
        aviso: { id: evento.aviso, estado: "pendiente" },
      };
      agregarPaso(b.elementos, turno, id);
      break;
    }

    case "local_enviar_ahora":
      b.paraEnviar = true;
      break;

    case "local_relanzada":
      b.terminada = undefined;
      b.conectada = false;
      b.actividad = { verbo: "Conectando", desde: evento.ts, tono: "quieta", clase: "conectando" };
      break;

    default:
      // Un evento que esta pestaña no conoce (un adaptador más nuevo): se ignora.
      return { ...vista, actualizada: (evento as { ts: number }).ts };
  }

  recalcular(b);
  return b;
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

/** Aplica una lista de eventos en orden. */
export function reducirTodos(vista: VistaSesion, eventos: readonly EventoReductor[]): VistaSesion {
  let v = vista;
  for (const e of eventos) v = reducir(v, e);
  return v;
}

// ── Ayudas del reductor ─────────────────────────────────────────────────────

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

/** El agente, copiado para modificarlo (lo crea si llegó un evento suyo antes de su inicio). */
function tocarAgente(b: Borrador, id: IdAgente, ts: number): VistaAgente {
  const previo = b.agentes[id];
  const a: VistaAgente = previo
    ? { ...previo }
    : { id, tipoAgente: "Subagente", tarea: "", estado: "trabajando", inicio: ts, pasos: 0, turno: b.turnoActual };
  b.agentes[id] = a;
  if (!b.ordenAgentes.includes(id)) b.ordenAgentes.push(id);
  return a;
}

/** Agrega un paso al rastro del final, o abre uno nuevo si lo último no es un rastro de ese turno. */
function agregarPaso(lista: Elemento[], turno: IdTurno, paso: IdPaso): Elemento[] {
  const ultimo = lista[lista.length - 1];
  if (ultimo?.tipo === "pasos" && ultimo.turno === turno) {
    lista[lista.length - 1] = { ...ultimo, pasos: [...ultimo.pasos, paso] };
  } else {
    lista.push({ tipo: "pasos", id: `r:${paso}`, turno, pasos: [paso] });
  }
  return lista;
}

/** Suma un delta al globo de su bloque (o lo crea). */
function escribirTexto(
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

function cerrarPensar(b: Borrador, ts: number) {
  for (const p of Object.values(b.pasos)) {
    if (p.especial === "pensar" && p.estado === "en_curso" && !p.agente) b.pasos[p.id] = { ...p, estado: "ok", fin: ts };
  }
}

function cerrarReintento(b: Borrador, ts: number, fallo = false) {
  if (!b.reintento) return;
  const p = b.pasos[b.reintento.paso];
  if (p) b.pasos[p.id] = { ...p, estado: fallo ? "error" : "ok", fin: ts };
  b.reintento = undefined;
}

/** Un globo sin `fin` se da por completo cuando la IA pasa a otra cosa. */
function cerrarTextosAbiertos(b: Borrador) {
  if (!b.elementos.some((e) => e.tipo === "ia" && !e.completo)) return;
  b.elementos = b.elementos.map((e) => (e.tipo === "ia" && !e.completo ? { ...e, completo: true } : e));
}

function resolverSistemas(b: Borrador, clase: "terminal") {
  b.elementos = b.elementos.map((e) => (e.tipo === "sistema" && e.clase === clase && !e.resuelto ? { ...e, resuelto: true } : e));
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

function buscarUltimo(b: Borrador, cond: (p: Paso) => boolean): Paso | undefined {
  let mejor: Paso | undefined;
  for (const p of Object.values(b.pasos)) if (cond(p) && (!mejor || p.inicio >= mejor.inicio)) mejor = p;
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
function recalcular(b: Borrador) {
  const fijar = (estado: VistaSesion["estado"], a: Actividad) => {
    b.estado = estado;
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
    const el = b.elementos.find((e) => e.tipo === "permiso" && e.id === pendiente);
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
    .filter((a) => a.estado === "trabajando" || a.estado === "esperando_permiso");
  if (trabajando.length && b.turnoActual) {
    // El que se movió último es el que se cuenta en la línea.
    const ultimo = trabajando.reduce((x, y) => ((y.actividad?.desde ?? y.inicio) >= (x.actividad?.desde ?? x.inicio) ? y : x));
    const act = ultimo.actividad;
    fijar("esperando_agentes", {
      verbo: `Esperando a ${trabajando.length} ${trabajando.length === 1 ? "agente" : "agentes"}`,
      desde: Math.min(...trabajando.map((a) => a.inicio)),
      tono: "normal",
      clase: "agentes",
      destino: { tipo: "agentes" },
      agente: act && act.clase === "paso" ? { tipo: ultimo.tipoAgente, verbo: act.verbo, objeto: act.objeto, clasePaso: act.clasePaso } : act ? { tipo: ultimo.tipoAgente, verbo: act.verbo === "Escribiendo la respuesta" ? "escribiendo" : act.verbo } : undefined,
    });
    return;
  }
  if (b.turnoActual) {
    const enCurso = buscarUltimo(b, (p) => p.estado === "en_curso" && !p.agente && p.especial !== "aviso" && p.especial !== "reintento");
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
    const escribiendo = [...b.elementos].reverse().find((e) => e.tipo === "ia" && !e.completo);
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
  fijar("quieta", {
    verbo: "Lista",
    detalle: b.ultimoTurnoMs !== undefined ? `el último turno tardó ${duracion(b.ultimoTurnoMs)}` : undefined,
    desde: b.ultimoTurnoFin ?? b.ultimoAvance ?? b.creada,
    tono: "quieta",
    clase: "quieta",
  });
}

// ── Lo que se deriva de una vista (para la interfaz) ─────────────────────────

export type CambioDeNota = { ruta: string; agregadas: number; quitadas: number; pasos: IdPaso[] };

/** Las notas que la sesión modificó, con su balance (menú «Cambios n», § 4.4). */
export function cambiosDeSesion(vista: VistaSesion): CambioDeNota[] {
  const porRuta = new Map<string, CambioDeNota>();
  const pasos = Object.values(vista.pasos)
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

/** Los subagentes «trabajando primero» y los terminados recientes (§ 3.3). */
export function agentesOrdenados(vista: VistaSesion): { trabajando: VistaAgente[]; recientes: VistaAgente[]; anteriores: VistaAgente[] } {
  const todos = vista.ordenAgentes.map((id) => vista.agentes[id]).filter(Boolean);
  const trabajando = todos.filter((a) => a.estado === "trabajando" || a.estado === "esperando_permiso");
  const ultimos = new Set((vista.turnos ?? []).slice(-2));
  const terminados = todos.filter((a) => !trabajando.includes(a)).sort((a, b) => (b.fin ?? 0) - (a.fin ?? 0));
  const recientes = terminados.filter((a) => !a.turno || ultimos.has(a.turno)).slice(0, 5);
  const anteriores = terminados.filter((a) => !recientes.includes(a));
  return { trabajando, recientes, anteriores };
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
    v = { ...v, elementos: vivo.elementos, pasos: sesion.pasos };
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
