//! El canal HTTP local entre el mod de Claude Code y Mycelium (`FUN-XL-06`).
//! Contrato: `frontend/lib/ia/sesion/canal.ts`.
//!
//! Un servidor HTTP/1.1 **mínimo** sobre `tokio::net::TcpListener`, en
//! `127.0.0.1` y puerto efímero, uno para toda la app. No se agregó un
//! framework: son tres rutas con cuerpos JSON, y lo que hace falta de HTTP
//! (cabeceras, `Content-Length`, `chunked`, `Expect: 100-continue`,
//! conexiones persistentes) cabe en este archivo y se prueba entero.
//!
//! | Ruta | Método | Cuerpo | Respuesta |
//! |---|---|---|---|
//! | `/canje` | POST | — | `{ "token": "<token de la sesión>" }` |
//! | `/eventos` | POST | `EventoSesion[]` | 204 |
//! | `/ordenes?espera=<ms>` | GET | — | `OrdenSesion[]` (long-poll, hasta [`ESPERA_MAX_MS`]) |
//! | `/respuestas` | POST | `RespuestaOrden[]` | 204 |
//! | `/tablero` | GET | — | `{ "texto": string \| null }`: el tablero en texto, para devolvérselo a Claude al compactar o retomar (`FUN-M-63`) |
//!
//! Cada pedido lleva `Authorization: Bearer <token>`; el token identifica la
//! sesión. Sin token válido: 401 y se cierra la conexión, sin leer el cuerpo.
//!
//! ## Dos tokens: el de arranque y el de la sesión
//!
//! El proceso de Claude Code recibe en su entorno un **token de arranque**, y
//! todo lo que ese proceso lanza después hereda su entorno. Por eso el de
//! arranque sirve para una sola cosa, una sola vez: `POST /canje`, que lo
//! invalida y devuelve el **token de la sesión**. Ese solo viaja en la
//! respuesta y vive en la memoria del adaptador, que además quita la variable
//! del entorno de Claude Code. Las demás rutas solo aceptan el de la sesión, y
//! `/canje` solo el de arranque: un segundo canje es un 401.
//!
//! El servidor atiende a lo sumo [`TOPE_CONEXIONES`] conexiones a la vez, y una
//! conexión nueva tiene [`ESPERA_PRIMER_PEDIDO`] para mandar su primer pedido.
//!
//! ## Un mod que se calla
//!
//! Un mod conectado siempre tiene un `GET /ordenes` abierto (el long-poll de
//! fondo, que rearma apenas vuelve). Si una sesión ya canjeada pasa
//! [`SILENCIO_MAX`] sin ninguno abierto y sin pedir nada, el mod dejó de hablar
//! (Claude Code lo recargó y la copia nueva no pudo conectarse, `DEF-233`; o se
//! colgó): [`vigilar`] se lo dice al [`Emisor`] (`conexion(sesion, false)`), una
//! vez, y el panel lo muestra en vez de quedarse mudo. Si después vuelve a
//! pedir algo, `conexion(sesion, true)`.
//!
//! Este módulo **no sabe nada de Tauri**: lo que se hace con los eventos y las
//! respuestas lo decide un [`Emisor`]. Así se prueba con un emisor de mentira y
//! un cliente TCP de verdad.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value;
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::sync::{Notify, Semaphore};

/// `ESPERA_MAX_MS` de `canal.ts`: el long-poll más largo que se concede.
pub const ESPERA_MAX_MS: u64 = 25_000;
/// `TOPE_CUERPO` de `canal.ts`: 4 MiB.
pub const TOPE_CUERPO: usize = 4 * 1024 * 1024;
/// Tope de la línea de pedido más las cabeceras. Un pedido del mod ocupa unos
/// cientos de bytes; esto solo evita que un cliente sin `\r\n\r\n` llene la memoria.
const TOPE_CABECERA: usize = 16 * 1024;
/// Cuánto se espera el próximo pedido de una conexión persistente.
const ESPERA_INACTIVA: Duration = Duration::from_secs(60);
/// Cuánto puede tardar en llegar un cuerpo ya anunciado.
const ESPERA_CUERPO: Duration = Duration::from_secs(30);
/// Cuánto tiene una conexión nueva para mandar su primer pedido.
const ESPERA_PRIMER_PEDIDO: Duration = Duration::from_secs(5);
/// Cuánto puede pasar una sesión canjeada sin ningún pedido abierto antes de
/// darla por desconectada (ver «Un mod que se calla»). El long-poll dura hasta
/// 25 s y se rearma enseguida; un minuto deja margen para un reintento.
pub const SILENCIO_MAX: Duration = Duration::from_secs(60);
/// Cada cuánto se mira si alguna sesión se calló.
const CADA_VIGILANCIA: Duration = Duration::from_secs(10);

/// Conexiones atendidas a la vez. Una sesión usa dos o tres (los eventos, el
/// long-poll de fondo y el de un permiso); las que pasan del tope se cierran.
pub const TOPE_CONEXIONES: usize = 64;

/// Lo que se hace con lo que llega del mod. La implementación de la app
/// (`super::EmisorTauri`) lo reemite a la ventana y lo anota en el registro.
pub trait Emisor: Send + Sync + 'static {
    fn eventos(&self, sesion: &str, eventos: Vec<Value>);
    fn respuestas(&self, sesion: &str, respuestas: Vec<Value>);
    /// El tablero de la sesión en texto (`FUN-M-63`), si hay. Por defecto, ninguno.
    fn contexto_tablero(&self, _sesion: &str) -> Option<String> {
        None
    }
    /// El mod de la sesión se calló (`false`) o volvió a hablar (`true`). Ver
    /// «Un mod que se calla». Por defecto, nada.
    fn conexion(&self, _sesion: &str, _conectado: bool) {}
}

/// Una sesión conectable: su token y su cola de órdenes.
struct Conexion {
    /// El de arranque hasta el canje; desde ahí, el de la sesión.
    token: [u8; 32],
    /// Si ya se canjeó el de arranque.
    canjeado: bool,
    cola: VecDeque<Value>,
    aviso: Arc<Notify>,
    /// El último pedido autorizado (su comienzo o, el de órdenes, su fin).
    contacto: tokio::time::Instant,
    /// Los `GET /ordenes` abiertos ahora.
    sondeos: usize,
    /// Si ya se avisó que se calló (hasta que vuelva a pedir algo).
    callada: bool,
}

impl Conexion {
    fn nueva(token: [u8; 32]) -> Self {
        Conexion {
            token,
            canjeado: false,
            cola: VecDeque::new(),
            aviso: Arc::new(Notify::new()),
            contacto: tokio::time::Instant::now(),
            sondeos: 0,
            callada: false,
        }
    }
}

