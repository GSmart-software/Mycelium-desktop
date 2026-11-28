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
//! | `/eventos` | POST | `EventoSesion[]` | 204 |
//! | `/ordenes?espera=<ms>` | GET | — | `OrdenSesion[]` (long-poll, hasta [`ESPERA_MAX_MS`]) |
//! | `/respuestas` | POST | `RespuestaOrden[]` | 204 |
//!
//! Cada pedido lleva `Authorization: Bearer <token>`; el token identifica la
//! sesión. Sin token válido: 401 y se cierra la conexión, sin leer el cuerpo.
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
use tokio::sync::Notify;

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

/// Lo que se hace con lo que llega del mod. La implementación de la app
/// (`super::EmisorTauri`) lo reemite a la ventana y lo anota en el registro.
pub trait Emisor: Send + Sync + 'static {
    fn eventos(&self, sesion: &str, eventos: Vec<Value>);
    fn respuestas(&self, sesion: &str, respuestas: Vec<Value>);
}

/// Una sesión conectable: su token y su cola de órdenes.
struct Conexion {
    token: [u8; 32],
    cola: VecDeque<Value>,
    aviso: Arc<Notify>,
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

    /// Da de alta la sesión y devuelve su token (64 caracteres hexadecimales).
    /// Si ya estaba, le da un token nuevo y vacía su cola.
    pub fn registrar(&self, sesion: &str) -> Result<String, String> {
        let mut token = [0u8; 32];
        getrandom::fill(&mut token).map_err(|e| format!("No se pudo generar el token de la sesión: {e}"))?;
        let conexion = Conexion { token, cola: VecDeque::new(), aviso: Arc::new(Notify::new()) };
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

    /// La sesión dueña de `token`, comparando **en tiempo constante** contra
    /// todos los tokens (no se corta en la primera diferencia ni en la
    /// primera coincidencia).
    pub fn autorizar(&self, token: &str) -> Option<String> {
        let pedido = desde_hex(token)?;
        let sesiones = self.bloquear();
        let mut hallada = None;
        for (id, c) in sesiones.iter() {
            if iguales(&c.token, &pedido) {
                hallada = Some(id.clone());
            }
        }
        hallada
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

/// Acepta conexiones para siempre (un servidor por app). Cada conexión se
/// atiende en su tarea.
pub async fn servir(listener: TcpListener, canal: Arc<Canal>) {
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
        let _ = socket.set_nodelay(true);
        let canal = canal.clone();
        tokio::spawn(async move {
            let (lectura, escritura) = socket.into_split();
            atender(BufReader::new(lectura), escritura, &canal).await;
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

/// Atiende una conexión: pedidos de a uno, mientras sea persistente.
pub async fn atender<R, W>(mut r: BufReader<R>, mut w: W, canal: &Canal)
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    loop {
        let cab = match tokio::time::timeout(ESPERA_INACTIVA, leer_cabecera(&mut r)).await {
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
        let Some(sesion) = token.and_then(|t| canal.autorizar(t)) else {
            // Sin leer el cuerpo: quien no tiene token no consigue que se
            // reserve memoria por él. Se cierra la conexión.
            let _ = responder(&mut w, 401, None, true).await;
            return;
        };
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
                let ordenes = canal.esperar_ordenes(&sesion, Duration::from_millis(espera)).await;
                let cuerpo = serde_json::to_vec(&ordenes).unwrap_or_else(|_| b"[]".to_vec());
                responder(&mut w, 200, Some(&cuerpo), !persistente).await
            }
            (_, "/eventos" | "/respuestas" | "/ordenes") => {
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
    }
    struct EmisorDePrueba(Arc<Anotador>);
    impl Emisor for EmisorDePrueba {
        fn eventos(&self, sesion: &str, eventos: Vec<Value>) {
            self.0.eventos.lock().unwrap().push((sesion.to_string(), eventos));
        }
        fn respuestas(&self, sesion: &str, respuestas: Vec<Value>) {
            self.0.respuestas.lock().unwrap().push((sesion.to_string(), respuestas));
        }
    }

    fn canal() -> (Arc<Canal>, Arc<Anotador>) {
        let a = Arc::new(Anotador::default());
        (Arc::new(Canal::nuevo(Box::new(EmisorDePrueba(a.clone())))), a)
    }

    fn rt() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap()
    }

    #[test]
    fn el_token_autoriza_solo_a_su_sesion() {
        let (c, _) = canal();
        let t1 = c.registrar("s1").unwrap();
        let t2 = c.registrar("s2").unwrap();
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
        let t2b = c.registrar("s2").unwrap();
        assert_eq!(c.autorizar(&t2), None);
        assert_eq!(c.autorizar(&t2b).as_deref(), Some("s2"));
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
            let token = c.registrar("ses-1").unwrap();
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let puerto = listener.local_addr().unwrap().port();
            tokio::spawn(servir(listener, c.clone()));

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
}
