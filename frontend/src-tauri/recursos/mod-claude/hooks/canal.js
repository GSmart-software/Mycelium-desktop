/**
 * El canal con Mycelium desde el lado del mod (`FUN-XL-06`): el contrato está en
 * `frontend/lib/ia/sesion/canal.ts`.
 *
 * - **Eventos**: una cola en orden y un solo `POST /eventos` a la vez, en lote.
 *   El texto en streaming se agrupa: un delta nuevo del mismo bloque se suma al
 *   que todavía no salió, así que no hay un POST por token. Si un envío falla se
 *   reintenta con espera creciente; los eventos no se pierden mientras quepan.
 * - **Órdenes**: un *long-poll* `GET /ordenes?espera=…`, que se vuelve a armar
 *   con un temporizador de `$.clock` (el trabajo que sobrevive a un hook va en
 *   temporizadores, no en el hook) hasta que el canal se cierra. Un hook que
 *   espera la respuesta de un permiso hace además sus propios `GET /ordenes`
 *   cortos (`esperarOrdenes`): puede haber dos pedidos de órdenes a la vez.
 * - **Respuestas**: `POST /respuestas`, con la misma cola de un envío a la vez.
 * - **El tablero en texto**: `GET /tablero` (`tablero`, `FUN-M-63`), solo al
 *   compactar o retomar la sesión.
 * - **El token**: el de `MYCELIUM_PANEL_TOKEN` es de arranque y se canjea una vez
 *   (`canjearToken`, `POST /canje`) por el de la sesión, que vive en memoria:
 *   aquí y en el `$.state` de la sesión, para que una recarga del mod siga con
 *   él (`DEF-233`, ver `canalGuardado` en el adaptador). Nunca en el entorno:
 *   todo lo que Claude Code lanza lo hereda.
 *
 * Todo pasa por `$.http.fetch` (el módulo no tiene red propia).
 */

/** Espera entre lotes: agrupa el texto en streaming. */
const AGRUPAR_MS = 80;
/** Lo que pide de espera cada long-poll de fondo (el servidor corta en `ESPERA_MAX_MS`, 25 s). */
const ESPERA_ORDENES_MS = 25_000;
/** Tope de eventos por POST. */
const TOPE_LOTE = 200;
/** Tope de la cola: si Mycelium no responde por mucho tiempo se descarta lo más viejo. */
const TOPE_COLA = 20_000;
/** Esperas tras un envío fallido. */
const ESPERAS_REINTENTO = [250, 500, 1000, 2000, 5000];
/** Fallos seguidos a partir de los cuales el canal se considera caído. */
const FALLOS_CAIDO = 3;

/**
 * Canjea el token de arranque por el de la sesión (`POST /canje`, una sola vez:
 * Mycelium lo invalida al canjearlo). Resuelve el token nuevo, o `null` si no
 * se pudo (Mycelium no lo reconoce, o no responde).
 */
export async function canjearToken($, url, arranque) {
  try {
    const r = await $.http.fetch(`${url.replace(/\/+$/, "")}/canje`, {
      method: "POST",
      headers: { Authorization: `Bearer ${arranque}` },
    });
    if (r.status !== 200) return null;
    const token = JSON.parse(r.text ?? "")?.token;
    return typeof token === "string" && /^[0-9a-f]{64}$/i.test(token) ? token : null;
  } catch {
    return null;
  }
}