/// Las sesiones que el servidor reconoce, por id. Es lo único que comparten el
/// servidor y los comandos (`claude_ordenar` encola, `/ordenes` desencola).
pub struct Canal {
    sesiones: Mutex<HashMap<String, Conexion>>,
    emisor: Box<dyn Emisor>,
}

impl Canal {
    pub fn nuevo(emisor: Box<dyn Emisor>) -> Self {
        Canal { sesiones: Mutex::new(HashMap::new()), emisor }
    }

    /// Da de alta la sesión y devuelve su **token de arranque** (64 caracteres
    /// hexadecimales), que solo sirve para un `POST /canje`. Si ya estaba, le
    /// da uno nuevo y vacía su cola.
    pub fn registrar(&self, sesion: &str) -> Result<String, String> {
        let token = token_nuevo()?;
        let conexion = Conexion::nueva(token);
        if let Some(vieja) = self.bloquear().insert(sesion.to_string(), conexion) {
            vieja.aviso.notify_waiters();
        }
        Ok(hex(&token))
    }

    /// Da de baja la sesión: su token deja de valer y un long-poll en curso
    /// vuelve enseguida, vacío.
    pub fn quitar(&self, sesion: &str) {
        if let Some(c) = self.bloquear().remove(sesion) {
            c.aviso.notify_waiters();
        }
    }

    /// Encola una orden para el próximo `/ordenes` de la sesión.
    pub fn encolar(&self, sesion: &str, orden: Value) -> Result<(), String> {
        let mut sesiones = self.bloquear();
        let c = sesiones.get_mut(sesion).ok_or("La sesión no está conectada a Mycelium.")?;
        c.cola.push_back(orden);
        // `notify_one` deja el permiso guardado si nadie espera todavía: una
        // orden encolada entre dos long-polls no se pierde.
        c.aviso.notify_one();
        Ok(())
    }

    /// La sesión dueña de `token`, que tiene que ser el **de la sesión** (ya
    /// canjeado). Compara en tiempo constante contra todos los tokens (no se
    /// corta en la primera diferencia ni en la primera coincidencia).
    pub fn autorizar(&self, token: &str) -> Option<String> {
        let pedido = desde_hex(token)?;
        let sesiones = self.bloquear();
        buscar(&sesiones, &pedido, true)
    }

    /// Canjea un token de arranque: lo invalida y devuelve `(sesión, token de
    /// la sesión)`. `None` si no es el de arranque de ninguna sesión (o si ya
    /// se canjeó).
    pub fn canjear(&self, token: &str) -> Option<(String, String)> {
        let pedido = desde_hex(token)?;
        let nuevo = token_nuevo().ok()?;
        let mut sesiones = self.bloquear();
        let id = buscar(&sesiones, &pedido, false)?;
        let c = sesiones.get_mut(&id)?;
        c.token = nuevo;
        c.canjeado = true;
        c.contacto = tokio::time::Instant::now();
        Some((id, hex(&nuevo)))
    }

    /// Anota un pedido autorizado de `sesion`. `true` si la sesión estaba dada
    /// por callada: volvió (y hay que decirlo).
    fn tocar(&self, sesion: &str) -> bool {
        let mut sesiones = self.bloquear();
        let Some(c) = sesiones.get_mut(sesion) else { return false };
        c.contacto = tokio::time::Instant::now();
        std::mem::replace(&mut c.callada, false)
    }

    /// Un `GET /ordenes` de `sesion` empieza (`true`) o termina (`false`).
    fn sondeo(&self, sesion: &str, empieza: bool) {
        let mut sesiones = self.bloquear();
        let Some(c) = sesiones.get_mut(sesion) else { return };
        if empieza {
            c.sondeos += 1;
        } else {
            c.sondeos = c.sondeos.saturating_sub(1);
            c.contacto = tokio::time::Instant::now();
        }
    }

    /// Las sesiones canjeadas que se callaron (sin pedidos abiertos ni nuevos
    /// desde hace más de `silencio`), cada una **una vez**: quedan marcadas
    /// hasta que vuelvan a pedir algo.
    pub fn calladas(&self, ahora: tokio::time::Instant, silencio: Duration) -> Vec<String> {
        let mut sesiones = self.bloquear();
        let mut calladas = Vec::new();
        for (id, c) in sesiones.iter_mut() {
            if c.canjeado && !c.callada && c.sondeos == 0 && ahora.saturating_duration_since(c.contacto) > silencio {
                c.callada = true;
                calladas.push(id.clone());
            }
        }
        calladas.sort();
        calladas
    }

    /// Saca las órdenes de la cola; si no hay, espera hasta `espera` a que
    /// llegue alguna. Vacío si no hubo o si la sesión se dio de baja.
    pub async fn esperar_ordenes(&self, sesion: &str, espera: Duration) -> Vec<Value> {
        let limite = tokio::time::Instant::now() + espera;
        loop {
            let aviso = {
                let mut sesiones = self.bloquear();
                let Some(c) = sesiones.get_mut(sesion) else { return Vec::new() };
                if !c.cola.is_empty() {
                    return c.cola.drain(..).collect();
                }
                c.aviso.clone()
            };
            let espera = aviso.notified();
            if tokio::time::timeout_at(limite, espera).await.is_err() {
                return Vec::new();
            }
            // Despertado: puede ser una orden, la baja de la sesión o un
            // permiso viejo. Se vuelve a mirar la cola.
        }
    }

    fn bloquear(&self) -> std::sync::MutexGuard<'_, HashMap<String, Conexion>> {
        // Un pánico con el candado tomado no deja el mapa a medias (cada
        // operación es una sola inserción o quita): se sigue con lo que hay.
        self.sesiones.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// La sesión cuyo token es `pedido` y está (o no) canjeado, mirando todas.
fn buscar(sesiones: &HashMap<String, Conexion>, pedido: &[u8; 32], canjeado: bool) -> Option<String> {
    let mut hallada = None;
    for (id, c) in sesiones.iter() {
        if iguales(&c.token, pedido) && c.canjeado == canjeado {
            hallada = Some(id.clone());
        }
    }
    hallada
}

fn token_nuevo() -> Result<[u8; 32], String> {
    let mut token = [0u8; 32];
    getrandom::fill(&mut token).map_err(|e| format!("No se pudo generar el token de la sesión: {e}"))?;
    Ok(token)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn desde_hex(s: &str) -> Option<[u8; 32]> {
    let s = s.as_bytes();
    if s.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, par) in s.chunks(2).enumerate() {
        let alto = (par[0] as char).to_digit(16)?;
        let bajo = (par[1] as char).to_digit(16)?;
        out[i] = (alto * 16 + bajo) as u8;
    }
    Some(out)
}

/// Comparación en tiempo constante de dos tokens.
fn iguales(a: &[u8; 32], b: &[u8; 32]) -> bool {
    let mut dif = 0u8;
    for i in 0..32 {
        dif |= a[i] ^ b[i];
    }
    dif == 0
}

// ── El servidor ─────────────────────────────────────────────────────────────

/// Mira cada [`CADA_VIGILANCIA`] si alguna sesión se calló y se lo dice al
/// emisor (ver «Un mod que se calla»). Para siempre, como el servidor.
pub async fn vigilar(canal: Arc<Canal>) {
    let mut reloj = tokio::time::interval(CADA_VIGILANCIA);
    reloj.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        reloj.tick().await;
        for sesion in canal.calladas(tokio::time::Instant::now(), SILENCIO_MAX) {
            canal.emisor.conexion(&sesion, false);
        }
    }
}

