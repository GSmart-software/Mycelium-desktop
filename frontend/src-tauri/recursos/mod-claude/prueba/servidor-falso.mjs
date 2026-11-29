#!/usr/bin/env node
/**
 * Servidor falso del canal del panel de Claude (`FUN-XL-06`), para probar el mod
 * sin Mycelium. Implementa el contrato de `frontend/lib/ia/sesion/canal.ts`:
 *
 *   POST /canje        —                → { token } (con el de arranque, una vez)
 *   POST /eventos      EventoSesion[]   → 204 (los imprime y los guarda)
 *   GET  /ordenes      ?espera=<ms>     → OrdenSesion[] (long-poll, máx. 25 s)
 *   POST /respuestas   RespuestaOrden[] → 204
 *
 * Uso (desde esta carpeta o cualquier otra):
 *
 *   node servidor-falso.mjs [--puerto 0] [--token t] [--sesion uuid] [--vault ruta]
 *                           [--registro eventos.jsonl] [--ordenes ordenes.jsonl]
 *                           [--permisos permitir|negar|siempre|nada] [--silencio]
 *
 * Al arrancar imprime las variables de entorno para lanzar `claude` con el mod
 * (y las escribe en `<registro>.env` si hay `--registro`). Las órdenes se encolan:
 * - escribiendo una por línea en stdin, como JSON (`{"orden":"enviar","texto":"hola"}`;
 *   el `id` se agrega solo si falta), o con atajos: `enviar <texto>`, `interrumpir`,
 *   `ahora <texto>`, `avisar <texto>`, `permitir [id]`, `negar [id]`, `comando <nombre> [args]`,
 *   `comandos`, `consumo`;
 * - o agregando líneas al archivo de `--ordenes` (se vigila; cada línea nueva es una orden).
 *
 * El token de `--token` (o uno al azar) es el **de arranque**, como en Mycelium:
 * solo vale para un `POST /canje`, que devuelve el de la sesión; las demás rutas
 * solo aceptan ese. Cada 401 se anota con qué token trajo (de arranque, de sesión, otro o
 * ninguno; nunca la cabecera tal cual), para ver si algo
 * que no es el adaptador intentó entrar.
 *
 * `--permisos permitir|negar` responde solo cada `permiso_pedido` (tras 300 ms);
 * `--permisos siempre` contesta «Permitir siempre» si el pedido lo ofrece y niega si no.
 * Es una herramienta de prueba: no forma parte del bundle de la app.
 */