export function crearCanal($, { url, token, sesion }, alRecibirOrden) {
  const base = url.replace(/\/+$/, "");
  const cabeceras = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  /** Eventos sin enviar, en orden. */
  let cola = [];
  /** Respuestas a órdenes sin enviar. */
  let respuestas = [];
  let enviando = false;
  let programado = null;
  let fallos = 0;
  let abierto = true;
  let sondeando = false;
  /** Cuando se pide vaciar la cola, se resuelven al quedar vacía. */
  let esperandoVacia = [];

  /** Agrega un evento; `sesion` y `ts` los pone el canal si faltan. */
  function emitir(evento) {
    if (!abierto) return;
    const ev = { sesion, ts: Date.now(), ...evento };
    const ultimo = cola[cola.length - 1];
    // El texto en streaming: se suma al delta del mismo bloque que todavía no salió.
    if (
      ev.tipo === "texto" && ultimo && ultimo.tipo === "texto" && !ultimo.fin &&
      ultimo.bloque === ev.bloque && ultimo.turno === ev.turno && ultimo.agente === ev.agente
    ) {
      ultimo.delta += ev.delta;
      if (ev.fin) ultimo.fin = true;
    } else {
      cola.push(ev);
      if (cola.length > TOPE_COLA) cola.splice(0, cola.length - TOPE_COLA);
    }
    programar(AGRUPAR_MS);
  }

  function responder(respuesta) {
    if (!abierto) return;
    respuestas.push(respuesta);
    programar(0);
  }

  function programar(ms) {
    if (enviando || programado) return;
    programado = $.clock.after(ms, () => {
      programado = null;
      void enviar();
    });
  }

  async function post(ruta, cuerpo) {
    const r = await $.http.fetch(`${base}${ruta}`, { method: "POST", headers: cabeceras, body: JSON.stringify(cuerpo) });
    if (r.status === 401) {
      // Token inválido: Mycelium cerró la sesión. No se insiste.
      cerrar();
      throw new Error("401");
    }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  }

  async function enviar() {
    if (enviando) return;
    if (cola.length === 0 && respuestas.length === 0) {
      avisarVacia();
      return;
    }
    enviando = true;
    let ok = true;
    try {
      // El lote sale de la cola antes de enviarse: un delta de texto que llega
      // mientras el POST viaja no se suma a un evento que ya se serializó.
      if (cola.length > 0) {
        const lote = cola.splice(0, TOPE_LOTE);
        try {
          await post("/eventos", lote);
        } catch (err) {
          cola = lote.concat(cola);
          throw err;
        }
      }
      if (respuestas.length > 0) {
        const lote = respuestas.splice(0);
        try {
          await post("/respuestas", lote);
        } catch (err) {
          respuestas = lote.concat(respuestas);
          throw err;
        }
      }
      fallos = 0;
    } catch {
      ok = false;
      fallos++;
    } finally {
      enviando = false;
    }
    if (!abierto) return;
    if (cola.length > 0 || respuestas.length > 0) {
      programar(ok ? 0 : ESPERAS_REINTENTO[Math.min(fallos - 1, ESPERAS_REINTENTO.length - 1)]);
    } else {
      avisarVacia();
    }
  }

  function avisarVacia() {
    const esperando = esperandoVacia;
    esperandoVacia = [];
    for (const r of esperando) r();
  }

  /** Espera a que la cola salga (o a que pase `ms`). Para `session.end`. */
  function vaciar(ms) {
    if (cola.length === 0 && respuestas.length === 0 && !enviando) return Promise.resolve();
    return new Promise((resolve) => {
      let hecho = false;
      const fin = () => {
        if (hecho) return;
        hecho = true;
        resolve();
      };
      esperandoVacia.push(fin);
      $.clock.after(ms, fin);
      if (programado) {
        programado.cancel();
        programado = null;
      }
      void enviar();
    });
  }

  function urlOrdenes(espera) {
    return `${base}/ordenes?espera=${espera}`;
  }

  /**
   * Reparte lo que trajo un `GET /ordenes`. Resuelve `true` si el servidor
   * contestó (con órdenes o sin ellas).
   */
  function pedirOrdenes(peticion) {
    if (!abierto) return Promise.resolve(false);
    return peticion
      .then((r) => {
        if (r.status === 401) {
          cerrar();
          return false;
        }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        fallos = 0;
        let ordenes = [];
        try {
          ordenes = r.text ? JSON.parse(r.text) : [];
        } catch {
          ordenes = [];
        }
        if (!Array.isArray(ordenes)) ordenes = [];
        for (const orden of ordenes) {
          // Cada orden corre por su cuenta: una que espera (enviar_ahora) no
          // frena la respuesta de un permiso.
          void Promise.resolve()
            .then(() => alRecibirOrden(orden))
            .then(
              (res) => responder({ orden_id: orden.id, ok: res?.ok !== false, ...(res?.error ? { error: res.error } : {}) }),
              (err) => responder({ orden_id: orden.id, ok: false, error: String(err?.message ?? err) }),
            );
        }
        return true;
      })
      .catch(() => {
        fallos++;
        return false;
      });
  }

  /** El bucle de órdenes de fondo: un long-poll por vez, rearmado con un temporizador. */
  function sondearOrdenes() {
    if (!abierto || sondeando) return;
    sondeando = true;
    void pedirOrdenes($.http.fetch(urlOrdenes(ESPERA_ORDENES_MS), { method: "GET", headers: cabeceras })).then((ok) => {
      sondeando = false;
      const espera = ok ? 0 : ESPERAS_REINTENTO[Math.min(Math.max(fallos, 1) - 1, ESPERAS_REINTENTO.length - 1)];
      if (abierto) $.clock.after(espera, sondearOrdenes);
    });
  }

  function cerrar() {
    abierto = false;
    if (programado) {
      programado.cancel();
      programado = null;
    }
    avisarVacia();
  }

  /**
   * El tablero de la sesión en texto (`GET /tablero`, `FUN-M-63`), o `null` si
   * no hay o no se pudo pedir en `ms`.
   */
  async function tablero(ms) {
    if (!abierto) return null;
    try {
      const r = await $.http.fetch(`${base}/tablero`, { method: "GET", headers: cabeceras, timeoutMs: ms });
      if (r.status !== 200) return null;
      const texto = JSON.parse(r.text ?? "")?.texto;
      return typeof texto === "string" && texto.trim() ? texto : null;
    } catch {
      return null;
    }
  }

  return {
    emitir,
    responder,
    vaciar,
    tablero,
    arrancarOrdenes: () => $.clock.after(0, sondearOrdenes),
    pedirOrdenes,
    urlOrdenes,
    cabeceras,
    cerrar,
    abierto: () => abierto,
    /** El canal no responde (varios fallos seguidos) o Mycelium lo cerró. */
    caido: () => !abierto || fallos >= FALLOS_CAIDO,
  };
}

/**
 * Espera órdenes desde un hook (el de un permiso) con el `$` del hook: el tiempo
 * de una llamada a `$` no cuenta contra el presupuesto del hook (10 s), y una
 * espera propia sí. Resuelve `true` si el servidor contestó.
 */
export function esperarOrdenes($, canal, espera) {
  if (!canal.abierto()) return Promise.resolve(false);
  return canal.pedirOrdenes($.http.fetch(canal.urlOrdenes(espera), { method: "GET", headers: canal.cabeceras }));
}