/// Acepta conexiones para siempre (un servidor por app). Cada conexión se
/// atiende en su tarea, hasta [`TOPE_CONEXIONES`] a la vez. Lanza también
/// la vigilancia de las sesiones que se callan ([`vigilar`]).
pub async fn servir(listener: TcpListener, canal: Arc<Canal>) {
    tokio::spawn(vigilar(canal.clone()));
    let cupo = Arc::new(Semaphore::new(TOPE_CONEXIONES));
    loop {
        let Ok((socket, origen)) = listener.accept().await else {
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        };
        // El socket escucha en 127.0.0.1, así que no debería llegar otra cosa;
        // se comprueba igual, por si algún día cambia la dirección.
        if !origen.ip().is_loopback() {
            continue;
        }
        // Sin cupo, la conexión se cierra enseguida (se suelta el socket).
        let Ok(lugar) = cupo.clone().try_acquire_owned() else { continue };
        let _ = socket.set_nodelay(true);
        let canal = canal.clone();
        tokio::spawn(async move {
            let (lectura, escritura) = socket.into_split();
            atender(BufReader::new(lectura), escritura, &canal).await;
            drop(lugar);
        });
    }
}

/// Un pedido ya leído hasta las cabeceras.
#[derive(Debug)]
pub struct Cabecera {
    pub metodo: String,
    pub ruta: String,
    pub consulta: String,
    pub version_10: bool,
    pub cabeceras: Vec<(String, String)>,
}

impl Cabecera {
    pub fn valor(&self, nombre: &str) -> Option<&str> {
        self.cabeceras.iter().find(|(n, _)| n.eq_ignore_ascii_case(nombre)).map(|(_, v)| v.as_str())
    }

    /// Si después de este pedido la conexión sigue abierta.
    fn persistente(&self) -> bool {
        match self.valor("connection").map(str::to_ascii_lowercase) {
            Some(c) if c.contains("close") => false,
            Some(c) if c.contains("keep-alive") => true,
            _ => !self.version_10,
        }
    }

    fn parametro(&self, nombre: &str) -> Option<&str> {
        self.consulta.split('&').find_map(|par| {
            let (k, v) = par.split_once('=').unwrap_or((par, ""));
            (k == nombre).then_some(v)
        })
    }
}

/// Por qué no se pudo leer un pedido.
#[derive(Debug, PartialEq)]
pub enum Fallo {
    /// El cliente cerró (o no mandó nada a tiempo): se cierra sin responder.
    Cerrada,
    /// Pedido mal formado o demasiado grande: se responde ese código y se cierra.
    Codigo(u16),
}

/// Lee la línea de pedido y las cabeceras (hasta la línea vacía).
pub async fn leer_cabecera<R: AsyncBufRead + Unpin>(r: &mut R) -> Result<Cabecera, Fallo> {
    let mut leidos = 0usize;
    let mut lineas: Vec<String> = Vec::new();
    loop {
        let mut linea = Vec::new();
        let resto = (TOPE_CABECERA - leidos) as u64;
        let n = (&mut *r).take(resto).read_until(b'\n', &mut linea).await.map_err(|_| Fallo::Cerrada)?;
        if n == 0 {
            // Fin del flujo: antes de empezar es un cierre normal; a mitad, un corte.
            return Err(if lineas.is_empty() { Fallo::Cerrada } else { Fallo::Codigo(400) });
        }
        leidos += n;
        if !linea.ends_with(b"\n") {
            // Se agotó el tope sin terminar la línea.
            return Err(Fallo::Codigo(431));
        }
        let texto = String::from_utf8(linea).map_err(|_| Fallo::Codigo(400))?;
        let texto = texto.trim_end_matches(['\r', '\n']);
        if texto.is_empty() {
            // Se toleran líneas vacías ANTES del pedido (RFC 9112 § 2.2).
            if lineas.is_empty() {
                continue;
            }
            break;
        }
        lineas.push(texto.to_string());
    }
    let mut partes = lineas[0].split(' ');
    let (Some(metodo), Some(objetivo), Some(version), None) = (partes.next(), partes.next(), partes.next(), partes.next())
    else {
        return Err(Fallo::Codigo(400));
    };
    let version_10 = match version {
        "HTTP/1.1" => false,
        "HTTP/1.0" => true,
        _ => return Err(Fallo::Codigo(505)),
    };
    let (ruta, consulta) = objetivo.split_once('?').unwrap_or((objetivo, ""));
    let mut cabeceras = Vec::new();
    for l in &lineas[1..] {
        // Sin plegado de líneas (obsoleto) ni cabeceras sin nombre.
        let Some((n, v)) = l.split_once(':') else { return Err(Fallo::Codigo(400)) };
        if n.is_empty() || n.contains([' ', '\t']) {
            return Err(Fallo::Codigo(400));
        }
        cabeceras.push((n.to_string(), v.trim().to_string()));
    }
    Ok(Cabecera {
        metodo: metodo.to_string(),
        ruta: ruta.to_string(),
        consulta: consulta.to_string(),
        version_10,
        cabeceras,
    })
}