import { createServer } from "node:http";
import { appendFileSync, readFileSync, watchFile, writeFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const opcion = (nombre, porDefecto) => {
  const i = args.indexOf(`--${nombre}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : porDefecto;
};
const bandera = (nombre) => args.includes(`--${nombre}`);

const PUERTO = Number(opcion("puerto", "0"));
const ARRANQUE = opcion("token", randomBytes(32).toString("hex"));
/** El de la sesión, una vez canjeado el de arranque. */
let token = null;
const SESION = opcion("sesion", randomUUID());
const VAULT = opcion("vault", process.cwd());
const REGISTRO = opcion("registro", null);
const ARCHIVO_ORDENES = opcion("ordenes", null);
const PERMISOS = opcion("permisos", "nada");
const SILENCIO = bandera("silencio");
const ESPERA_MAX_MS = 25_000;

const ordenes = [];
/**
 * Qué token trajo un pedido rechazado, para el registro: nunca la cabecera tal
 * cual (lo que llega por la red no se escribe a disco).
 */
function queToken(cabecera) {
  if (!cabecera) return "ninguno";
  if (cabecera === `Bearer ${ARRANQUE}`) return "arranque";
  if (token !== null && cabecera === `Bearer ${token}`) return "sesion";
  return "otro";
}

/** Long-polls esperando órdenes. */
let esperando = [];
/** Permisos pedidos sin responder, en orden. */
const permisosPendientes = [];
let contador = 0;

function log(...partes) {
  process.stdout.write(`${new Date().toISOString().slice(11, 23)} ${partes.join(" ")}\n`);
}

function encolar(orden) {
  if (!orden.id) orden.id = `o${++contador}`;
  ordenes.push(orden);
  log("→ orden", JSON.stringify(orden));
  const ahora = esperando;
  esperando = [];
  for (const responder of ahora) responder();
}

function resumirEvento(ev) {
  const { sesion, ts, tipo, ...resto } = ev;
  let texto = JSON.stringify(resto);
  if (texto.length > 300) texto = `${texto.slice(0, 300)}…`;
  return `${tipo} ${texto}`;
}

function leerCuerpo(req) {
  return new Promise((resolve, reject) => {
    const partes = [];
    req.on("data", (p) => partes.push(p));
    req.on("end", () => resolve(Buffer.concat(partes).toString("utf8")));
    req.on("error", reject);
  });
}

const servidor = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const traido = req.headers.authorization ?? "";
  if (url.pathname === "/canje") {
    if (req.method === "POST" && token === null && traido === `Bearer ${ARRANQUE}`) {
      token = randomBytes(32).toString("hex");
      if (REGISTRO) appendFileSync(REGISTRO, `${JSON.stringify({ recibido: Date.now(), canje: true })}\n`);
      log("✓ canje del token de arranque");
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ token }));
      return;
    }
    res.writeHead(401).end();
    log("✗ 401 canje", req.method, JSON.stringify(traido.slice(0, 80)));
    if (REGISTRO) appendFileSync(REGISTRO, `${JSON.stringify({ recibido: Date.now(), rechazo: url.pathname, traido: queToken(traido) })}\n`);
    return;
  }
  if (token === null || traido !== `Bearer ${token}`) {
    res.writeHead(401).end();
    log("✗ 401", req.method, url.pathname, JSON.stringify(traido.slice(0, 80)));
    if (REGISTRO) appendFileSync(REGISTRO, `${JSON.stringify({ recibido: Date.now(), rechazo: url.pathname, traido: queToken(traido) })}\n`);
    return;
  }
  try {
    if (req.method === "POST" && url.pathname === "/eventos") {
      const eventos = JSON.parse(await leerCuerpo(req));
      res.writeHead(204).end();
      for (const ev of eventos) {
        if (REGISTRO) appendFileSync(REGISTRO, `${JSON.stringify({ recibido: Date.now(), ...ev })}\n`);
        if (!SILENCIO) log("←", resumirEvento(ev));
        if (ev.tipo === "permiso_pedido") {
          permisosPendientes.push(ev.permiso);
          if (PERMISOS === "permitir" || PERMISOS === "negar") {
            setTimeout(() => encolar({ orden: "responder_permiso", permiso: ev.permiso, decision: PERMISOS }), 300);
          } else if (PERMISOS === "siempre") {
            // «Permitir siempre» solo donde el adaptador lo ofrece; si no, se niega.
            const siempre = !!ev.pedido?.siempre;
            setTimeout(() => encolar({ orden: "responder_permiso", permiso: ev.permiso, decision: siempre ? "permitir" : "negar", ...(siempre ? { siempre: true } : {}) }), 300);
          }
        }
        if (ev.tipo === "permiso_resuelto") {
          const i = permisosPendientes.indexOf(ev.permiso);
          if (i >= 0) permisosPendientes.splice(i, 1);
        }
      }
      if (!SILENCIO) log(`  (lote de ${eventos.length})`);
      return;
    }
    if (req.method === "GET" && url.pathname === "/ordenes") {
      const pedida = Number(url.searchParams.get("espera") ?? 0);
      // Fuera de [0, ESPERA_MAX_MS] (o no numérica) se rechaza: el adaptador nunca
      // pide más que el tope, así que un valor así es un error del cliente.
      if (!(pedida >= 0 && pedida <= ESPERA_MAX_MS)) {
        res.writeHead(400).end();
        return;
      }
      const espera = pedida;
      const entregar = () => {
        const lote = ordenes.splice(0);
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(lote));
      };
      if (ordenes.length > 0 || espera === 0) return entregar();
      let hecho = false;
      const listo = () => {
        if (hecho) return;
        hecho = true;
        clearTimeout(temporizador);
        entregar();
      };
      const temporizador = setTimeout(() => {
        esperando = esperando.filter((r) => r !== listo);
        listo();
      }, espera);
      esperando.push(listo);
      req.on("close", () => {
        if (!hecho) {
          hecho = true;
          clearTimeout(temporizador);
          esperando = esperando.filter((r) => r !== listo);
        }
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/respuestas") {
      const respuestas = JSON.parse(await leerCuerpo(req));
      res.writeHead(204).end();
      for (const r of respuestas) {
        if (REGISTRO) appendFileSync(REGISTRO, `${JSON.stringify({ recibido: Date.now(), respuesta: r })}\n`);
        log("← respuesta", JSON.stringify(r));
      }
      return;
    }
    res.writeHead(404).end();
  } catch (err) {
    log("✗", err.message);
    if (!res.headersSent) res.writeHead(400).end();
  }
});

/** Una línea de stdin o del archivo de órdenes: JSON o un atajo. */
function interpretar(linea) {
  const t = linea.trim();
  if (!t) return;
  if (t.startsWith("{")) {
    try {
      return encolar(JSON.parse(t));
    } catch {
      return log("✗ JSON inválido:", t);
    }
  }
  const [cmd, ...resto] = t.split(" ");
  const texto = resto.join(" ");
  switch (cmd) {
    case "enviar":
      return encolar({ orden: "enviar", texto });
    case "interrumpir":
      return encolar({ orden: "interrumpir" });
    case "ahora":
      return encolar({ orden: "enviar_ahora", texto });
    case "avisar":
      return encolar({ orden: "avisar", aviso: `a${++contador}`, texto });
    case "permitir":
    case "negar":
    case "siempre": {
      const permiso = resto[0] ?? permisosPendientes[0];
      if (!permiso) return log("✗ no hay permisos pendientes");
      return encolar({ orden: "responder_permiso", permiso, decision: cmd === "negar" ? "negar" : "permitir", ...(cmd === "siempre" ? { siempre: true } : {}) });
    }
    case "comando":
      return encolar({ orden: "comando", nombre: resto[0], argumentos: resto.slice(1).join(" ") || undefined });
    case "comandos":
      return encolar({ orden: "pedir_comandos" });
    case "consumo":
      return encolar({ orden: "pedir_consumo" });
    default:
      return log("✗ no entiendo:", t);
  }
}

servidor.listen(PUERTO, "127.0.0.1", () => {
  const { port } = servidor.address();
  const entorno = {
    MYCELIUM_PANEL_URL: `http://127.0.0.1:${port}`,
    MYCELIUM_PANEL_TOKEN: ARRANQUE,
    MYCELIUM_PANEL_SESION: SESION,
    MYCELIUM_PANEL_VAULT: VAULT,
  };
  log("servidor falso del panel escuchando en", entorno.MYCELIUM_PANEL_URL);
  for (const [k, v] of Object.entries(entorno)) log(`  ${k}=${v}`);
  if (REGISTRO) {
    writeFileSync(`${REGISTRO}.env`, JSON.stringify(entorno, null, 2));
    // Crearlo si no existe, sin comprobar antes (`a` no trunca lo que ya hubiera).
    writeFileSync(REGISTRO, "", { flag: "a" });
  }
});

if (process.stdin.isTTY || !process.stdin.closed) {
  createInterface({ input: process.stdin }).on("line", interpretar);
}

if (ARCHIVO_ORDENES) {
  writeFileSync(ARCHIVO_ORDENES, "", { flag: "a" });
  let leidas = readFileSync(ARCHIVO_ORDENES, "utf8").split("\n").length - 1;
  watchFile(ARCHIVO_ORDENES, { interval: 200 }, () => {
    const lineas = readFileSync(ARCHIVO_ORDENES, "utf8").split("\n");
    const nuevas = lineas.slice(leidas, lineas.length - 1);
    leidas = lineas.length - 1;
    for (const l of nuevas) interpretar(l);
  });
}