/// Lee el cuerpo que anuncia la cabecera (`Content-Length` o `chunked`), con
/// tope. Sin ninguno de los dos, el cuerpo es vacío.
pub async fn leer_cuerpo<R: AsyncBufRead + Unpin>(r: &mut R, c: &Cabecera, tope: usize) -> Result<Vec<u8>, Fallo> {
    let te = c.valor("transfer-encoding").map(str::to_ascii_lowercase);
    if let Some(te) = te {
        // Con las dos, una petición ambigua (contrabando de pedidos): se rechaza.
        if c.valor("content-length").is_some() || te.trim() != "chunked" {
            return Err(Fallo::Codigo(400));
        }
        return leer_chunked(r, tope).await;
    }
    let Some(largo) = c.valor("content-length") else { return Ok(Vec::new()) };
    let largo: usize = largo.trim().parse().map_err(|_| Fallo::Codigo(400))?;
    if largo > tope {
        return Err(Fallo::Codigo(413));
    }
    let mut cuerpo = vec![0u8; largo];
    r.read_exact(&mut cuerpo).await.map_err(|_| Fallo::Cerrada)?;
    Ok(cuerpo)
}

async fn leer_chunked<R: AsyncBufRead + Unpin>(r: &mut R, tope: usize) -> Result<Vec<u8>, Fallo> {
    let mut cuerpo = Vec::new();
    loop {
        let linea = leer_linea_corta(r).await?;
        let tam = linea.split(';').next().unwrap_or("").trim();
        let tam = usize::from_str_radix(tam, 16).map_err(|_| Fallo::Codigo(400))?;
        if tam == 0 {
            // Los *trailers*, si hay, se descartan hasta la línea vacía.
            loop {
                if leer_linea_corta(r).await?.is_empty() {
                    return Ok(cuerpo);
                }
            }
        }
        if cuerpo.len().saturating_add(tam) > tope {
            return Err(Fallo::Codigo(413));
        }
        let desde = cuerpo.len();
        cuerpo.resize(desde + tam, 0);
        r.read_exact(&mut cuerpo[desde..]).await.map_err(|_| Fallo::Cerrada)?;
        if !leer_linea_corta(r).await?.is_empty() {
            return Err(Fallo::Codigo(400));
        }
    }
}

/// Una línea de control de `chunked` (tamaño, fin de trozo, trailer), sin el `\r\n`.
async fn leer_linea_corta<R: AsyncBufRead + Unpin>(r: &mut R) -> Result<String, Fallo> {
    let mut linea = Vec::new();
    let n = (&mut *r).take(4096).read_until(b'\n', &mut linea).await.map_err(|_| Fallo::Cerrada)?;
    if n == 0 {
        return Err(Fallo::Cerrada);
    }
    if !linea.ends_with(b"\n") {
        return Err(Fallo::Codigo(400));
    }
    let t = String::from_utf8(linea).map_err(|_| Fallo::Codigo(400))?;
    Ok(t.trim_end_matches(['\r', '\n']).to_string())
}

fn razon(codigo: u16) -> &'static str {
    match codigo {
        100 => "Continue",
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Content Too Large",
        431 => "Request Header Fields Too Large",
        505 => "HTTP Version Not Supported",
        _ => "Error",
    }
}

/// Escribe una respuesta completa. `cuerpo` es JSON (o nada).
pub async fn responder<W: AsyncWrite + Unpin>(w: &mut W, codigo: u16, cuerpo: Option<&[u8]>, cerrar: bool) -> std::io::Result<()> {
    let mut cab = format!("HTTP/1.1 {codigo} {}\r\n", razon(codigo));
    match cuerpo {
        Some(c) => cab.push_str(&format!("Content-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\n", c.len())),
        // 204 no lleva cuerpo ni `Content-Length`; los demás, `0`.
        None if codigo == 204 => {}
        None => cab.push_str("Content-Length: 0\r\n"),
    }
    cab.push_str("Cache-Control: no-store\r\n");
    if codigo == 401 {
        cab.push_str("WWW-Authenticate: Bearer\r\n");
    }
    if cerrar {
        cab.push_str("Connection: close\r\n");
    }
    cab.push_str("\r\n");
    w.write_all(cab.as_bytes()).await?;
    if let Some(c) = cuerpo {
        w.write_all(c).await?;
    }
    w.flush().await
}

/// Cierra el `GET /ordenes` abierto de una sesión al soltarse.
struct Sondeo<'a> {
    canal: &'a Canal,
    sesion: &'a str,
}

impl Drop for Sondeo<'_> {
    fn drop(&mut self) {
        self.canal.sondeo(self.sesion, false);
    }
}

/// Atiende una conexión: pedidos de a uno, mientras sea persistente.
pub async fn atender<R, W>(mut r: BufReader<R>, mut w: W, canal: &Canal)
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    // El primer pedido tiene poco tiempo; los siguientes de una conexión
    // persistente ya autorizada, el de siempre.
    let mut espera = ESPERA_PRIMER_PEDIDO;
    loop {
        let cab = match tokio::time::timeout(espera, leer_cabecera(&mut r)).await {
            Err(_) | Ok(Err(Fallo::Cerrada)) => return,
            Ok(Err(Fallo::Codigo(c))) => {
                let _ = responder(&mut w, c, None, true).await;
                return;
            }
            Ok(Ok(c)) => c,
        };
        let token = cab
            .valor("authorization")
            .and_then(|v| v.strip_prefix("Bearer ").or_else(|| v.strip_prefix("bearer ")))
            .map(str::trim);
        // El canje: solo POST, solo con el token de arranque, sin leer cuerpo, y
        // la conexión se cierra.
        if cab.ruta == "/canje" {
            let canje = if cab.metodo == "POST" { token.and_then(|t| canal.canjear(t)) } else { None };
            match canje {
                Some((_, nuevo)) => {
                    let cuerpo = serde_json::json!({ "token": nuevo }).to_string();
                    let _ = responder(&mut w, 200, Some(cuerpo.as_bytes()), true).await;
                }
                None => {
                    let _ = responder(&mut w, 401, None, true).await;
                }
            }
            return;
        }
        let Some(sesion) = token.and_then(|t| canal.autorizar(t)) else {
            // Sin leer el cuerpo: quien no tiene token no consigue que se
            // reserve memoria por él. Se cierra la conexión.
            let _ = responder(&mut w, 401, None, true).await;
            return;
        };
        espera = ESPERA_INACTIVA;
        if canal.tocar(&sesion) {
            canal.emisor.conexion(&sesion, true);
        }
        let persistente = cab.persistente();
        // `Expect: 100-continue` (curl lo manda con cuerpos de más de 1 KiB):
        // se contesta solo después de autorizar.
        if cab.valor("expect").is_some_and(|e| e.eq_ignore_ascii_case("100-continue")) {
            if w.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await.is_err() {
                return;
            }
        }
        let resultado = match (cab.metodo.as_str(), cab.ruta.as_str()) {
            ("POST", "/eventos") | ("POST", "/respuestas") => {
                match tokio::time::timeout(ESPERA_CUERPO, leer_cuerpo(&mut r, &cab, TOPE_CUERPO)).await {
                    Err(_) | Ok(Err(Fallo::Cerrada)) => return,
                    Ok(Err(Fallo::Codigo(c))) => {
                        let _ = responder(&mut w, c, None, true).await;
                        return;
                    }
                    Ok(Ok(cuerpo)) => match serde_json::from_slice::<Value>(&cuerpo) {
                        Ok(Value::Array(lista)) => {
                            if cab.ruta == "/eventos" {
                                canal.emisor.eventos(&sesion, lista);
                            } else {
                                canal.emisor.respuestas(&sesion, lista);
                            }
                            responder(&mut w, 204, None, !persistente).await
                        }
                        // El contrato es una lista; cualquier otra cosa es un error del mod.
                        _ => responder(&mut w, 400, Some(br#"{"error":"se esperaba una lista JSON"}"#), !persistente).await,
                    },
                }
            }
            ("GET", "/ordenes") => {
                let espera = cab
                    .parametro("espera")
                    .and_then(|e| e.parse::<u64>().ok())
                    .unwrap_or(0)
                    .min(ESPERA_MAX_MS);
                // Un GET con cuerpo es raro pero legal: se descarta.
                if leer_cuerpo(&mut r, &cab, TOPE_CUERPO).await.is_err() {
                    return;
                }
                // Abierto mientras espera: el mod está vivo (ver «Un mod que se
                // calla»). La guarda lo cierra también si la tarea se suelta.
                canal.sondeo(&sesion, true);
                let _guarda = Sondeo { canal, sesion: &sesion };
                let ordenes = canal.esperar_ordenes(&sesion, Duration::from_millis(espera)).await;
                let cuerpo = serde_json::to_vec(&ordenes).unwrap_or_else(|_| b"[]".to_vec());
                responder(&mut w, 200, Some(&cuerpo), !persistente).await
            }
            ("GET", "/tablero") => {
                if leer_cuerpo(&mut r, &cab, TOPE_CUERPO).await.is_err() {
                    return;
                }
                // Un archivo chico (la app lo recorta a unos 6 KB): se lee en el momento.
                let texto = canal.emisor.contexto_tablero(&sesion);
                let cuerpo = serde_json::json!({ "texto": texto }).to_string();
                responder(&mut w, 200, Some(cuerpo.as_bytes()), !persistente).await
            }
            (_, "/eventos" | "/respuestas" | "/ordenes" | "/tablero") => {
                let _ = responder(&mut w, 405, None, true).await;
                return;
            }
            _ => {
                let _ = responder(&mut w, 404, None, true).await;
                return;
            }
        };
        if resultado.is_err() || !persistente {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex as StdMutex;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    /// Un emisor que anota lo que recibe.
    #[derive(Default)]
    struct Anotador {
        eventos: StdMutex<Vec<(String, Vec<Value>)>>,
        respuestas: StdMutex<Vec<(String, Vec<Value>)>>,
        conexiones: StdMutex<Vec<(String, bool)>>,
    }
    struct EmisorDePrueba(Arc<Anotador>);
    impl Emisor for EmisorDePrueba {
        fn eventos(&self, sesion: &str, eventos: Vec<Value>) {
            self.0.eventos.lock().unwrap().push((sesion.to_string(), eventos));
        }
        fn respuestas(&self, sesion: &str, respuestas: Vec<Value>) {
            self.0.respuestas.lock().unwrap().push((sesion.to_string(), respuestas));
        }
        fn contexto_tablero(&self, sesion: &str) -> Option<String> {
            (sesion == "ses-1").then(|| format!("tablero de {sesion}"))
        }
        fn conexion(&self, sesion: &str, conectado: bool) {
            self.0.conexiones.lock().unwrap().push((sesion.to_string(), conectado));
        }
    }

    fn canal() -> (Arc<Canal>, Arc<Anotador>) {
        let a = Arc::new(Anotador::default());
        (Arc::new(Canal::nuevo(Box::new(EmisorDePrueba(a.clone())))), a)
    }

    fn rt() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap()
    }

    /// Registra la sesión y canjea su token de arranque: el de la sesión.
    fn registrar_y_canjear(c: &Canal, sesion: &str) -> String {
        let arranque = c.registrar(sesion).unwrap();
        let (id, token) = c.canjear(&arranque).unwrap();
        assert_eq!(id, sesion);
        token
    }

    #[test]
    fn el_token_de_arranque_se_canjea_una_sola_vez() {
        let (c, _) = canal();
        let arranque = c.registrar("s").unwrap();
        // Antes del canje, el de arranque no abre las demás rutas.
        assert_eq!(c.autorizar(&arranque), None);
        let (id, token) = c.canjear(&arranque).unwrap();
        assert_eq!(id, "s");
        assert_ne!(token, arranque);
        assert_eq!(token.len(), 64);
        // Ya canjeado: ni otro canje ni las demás rutas.
        assert_eq!(c.canjear(&arranque), None);
        assert_eq!(c.autorizar(&arranque), None);
        // El de la sesión no se canjea.
        assert_eq!(c.canjear(&token), None);
        assert_eq!(c.autorizar(&token).as_deref(), Some("s"));
        // Registrar de nuevo (retomar) da otro de arranque y anula el de la sesión.
        let arranque2 = c.registrar("s").unwrap();
        assert_eq!(c.autorizar(&token), None);
        assert!(c.canjear(&arranque2).is_some());
        assert_eq!(c.canjear(&"0".repeat(64)), None);
        assert_eq!(c.canjear("x"), None);
    }

    #[test]
    fn el_token_autoriza_solo_a_su_sesion() {
        let (c, _) = canal();
        let t1 = registrar_y_canjear(&c, "s1");
        let t2 = registrar_y_canjear(&c, "s2");
        assert_eq!(t1.len(), 64);
        assert_ne!(t1, t2);
        assert_eq!(c.autorizar(&t1).as_deref(), Some("s1"));
        assert_eq!(c.autorizar(&t2).as_deref(), Some("s2"));
        assert_eq!(c.autorizar(""), None);
        assert_eq!(c.autorizar(&t1[..63]), None);
        assert_eq!(c.autorizar(&"0".repeat(64)), None);
        assert_eq!(c.autorizar(&t1.to_uppercase()).as_deref(), Some("s1"), "hex sin distinguir mayúsculas");
        c.quitar("s1");
        assert_eq!(c.autorizar(&t1), None, "dada de baja, el token ya no vale");
        // Registrar de nuevo cambia el token.
        let t2b = registrar_y_canjear(&c, "s2");
        assert_eq!(c.autorizar(&t2), None);
        assert_eq!(c.autorizar(&t2b).as_deref(), Some("s2"));
    }

    #[test]
    fn una_sesion_canjeada_sin_pedidos_se_da_por_callada_una_vez() {
        rt().block_on(async {
            let (c, _) = canal();
            c.registrar("sin-canje").unwrap();
            registrar_y_canjear(&c, "s");
            let ahora = tokio::time::Instant::now();
            // Recién canjeada: habla.
            assert!(c.calladas(ahora, SILENCIO_MAX).is_empty());
            // Un minuto y pico sin pedidos: callada, una sola vez. La que nunca
            // canjeó no (todavía arranca: el panel dice «Arrancando»).
            let despues = ahora + SILENCIO_MAX + Duration::from_secs(1);
            assert_eq!(c.calladas(despues, SILENCIO_MAX), vec!["s".to_string()]);
            assert!(c.calladas(despues, SILENCIO_MAX).is_empty());
            // Vuelve a pedir algo: se dice que volvió, una vez.
            assert!(c.tocar("s"));
            assert!(!c.tocar("s"));
            // Con un long-poll abierto no se calla, pase lo que pase.
            c.sondeo("s", true);
            assert!(c.calladas(despues + SILENCIO_MAX * 10, SILENCIO_MAX).is_empty());
            c.sondeo("s", false);
            assert!(c.calladas(tokio::time::Instant::now(), SILENCIO_MAX).is_empty(), "el fin del long-poll cuenta como contacto");
            // Una sesión dada de baja no aparece.
            c.quitar("s");
            assert!(c.calladas(despues + SILENCIO_MAX * 10, SILENCIO_MAX).is_empty());
        });
    }

    #[test]
    fn el_long_poll_mantiene_viva_la_sesion_y_un_pedido_tras_callarse_avisa_que_volvio() {
        rt().block_on(async {
            let (c, a) = canal();
            let token = registrar_y_canjear(&c, "s");
            let pedido = format!("GET /ordenes?espera=300 HTTP/1.1\r\nAuthorization: Bearer {token}\r\nConnection: close\r\n\r\n");
            // Un long-poll en curso: abierto mientras espera.
            let (mut cliente, servidor) = tokio::io::duplex(8192);
            let (r, w) = tokio::io::split(servidor);
            let c2 = c.clone();
            let tarea = tokio::spawn(async move { atender(BufReader::new(r), w, &c2).await });
            cliente.write_all(pedido.as_bytes()).await.unwrap();
            tokio::time::sleep(Duration::from_millis(80)).await;
            let lejos = tokio::time::Instant::now() + SILENCIO_MAX * 10;
            assert!(c.calladas(lejos, SILENCIO_MAX).is_empty(), "con el long-poll abierto, habla");
            let mut resp = Vec::new();
            cliente.read_to_end(&mut resp).await.unwrap();
            tarea.await.unwrap();
            assert!(String::from_utf8_lossy(&resp).starts_with("HTTP/1.1 200"));
            // Cerrado el long-poll y pasado el silencio: callada.
            assert_eq!(c.calladas(lejos, SILENCIO_MAX), vec!["s".to_string()]);
            assert!(a.conexiones.lock().unwrap().is_empty(), "calladas no avisa: lo hace vigilar");
            // Vuelve a pedir: el emisor oye que volvió.
            let (mut cliente, servidor) = tokio::io::duplex(8192);
            let (r, w) = tokio::io::split(servidor);
            let c3 = c.clone();
            let tarea = tokio::spawn(async move { atender(BufReader::new(r), w, &c3).await });
            cliente.write_all(pedido.replace("espera=300", "espera=0").as_bytes()).await.unwrap();
            let mut resp = Vec::new();
            cliente.read_to_end(&mut resp).await.unwrap();
            tarea.await.unwrap();
            assert_eq!(*a.conexiones.lock().unwrap(), vec![("s".to_string(), true)]);
            // Un pedido con un token que no vale no cuenta como contacto.
            assert!(!c.tocar("otra"));
        });
    }

    #[test]
    fn long_poll_vacio_y_con_orden() {
        rt().block_on(async {
            let (c, _) = canal();
            c.registrar("s").unwrap();
            // Vacío: vuelve al vencer la espera.
            let t0 = std::time::Instant::now();
            assert!(c.esperar_ordenes("s", Duration::from_millis(80)).await.is_empty());
            assert!(t0.elapsed() >= Duration::from_millis(70));
            // Encolada antes: vuelve enseguida.
            c.encolar("s", serde_json::json!({"orden":"interrumpir","id":"1"})).unwrap();
            let o = c.esperar_ordenes("s", Duration::from_secs(5)).await;
            assert_eq!(o.len(), 1);
            // El permiso que dejó `notify_one` no inventa órdenes.
            assert!(c.esperar_ordenes("s", Duration::from_millis(30)).await.is_empty());
            // Encolada mientras espera: despierta.
            let c2 = c.clone();
            let espera = tokio::spawn(async move { c2.esperar_ordenes("s", Duration::from_secs(5)).await });
            tokio::time::sleep(Duration::from_millis(30)).await;
            c.encolar("s", serde_json::json!({"orden":"pedir_consumo","id":"2"})).unwrap();
            c.encolar("s", serde_json::json!({"orden":"pedir_comandos","id":"3"})).unwrap();
            let t0 = std::time::Instant::now();
            let o = espera.await.unwrap();
            assert!(!o.is_empty() && t0.elapsed() < Duration::from_secs(2));
            // Sesión dada de baja: vacío y sin esperar.
            let c3 = c.clone();
            let espera = tokio::spawn(async move { c3.esperar_ordenes("s", Duration::from_secs(5)).await });
            tokio::time::sleep(Duration::from_millis(30)).await;
            c.quitar("s");
            assert!(espera.await.unwrap().is_empty());
            assert!(c.encolar("s", Value::Null).is_err());
        });
    }

    #[test]
    fn cabecera_y_cuerpo_partidos() {
        rt().block_on(async {
            // El pedido llega en trozos de 3 bytes: corta la línea, las cabeceras y el cuerpo.
            let pedido = b"POST /eventos HTTP/1.1\r\nHost: x\r\nContent-Length: 13\r\n\r\n[{\"tipo\":1}]\n".to_vec();
            let (mut cliente, servidor) = tokio::io::duplex(8);
            let escritor = tokio::spawn(async move {
                for trozo in pedido.chunks(3) {
                    cliente.write_all(trozo).await.unwrap();
                    tokio::time::sleep(Duration::from_millis(1)).await;
                }
                cliente
            });
            let mut r = BufReader::new(servidor);
            let cab = leer_cabecera(&mut r).await.unwrap();
            assert_eq!((cab.metodo.as_str(), cab.ruta.as_str()), ("POST", "/eventos"));
            assert_eq!(cab.valor("content-length"), Some("13"));
            assert_eq!(cab.valor("HOST"), Some("x"));
            let cuerpo = leer_cuerpo(&mut r, &cab, TOPE_CUERPO).await.unwrap();
            assert_eq!(cuerpo, b"[{\"tipo\":1}]\n");
            drop(escritor.await.unwrap());
        });
    }

    #[test]
    fn chunked_y_topes() {
        rt().block_on(async {
            let datos = b"POST /e HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n4;x=y\r\n[1,2\r\n2\r\n,3\r\n1\r\n]\r\n0\r\nX-T: 1\r\n\r\n";
            let mut r = BufReader::new(&datos[..]);
            let cab = leer_cabecera(&mut r).await.unwrap();
            assert_eq!(leer_cuerpo(&mut r, &cab, 100).await.unwrap(), b"[1,2,3]");
            // Por encima del tope: 413, por Content-Length y por chunked.
            let datos = b"POST /e HTTP/1.1\r\nContent-Length: 101\r\n\r\n";
            let mut r = BufReader::new(&datos[..]);
            let cab = leer_cabecera(&mut r).await.unwrap();
            assert_eq!(leer_cuerpo(&mut r, &cab, 100).await, Err(Fallo::Codigo(413)));
            let datos = b"POST /e HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n40\r\n";
            let mut r = BufReader::new(&datos[..]);
            let cab = leer_cabecera(&mut r).await.unwrap();
            assert_eq!(leer_cuerpo(&mut r, &cab, 10).await, Err(Fallo::Codigo(413)));
            // Las dos cabeceras a la vez: ambiguo.
            let datos = b"POST /e HTTP/1.1\r\nTransfer-Encoding: chunked\r\nContent-Length: 3\r\n\r\n";
            let mut r = BufReader::new(&datos[..]);
            let cab = leer_cabecera(&mut r).await.unwrap();
            assert_eq!(leer_cuerpo(&mut r, &cab, 10).await, Err(Fallo::Codigo(400)));
            // Cabeceras sin fin: 431.
            let mut largo = b"GET / HTTP/1.1\r\nX: ".to_vec();
            largo.extend(std::iter::repeat(b'a').take(TOPE_CABECERA + 10));
            let mut r = BufReader::new(&largo[..]);
            assert_eq!(leer_cabecera(&mut r).await.unwrap_err(), Fallo::Codigo(431));
            // Basura.
            let mut r = BufReader::new(&b"HOLA\r\n\r\n"[..]);
            assert_eq!(leer_cabecera(&mut r).await.unwrap_err(), Fallo::Codigo(400));
            let mut r = BufReader::new(&b"GET / HTTP/2\r\n\r\n"[..]);
            assert_eq!(leer_cabecera(&mut r).await.unwrap_err(), Fallo::Codigo(505));
        });
    }

    /// Lee una respuesta HTTP entera del cliente: (código, cabeceras, cuerpo).
    async fn leer_respuesta(r: &mut BufReader<tokio::net::tcp::OwnedReadHalf>) -> (u16, String, Vec<u8>) {
        let mut cab = String::new();
        loop {
            let mut l = String::new();
            r.read_line(&mut l).await.unwrap();
            if l == "\r\n" || l.is_empty() {
                break;
            }
            cab.push_str(&l);
        }
        let codigo: u16 = cab[9..12].parse().unwrap();
        let largo = cab
            .lines()
            .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap()))
            .unwrap_or(0);
        let mut cuerpo = vec![0; largo];
        r.read_exact(&mut cuerpo).await.unwrap();
        (codigo, cab, cuerpo)
    }

    /// De punta a punta, con un socket de verdad: autorización, eventos,
    /// long-poll y respuestas por la misma conexión persistente.
    #[test]
    fn servidor_de_punta_a_punta() {
        rt().block_on(async {
            let (c, anotador) = canal();
            let arranque = c.registrar("ses-1").unwrap();
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let puerto = listener.local_addr().unwrap().port();
            tokio::spawn(servir(listener, c.clone()));

            // Con el de arranque, las rutas de siempre no: 401.
            let s = TcpStream::connect(("127.0.0.1", puerto)).await.unwrap();
            let (lr, mut lw) = s.into_split();
            let mut lr = BufReader::new(lr);
            lw.write_all(format!("GET /ordenes HTTP/1.1\r\nAuthorization: Bearer {arranque}\r\n\r\n").as_bytes()).await.unwrap();
            assert_eq!(leer_respuesta(&mut lr).await.0, 401);

            // El canje: 200 con el token de la sesión, y la conexión se cierra.
            let canje = format!("POST /canje HTTP/1.1\r\nAuthorization: Bearer {arranque}\r\nContent-Length: 0\r\n\r\n");
            let s = TcpStream::connect(("127.0.0.1", puerto)).await.unwrap();
            let (lr, mut lw) = s.into_split();
            let mut lr = BufReader::new(lr);
            lw.write_all(canje.as_bytes()).await.unwrap();
            let (codigo, cab, cuerpo) = leer_respuesta(&mut lr).await;
            assert_eq!(codigo, 200);
            assert!(cab.contains("Connection: close"));
            let token = serde_json::from_slice::<Value>(&cuerpo).unwrap()["token"].as_str().unwrap().to_string();
            assert_eq!(c.autorizar(&token).as_deref(), Some("ses-1"));

            // Un segundo canje con el mismo de arranque: 401.
            let s = TcpStream::connect(("127.0.0.1", puerto)).await.unwrap();
            let (lr, mut lw) = s.into_split();
            let mut lr = BufReader::new(lr);
            lw.write_all(canje.as_bytes()).await.unwrap();
            assert_eq!(leer_respuesta(&mut lr).await.0, 401);

            // Sin token: 401 y se cierra.
            let s = TcpStream::connect(("127.0.0.1", puerto)).await.unwrap();
            let (lr, mut lw) = s.into_split();
            let mut lr = BufReader::new(lr);
            lw.write_all(b"POST /eventos HTTP/1.1\r\nContent-Length: 2\r\n\r\n[]").await.unwrap();
            let (codigo, cab, _) = leer_respuesta(&mut lr).await;
            assert_eq!(codigo, 401);
            assert!(cab.contains("Connection: close"));
            let mut resto = Vec::new();
            lr.read_to_end(&mut resto).await.unwrap();
            assert!(resto.is_empty(), "tras el 401 la conexión se cierra");

            // Token equivocado: 401.
            let s = TcpStream::connect(("127.0.0.1", puerto)).await.unwrap();
            let (lr, mut lw) = s.into_split();
            let mut lr = BufReader::new(lr);
            let malo = format!("GET /ordenes HTTP/1.1\r\nAuthorization: Bearer {}\r\n\r\n", "f".repeat(64));
            lw.write_all(malo.as_bytes()).await.unwrap();
            assert_eq!(leer_respuesta(&mut lr).await.0, 401);

            // Con token, varios pedidos por la misma conexión.
            let s = TcpStream::connect(("127.0.0.1", puerto)).await.unwrap();
            let (lr, mut lw) = s.into_split();
            let mut lr = BufReader::new(lr);
            let eventos = r#"[{"tipo":"hola","sesion":"ses-1","ts":1},{"tipo":"titulo","titulo":"x","sesion":"ses-1","ts":2}]"#;
            let p = format!(
                "POST /eventos HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{eventos}",
                eventos.len()
            );
            lw.write_all(p.as_bytes()).await.unwrap();
            assert_eq!(leer_respuesta(&mut lr).await.0, 204);
            {
                let ev = anotador.eventos.lock().unwrap();
                assert_eq!(ev.len(), 1);
                assert_eq!(ev[0].0, "ses-1");
                assert_eq!(ev[0].1.len(), 2);
            }

            // Long-poll vacío.
            let p = format!("GET /ordenes?espera=50 HTTP/1.1\r\nAuthorization: Bearer {token}\r\n\r\n");
            lw.write_all(p.as_bytes()).await.unwrap();
            let (codigo, _, cuerpo) = leer_respuesta(&mut lr).await;
            assert_eq!((codigo, cuerpo.as_slice()), (200, &b"[]"[..]));

            // Long-poll que recibe una orden encolada mientras espera.
            let p = format!("GET /ordenes?espera=20000 HTTP/1.1\r\nAuthorization: Bearer {token}\r\n\r\n");
            lw.write_all(p.as_bytes()).await.unwrap();
            tokio::time::sleep(Duration::from_millis(50)).await;
            c.encolar("ses-1", serde_json::json!({"orden":"enviar","id":"o1","texto":"hola"})).unwrap();
            let (codigo, _, cuerpo) = leer_respuesta(&mut lr).await;
            assert_eq!(codigo, 200);
            let v: Value = serde_json::from_slice(&cuerpo).unwrap();
            assert_eq!(v[0]["id"], "o1");

            // Respuestas, con `Expect: 100-continue`.
            let r = r#"[{"orden_id":"o1","ok":true}]"#;
            let p = format!(
                "POST /respuestas HTTP/1.1\r\nAuthorization: Bearer {token}\r\nExpect: 100-continue\r\nContent-Length: {}\r\n\r\n",
                r.len()
            );
            lw.write_all(p.as_bytes()).await.unwrap();
            let mut l = String::new();
            lr.read_line(&mut l).await.unwrap();
            assert!(l.starts_with("HTTP/1.1 100"), "{l}");
            lr.read_line(&mut l).await.unwrap();
            lw.write_all(r.as_bytes()).await.unwrap();
            assert_eq!(leer_respuesta(&mut lr).await.0, 204);
            assert_eq!(anotador.respuestas.lock().unwrap()[0].1[0]["orden_id"], "o1");

            // El tablero en texto (`FUN-M-63`): el de la sesión del token.
            let p = format!("GET /tablero HTTP/1.1\r\nAuthorization: Bearer {token}\r\n\r\n");
            lw.write_all(p.as_bytes()).await.unwrap();
            let (codigo, _, cuerpo) = leer_respuesta(&mut lr).await;
            assert_eq!(codigo, 200);
            let v: Value = serde_json::from_slice(&cuerpo).unwrap();
            assert_eq!(v, serde_json::json!({"texto": "tablero de ses-1"}));

            // Un cuerpo que no es una lista: 400. Una ruta desconocida: 404.
            let p = format!("POST /eventos HTTP/1.1\r\nAuthorization: Bearer {token}\r\nContent-Length: 2\r\n\r\n{{}}");
            lw.write_all(p.as_bytes()).await.unwrap();
            assert_eq!(leer_respuesta(&mut lr).await.0, 400);
            let p = format!("GET /otra HTTP/1.1\r\nAuthorization: Bearer {token}\r\n\r\n");
            lw.write_all(p.as_bytes()).await.unwrap();
            assert_eq!(leer_respuesta(&mut lr).await.0, 404);

            // Cuerpo demasiado grande: 413 sin leerlo.
            let s = TcpStream::connect(("127.0.0.1", puerto)).await.unwrap();
            let (lr, mut lw) = s.into_split();
            let mut lr = BufReader::new(lr);
            let p = format!("POST /eventos HTTP/1.1\r\nAuthorization: Bearer {token}\r\nContent-Length: {}\r\n\r\n", TOPE_CUERPO + 1);
            lw.write_all(p.as_bytes()).await.unwrap();
            assert_eq!(leer_respuesta(&mut lr).await.0, 413);
        });
    }

    /// Las conexiones que no mandan nada ocupan el cupo hasta su plazo; pasado
    /// el tope, la nueva se cierra sin atenderla. Al soltarlas, se atiende.
    #[test]
    fn tope_de_conexiones() {
        rt().block_on(async {
            let (c, _) = canal();
            let token = registrar_y_canjear(&c, "s");
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let puerto = listener.local_addr().unwrap().port();
            tokio::spawn(servir(listener, c.clone()));
            let mut ociosas = Vec::new();
            for _ in 0..TOPE_CONEXIONES {
                ociosas.push(TcpStream::connect(("127.0.0.1", puerto)).await.unwrap());
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
            let pedido = format!("GET /ordenes?espera=0 HTTP/1.1\r\nAuthorization: Bearer {token}\r\n\r\n");
            let mut s = TcpStream::connect(("127.0.0.1", puerto)).await.unwrap();
            let _ = s.write_all(pedido.as_bytes()).await;
            let mut buf = [0u8; 64];
            let n = tokio::time::timeout(Duration::from_secs(2), s.read(&mut buf)).await.unwrap().unwrap_or(0);
            assert_eq!(n, 0, "pasado el tope, se cierra sin responder");
            drop(ociosas);
            tokio::time::sleep(Duration::from_millis(100)).await;
            let s = TcpStream::connect(("127.0.0.1", puerto)).await.unwrap();
            let (lr, mut lw) = s.into_split();
            let mut lr = BufReader::new(lr);
            lw.write_all(pedido.as_bytes()).await.unwrap();
            assert_eq!(leer_respuesta(&mut lr).await.0, 200);
        });
    }
}
