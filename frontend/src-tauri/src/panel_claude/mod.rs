//! El panel de Claude Code (`FUN-XL-06`, solo desktop): el lado de Mycelium.
//! Spec en `docs/features/panel-claude-code.md`; contrato en
//! `frontend/lib/ia/sesion/` (`canal.ts`, `comandos.ts`, `protocolo.ts`).
//!
//! Mycelium lanza Claude Code **normal**, en un PTY oculto con cwd en el vault:
//!
//! ```text
//! claude --session-id <uuid> --plugin-dir <recursos>/mod-claude [--model <m>]
//! claude --resume <uuid>     --plugin-dir <recursos>/mod-claude [--model <m>]
//! ```
//!
//! con `MYCELIUM_PANEL_URL`, `MYCELIUM_PANEL_TOKEN`, `MYCELIUM_PANEL_SESION` y
//! `MYCELIUM_PANEL_VAULT` en el entorno. El mod (`src-tauri/recursos/mod-claude/`)
//! habla con el servidor HTTP local de [`canal`]: manda los eventos de la
//! sesión y recibe las órdenes. Rust **no interpreta** los eventos: los
//! reemite a la ventana (`panel-claude-eventos`) y los anota en el registro
//! ([`registro`]).
//!
//! > [!info] Por ventana, como las consolas
//! > Cada sesión es de la ventana que la creó (la del vault): muere al cerrarla
//! > o al cambiar de vault (`ventanas::al_cerrar`, `ventanas::soltar_vault`).
//! > Sus eventos van a su **receptor**, que es esa misma ventana salvo que una
//! > ventana desprendida la adopte (`claude_sesion_adoptar`, «Desprender»);
//! > si el receptor se cierra, vuelve a la dueña.
//!
//! ## «Ver la terminal cruda»
//!
//! El PTY oculto es una consola más para la interfaz: `claude_terminal_cruda`
//! devuelve el id `claude-<uuid>`, y los comandos de siempre de la consola
//! (`terminal_abrir`, `_escribir`, `_redimensionar`, `_cerrar`, en
//! `terminal.rs`) reconocen ese prefijo y lo atienden acá. `terminal_abrir`
//! **adjunta** (no lanza nada): manda lo que la sesión ya imprimió (los
//! últimos [`TOPE_HISTORIAL`] caracteres) por `terminal-datos` y desde ahí
//! sigue emitiendo la salida en vivo. `terminal_cerrar` **suelta** sin matar
//! a Claude: la sesión termina solo con `claude_sesion_terminar`. Al morir el
//! proceso, la consola recibe `terminal-salida` como cualquier otra.

mod arbol;
mod bash;
pub mod canal;
mod instalar;
mod lanzar;
mod modo;
pub mod proyectos;
mod pulsar;
pub mod registro;

use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};

use canal::{Canal, Emisor};
use proyectos::{ahora_ms, es_uuid};

/// Los eventos Tauri (`EVENTO_TAURI*` de `canal.ts`).
pub const EVENTO_EVENTOS: &str = "panel-claude-eventos";
pub const EVENTO_FIN: &str = "panel-claude-fin";
/// Agregado al contrato: las `RespuestaOrden[]` que el mod manda a `/respuestas`.
pub const EVENTO_RESPUESTAS: &str = "panel-claude-respuestas";
/// Agregado al contrato (`DEF-226`): `{ sesion, titulo }`, el nombre de una
/// sesión cuando cambia, a **todas** las ventanas con el panel (no solo a su
/// receptor): la lista y las pestañas de cualquier ventana lo muestran.
pub const EVENTO_TITULO: &str = "panel-claude-titulo";

/// Prefijo del id de consola del PTY oculto de una sesión.
pub const PREFIJO_TERMINAL: &str = "claude-";

/// Cuánto de la salida cruda se guarda para «Ver la terminal cruda».
const TOPE_HISTORIAL: usize = 256 * 1024;

/// Tamaño del PTY oculto. La consola lo redimensiona al adjuntarse y lo
/// devuelve a este al soltarse. 160 columnas y no 120: los mods dimensionan su
/// dibujo con el ancho del PTY (a 120 dibujan angosto) y un panel que un mod
/// abre sin que la persona lo pida solo se dibuja desde 144 (spec § 10.1).
const COLUMNAS: u16 = 160;
const FILAS: u16 = 40;

/// Lo que comparten la sesión, su hilo lector y su hilo de espera.
struct Compartido {
    /// La ventana que recibe los eventos (la dueña, o la que la adoptó).
    receptor: String,
    /// La ventana con la terminal cruda adjunta, si hay.
    cruda: Option<String>,
    /// Lo último que imprimió el PTY.
    historial: Historial,
}

struct Viva {
    /// La ventana dueña: la sesión muere con ella.
    ventana: String,
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    /// Todo lo que Claude Code lanzó: muere con la sesión (ver `arbol.rs`).
    arbol: Option<arbol::Arbol>,
    compartido: Arc<Mutex<Compartido>>,
}

#[derive(Default)]
struct Interior {
    vivas: Mutex<HashMap<String, Viva>>,
    /// El servidor (uno por app), creado con la primera sesión.
    servidor: Mutex<Option<(Arc<Canal>, u16)>>,
    /// El índice (`indice.json`), en memoria: se escribe solo cuando cambia.
    indice: Mutex<registro::IndiceVivo>,
    /// Lo que Rust puede teclear en el PTY de cada sesión por pedido del
    /// adaptador (ver [`Teclado`]): sesión → su estado.
    teclado: Mutex<HashMap<String, Teclado>>,
    /// Las sesiones retomadas que se están lanzando (dos pedidos a la vez con
    /// el mismo `retomar` lanzarían dos procesos).
    creando: Mutex<HashSet<String>>,
    /// La clave de los eventos de cada ventana (ver [`emitir_a`]): etiqueta → clave.
    claves: Mutex<HashMap<String, String>>,
}

// ── Los eventos del panel, solo de Rust ─────────────────────────────────────

/// La clave de los eventos del panel de la ventana `etiqueta`, creándola la
/// primera vez. La ventana la pide con `claude_clave_eventos` (Rust sabe quién
/// llama) y descarta los eventos del panel que no la traen.
fn clave_de(state: &PanelState, etiqueta: &str) -> Option<String> {
    let mut claves = bloquear(&state.0.claves);
    if let Some(c) = claves.get(etiqueta) {
        return Some(c.clone());
    }
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).ok()?;
    let c: String = b.iter().map(|x| format!("{x:02x}")).collect();
    claves.insert(etiqueta.to_string(), c.clone());
    Some(c)
}

/// Emite un evento del panel **solo** a la ventana `etiqueta`, con su clave.
///
/// Un `emit` desde el JavaScript de cualquier ventana llega también a los
/// oyentes de otra (los permisos de eventos de Tauri no dicen quién emitió):
/// con la clave, que solo Rust y esa ventana conocen, la ventana distingue lo
/// que viene de Rust. Sin clave (no se pudo generar), no se emite.
pub fn emitir_a(app: &AppHandle, etiqueta: &str, evento: &str, mut cuerpo: Value) {
    let Some(clave) = clave_de(&app.state::<PanelState>(), etiqueta) else { return };
    if let Value::Object(m) = &mut cuerpo {
        m.insert("clave".into(), json!(clave));
    }
    let _ = app.emit_to(etiqueta, evento, cuerpo);
}

/// Avisa el nombre nuevo de una sesión a todas las ventanas que escuchan el
/// panel (las que pidieron su clave), cada una con la suya. `DEF-226`.
fn avisar_titulo(app: &AppHandle, sesion: &str, titulo: &str) {
    let etiquetas: Vec<String> = bloquear(&app.state::<PanelState>().0.claves).keys().cloned().collect();
    for etiqueta in etiquetas {
        emitir_a(app, &etiqueta, EVENTO_TITULO, json!({ "sesion": sesion, "titulo": titulo }));
    }
}

// ── El nombre de una sesión (`DEF-226`) ─────────────────────────────────────

/// **La** política del nombre de una sesión: el de la sesión real de Claude
/// Code (`de_claude`, de su transcripción con [`proyectos::titulo_de_sesion`]:
/// lo que muestra `/resume`); si Claude Code todavía no tiene ninguno (no
/// escribió la transcripción), el último recordado en el índice o el
/// provisional del primer mensaje. Mycelium no guarda un nombre propio: lo usan
/// la lista (`listar`), la conversación rehecha (`claude_registro`) y los lotes
/// del mod (`titulo_de_lote`).
pub fn titulo_efectivo(de_claude: Option<String>, recordado: Option<&str>) -> Option<String> {
    de_claude.or_else(|| recordado.map(str::to_string))
}

/// Los eventos de un lote que pueden cambiar el nombre en Claude Code: el
/// saludo (una sesión retomada), una pista del mod (`titulo`: el primer
/// mensaje, un `/rename`), el fin de un turno (Claude Code escribe su
/// `ai-title` después del primer mensaje) y el fin de un comando.
const PIDEN_NOMBRE: [&str; 4] = ["hola", "titulo", "turno_fin", "comando_fin"];

/// El nombre de la sesión tras un lote del mod, si cambió: quita los `titulo`
/// del mod (son pistas, no nombres), lee el de Claude Code si el lote lo
/// amerita, decide con [`titulo_efectivo`] y, si cambió, lo recuerda en el
/// índice y agrega al lote el `titulo` efectivo (que así va al registro).
fn titulo_de_lote(app: &AppHandle, dir: &Path, sesion: &str, eventos: &mut Vec<Value>) -> Option<String> {
    let tipo = |e: &Value| e.get("tipo").and_then(Value::as_str).map(str::to_string);
    if !eventos.iter().any(|e| tipo(e).is_some_and(|t| t == "mensaje_usuario" || PIDEN_NOMBRE.contains(&t.as_str()))) {
        return None;
    }
    let estado = app.state::<PanelState>();
    let (vault, recordado) = {
        let mut indice = bloquear(&estado.0.indice);
        match indice.leer(dir).sesiones.get(sesion) {
            Some(e) => (Some(e.vault.clone()), e.titulo_auto.clone()),
            None => (None, None),
        }
    };
    // Una sesión del panel es de su vault: su transcripción está en la carpeta de proyecto.
    let leer = || vault.as_deref().and_then(proyectos::dir_proyecto).and_then(|d| proyectos::titulo_de_sesion(&d, sesion));
    let nuevo = nombre_del_lote(eventos, recordado.as_deref(), leer)?;
    let _ = bloquear(&estado.0.indice).cambiar(dir, |indice| match indice.sesiones.get_mut(sesion) {
        Some(e) => {
            e.titulo_auto = Some(nuevo.clone());
            true
        }
        None => false,
    });
    let ts = eventos.iter().filter_map(|e| e.get("ts").and_then(Value::as_i64)).max().unwrap_or_else(ahora_ms);
    eventos.push(json!({ "tipo": "titulo", "titulo": nuevo, "sesion": sesion, "ts": ts }));
    Some(nuevo)
}

/// El corazón de [`titulo_de_lote`], sin estado: quita del lote los `titulo`
/// del mod y devuelve el nombre nuevo si cambió respecto de `recordado`.
/// `leer_claude` (la transcripción) se llama solo si el lote trae algo de
/// [`PIDEN_NOMBRE`].
fn nombre_del_lote(eventos: &mut Vec<Value>, recordado: Option<&str>, leer_claude: impl FnOnce() -> Option<String>) -> Option<String> {
    let tipo = |e: &Value| e.get("tipo").and_then(Value::as_str).unwrap_or("").to_string();
    let pide = eventos.iter().any(|e| PIDEN_NOMBRE.contains(&tipo(e).as_str()));
    let de_claude = if pide { leer_claude() } else { None };
    let provisional = registro::titulo_del_lote(eventos, recordado);
    eventos.retain(|e| tipo(e) != "titulo");
    let nuevo = titulo_efectivo(de_claude, provisional.as_deref().or(recordado))?;
    (recordado != Some(nuevo.as_str())).then_some(nuevo)
}

/// Agregado al contrato: la clave con que llegan a esta ventana los eventos
/// del panel (`clave` en su cuerpo). Los que no la traen no son de Rust.
#[tauri::command]
pub fn claude_clave_eventos(ventana: tauri::Window, state: tauri::State<'_, PanelState>) -> Result<String, String> {
    clave_de(&state, ventana.label()).ok_or_else(|| "No se pudo generar la clave de los eventos del panel.".into())
}

// ── Lo que Rust teclea en la terminal oculta ────────────────────────────────

/// Cuánto vale un `mods_pulsar` desde que la pestaña lo manda: el adaptador
/// arma el botón en a lo sumo `PULSAR_PLAZO_MS` (3 s, `mods.js`).
const VIGENCIA_PULSAR: Duration = Duration::from_secs(10);

/// Por sesión, lo único que Rust acepta teclear en su PTY cuando el adaptador
/// lo pide: los pasos de la orden `bash` en curso (una secuencia cerrada, ver
/// [`bash::OrdenBash`]) y el acorde de un `mods_pulsar` en curso, una vez.
/// Las dos órdenes las manda la pestaña (`claude_ordenar`), y las dos vencen.
/// Mientras haya un permiso o una pregunta de Claude pendiente (visto pasar en
/// los eventos) no se teclea nada: una tecla podría contestar su diálogo.
#[derive(Default)]
struct Teclado {
    bash: Option<bash::OrdenBash>,
    /// El `mods_pulsar` en curso: su id y cuándo se mandó.
    pulsar: Option<(String, Instant)>,
    /// Los permisos pedidos y las preguntas de Claude (`DEF-229`) todavía sin
    /// resolver: los dos abren un diálogo en la terminal oculta.
    permisos: HashSet<String>,
    /// La orden `modo_permisos` en curso (`FUN-S-52`, ver `modo.rs`).
    modo: Option<modo::OrdenModo>,
}

/// Lo que hay que hacer con un evento del adaptador.
#[derive(Debug, PartialEq)]
enum Tecla {
    Nada,
    /// Escribir esto en el PTY (un paso del `!`).
    Escribir(String),
    /// Pasar al modo de permisos siguiente (`chat:cycleMode`) para la orden `modo_permisos` con este id.
    CambiarModo(String),
    /// Pulsar el botón armado (`mods_pulsar_listo`): el acorde de esta acción.
    Pulsar { pulsar: String, accion: String },
}

impl Teclado {
    /// La pestaña manda una orden `bash`: queda en curso. Una a la vez.
    fn ordenar_bash(&mut self, id: String, comando: String, ahora: Instant) -> Result<(), String> {
        if self.bash.as_ref().is_some_and(|o| !o.vencida(ahora)) {
            return Err("Ya hay un comando con ! corriendo: espera a que termine.".into());
        }
        self.bash = Some(bash::OrdenBash::nueva(id, comando, ahora));
        Ok(())
    }

    /// La pestaña manda una orden `modo_permisos`: queda en curso (la nueva reemplaza a la vieja).
    fn ordenar_modo(&mut self, id: String, ahora: Instant) {
        self.modo = Some(modo::OrdenModo::nueva(id, ahora));
    }

    fn ordenar_pulsar(&mut self, id: String, ahora: Instant) {
        self.pulsar = Some((id, ahora));
    }

    /// Un evento del adaptador, en el orden en que llegó.
    fn evento(&mut self, e: &Value, ahora: Instant) -> Tecla {
        let texto = |k: &str| e.get(k).and_then(Value::as_str).unwrap_or_default();
        match texto("tipo") {
            "permiso_pedido" => {
                self.permisos.insert(texto("permiso").to_string());
                Tecla::Nada
            }
            "permiso_resuelto" => {
                self.permisos.remove(texto("permiso"));
                Tecla::Nada
            }
            // Una pregunta de Claude (`DEF-229`): su id no choca con el de un permiso.
            "pregunta" => {
                self.permisos.insert(format!("pregunta:{}", texto("pregunta")));
                Tecla::Nada
            }
            "pregunta_resuelta" => {
                self.permisos.remove(&format!("pregunta:{}", texto("pregunta")));
                Tecla::Nada
            }
            "bash_teclas" => {
                let Some(o) = self.bash.as_mut() else { return Tecla::Nada };
                // Lo de otra orden no toca la que está en curso.
                if o.id != texto("bash") {
                    return Tecla::Nada;
                }
                if o.vencida(ahora) || !self.permisos.is_empty() {
                    self.bash = None;
                    return Tecla::Nada;
                }
                match o.paso(texto("paso")) {
                    bash::Avance::Teclear(b) => Tecla::Escribir(b),
                    bash::Avance::TeclearYCerrar(b) => {
                        self.bash = None;
                        Tecla::Escribir(b)
                    }
                    bash::Avance::Cerrar => {
                        self.bash = None;
                        Tecla::Nada
                    }
                }
            }
            // Una pulsación de `chat:cycleMode` para la orden `modo_permisos` en curso.
            "modo_teclas" => {
                let Some(o) = self.modo.as_mut() else { return Tecla::Nada };
                if o.id != texto("orden") {
                    return Tecla::Nada;
                }
                if !self.permisos.is_empty() || !o.pulsar(ahora) {
                    self.modo = None;
                    return Tecla::Nada;
                }
                Tecla::CambiarModo(o.id.clone())
            }
            "mods_pulsar_listo" => {
                let id = texto("pulsar");
                let Some((pedido, desde)) = &self.pulsar else { return Tecla::Nada };
                if pedido != id {
                    return Tecla::Nada;
                }
                // Una sola pulsación por orden, aunque el aviso se repita.
                let vencida = ahora.saturating_duration_since(*desde) >= VIGENCIA_PULSAR;
                self.pulsar = None;
                if vencida || !self.permisos.is_empty() {
                    return Tecla::Nada;
                }
                let accion = e.get("accion").and_then(Value::as_str).unwrap_or("app:diffFileListDown").to_string();
                Tecla::Pulsar { pulsar: id.to_string(), accion }
            }
            "mods_pulsar_fin" => {
                if self.pulsar.as_ref().is_some_and(|(p, _)| p == texto("pulsar")) {
                    self.pulsar = None;
                }
                Tecla::Nada
            }
            _ => Tecla::Nada,
        }
    }

    /// La respuesta del adaptador a una orden: la `bash` respondida terminó, y
    /// un `mods_pulsar` rechazado ya no se va a armar.
    fn respuesta(&mut self, r: &Value) {
        let Some(id) = r.get("orden_id").and_then(Value::as_str) else { return };
        if self.bash.as_ref().is_some_and(|o| o.id == id) {
            self.bash = None;
        }
        if self.modo.as_ref().is_some_and(|o| o.id == id) {
            self.modo = None;
        }
        let rechazada = r.get("ok").and_then(Value::as_bool) == Some(false);
        if rechazada && self.pulsar.as_ref().is_some_and(|(p, _)| p == id) {
            self.pulsar = None;
        }
    }

    /// Si se puede teclear ahora (para la escritura diferida de una pulsación).
    fn sin_permisos(&self) -> bool {
        self.permisos.is_empty()
    }
}

/// Estado gestionado por Tauri.
#[derive(Default, Clone)]
pub struct PanelState(Arc<Interior>);

fn bloquear<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// El nombre de la carpeta del panel en los datos de la app. La compilación de
/// desarrollo usa la suya (`DEF-232`): comparte el identificador con la app
/// instalada, y con la misma carpeta se pisaban el mod que usan las sesiones
/// abiertas, el índice (que cada app guarda entero desde su copia en memoria)
/// y los tableros.
pub(crate) const CARPETA_DATOS: &str = if cfg!(debug_assertions) { "panel-claude-dev" } else { "panel-claude" };

/// `<datos de la app>/panel-claude` (o `panel-claude-dev`, ver [`CARPETA_DATOS`]).
fn dir_datos<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo resolver la carpeta de datos: {e}"))?
        .join(CARPETA_DATOS))
}

/// Las carpetas del mod que este proceso ya entregó a una sesión: [`instalar::limpiar`]
/// no las borra mientras la app siga abierta.
static MODS_ENTREGADOS: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

/// El mod de Claude Code, **copiado** a `<datos de la app>/panel-claude/mod-claude/<huella>`.
///
/// El original está en los recursos de la app instalada o, en desarrollo, en
/// `src-tauri/recursos/mod-claude`. No se usa en su lugar porque Claude Code,
/// lanzado con `--plugin-dir`, **escribe dentro de la carpeta del plugin**
/// (`.claude-plugin/types/`, un `tsconfig.json`): en Program Files no puede, y
/// en desarrollo ensuciaría el repo.
///
/// Una carpeta **por contenido**, que no se reescribe nunca (`DEF-232`, ver
/// [`instalar`]): Claude Code vigila la carpeta de un `--plugin-dir` y recarga
/// el mod si cambia, así que reescribir la de una sesión abierta la dejaba con
/// un adaptador recargado. Las sesiones nuevas reciben la de la versión actual;
/// las abiertas siguen con la suya. Lo que ya no usa nadie se limpia acá.
///
/// La carpeta del repo solo se mira en una compilación de desarrollo: en la
/// app instalada, el mod sale únicamente de sus recursos.
fn ruta_mod<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let instalado = app.path().resource_dir().ok().map(|r| r.join("recursos").join("mod-claude"));
    let desarrollo = cfg!(debug_assertions)
        .then(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("recursos").join("mod-claude"));
    let origen = instalado.into_iter().chain(desarrollo).find(|p| p.join(".claude-plugin").is_dir())?;
    let base = dir_datos(app).ok()?.join("mod-claude");
    let destino = instalar::instalar(&origen, &base).ok()?;
    let mut entregados = bloquear(&MODS_ENTREGADOS);
    let entregados = entregados.get_or_insert_with(HashSet::new);
    entregados.insert(destino.clone());
    instalar::limpiar(&base, entregados, std::time::SystemTime::now(), instalar::EDAD_LIMPIEZA);
    Some(destino)
}

/// Variables que Claude Code le pone a sus procesos hijos. Si Mycelium corre
/// desde una sesión de Claude (en desarrollo, o lanzado desde su terminal), las
/// hereda; pasadas a la sesión del panel, la hacen pasar por subsesión y **no
/// guarda su transcripción** (`CLAUDE_CODE_CHILD_SESSION`). Se quitan.
const ENTORNO_HEREDADO_DE_CLAUDE: &[&str] = &[
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_PID",
    "CLAUDE_PROJECT_DIR",
    "CLAUDE_PLUGIN_ROOT",
    "CLAUDE_PLUGIN_DATA",
    "CLAUDE_CODE_SSE_PORT",
    "TRACEPARENT",
];

fn uuid_v4() -> Result<String, String> {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).map_err(|e| format!("No se pudo generar el id de la sesión: {e}"))?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    Ok(format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32]))
}

// ── Lo que llega del mod ────────────────────────────────────────────────────

/// El [`Emisor`] de la app: anota en el registro y reemite al receptor.
struct EmisorTauri {
    app: AppHandle,
}

impl EmisorTauri {
    fn receptor(&self, sesion: &str) -> Option<String> {
        let estado = self.app.state::<PanelState>();
        let vivas = bloquear(&estado.0.vivas);
        let v = vivas.get(sesion)?;
        let r = bloquear(&v.compartido).receptor.clone();
        Some(r)
    }
}

impl Emisor for EmisorTauri {
    fn eventos(&self, sesion: &str, mut eventos: Vec<Value>) {
        // El id lo pone Rust: un mod no puede hablar en nombre de otra sesión.
        for e in eventos.iter_mut() {
            if let Value::Object(m) = e {
                m.insert("sesion".into(), json!(sesion));
            }
        }
        eventos.retain(Value::is_object);
        // Qué teclear, decidido en orden y bajo un solo candado; se escribe después.
        let teclas: Vec<Tecla> = {
            let estado = self.app.state::<PanelState>();
            let mut teclado = bloquear(&estado.0.teclado);
            let t = teclado.entry(sesion.to_string()).or_default();
            let ahora = Instant::now();
            eventos.iter().map(|e| t.evento(e, ahora)).collect()
        };
        for tecla in teclas {
            match tecla {
                Tecla::Nada => {}
                Tecla::Escribir(bytes) => escribir_en_terminal(&self.app, sesion, bytes),
                Tecla::Pulsar { pulsar, accion } => pulsar_en_terminal(&self.app, sesion, pulsar, accion),
                Tecla::CambiarModo(orden) => cambiar_modo_en_terminal(&self.app, sesion, orden),
            }
        }
        let mut titulo_nuevo = None;
        if let Ok(dir) = dir_datos(&self.app) {
            // El nombre lo decide Rust (`DEF-226`): el `titulo` del mod sale del
            // lote y, si el nombre cambió, entra el efectivo. El índice está en
            // memoria: un lote sin nombre nuevo no toca el disco.
            titulo_nuevo = titulo_de_lote(&self.app, &dir, sesion, &mut eventos);
            // `bash_teclas` y `modo_teclas` son la conversación entre el
            // adaptador y Rust, no algo que pasó en la sesión: no van al registro.
            let registrables: Vec<Value> = eventos
                .iter()
                .filter(|e| !matches!(e.get("tipo").and_then(Value::as_str), Some("bash_teclas" | "modo_teclas")))
                .cloned()
                .collect();
            let _ = registro::agregar(&dir, sesion, &registrables);
        }
        if let Some(r) = self.receptor(sesion) {
            emitir_a(&self.app, &r, EVENTO_EVENTOS, json!({ "sesion": sesion, "eventos": eventos }));
        }
        if let Some(t) = titulo_nuevo {
            avisar_titulo(&self.app, sesion, &t);
        }
    }

    fn respuestas(&self, sesion: &str, respuestas: Vec<Value>) {
        {
            let estado = self.app.state::<PanelState>();
            let mut teclado = bloquear(&estado.0.teclado);
            if let Some(t) = teclado.get_mut(sesion) {
                for r in &respuestas {
                    t.respuesta(r);
                }
            }
        }
        if let Some(r) = self.receptor(sesion) {
            emitir_a(&self.app, &r, EVENTO_RESPUESTAS, json!({ "sesion": sesion, "respuestas": respuestas }));
        }
    }

    /// El tablero de la sesión en texto (`FUN-M-63`): el `contexto` que la app
    /// guardó con él, en la carpeta de su vault (el del índice del panel).
    fn contexto_tablero(&self, sesion: &str) -> Option<String> {
        let dir = dir_datos(&self.app).ok()?;
        let vault = {
            let estado = self.app.state::<PanelState>();
            let mut indice = bloquear(&estado.0.indice);
            indice.leer(&dir).sesiones.get(sesion).map(|e| e.vault.clone())?
        };
        crate::tablero_claude::contexto_en(&dir, &vault, sesion)
    }

    /// El mod se calló o volvió (`DEF-233`, ver `canal.rs`): un `local_canal`
    /// para la pestaña, por el mismo camino que los eventos del mod (va al
    /// registro, así se ve también al reabrirla).
    fn conexion(&self, sesion: &str, conectado: bool) {
        // Solo las sesiones vivas: una que terminó ya dijo `chau`.
        if self.receptor(sesion).is_none() {
            return;
        }
        self.eventos(sesion, vec![json!({ "tipo": "local_canal", "conectado": conectado, "ts": ahora_ms() })]);
    }
}

// ── Pulsar los botones de otros mods (ver `pulsar.rs`) ─────────────────────

/// Margen entre que el adaptador devolvió el árbol con el botón armado y que se
/// escribe el atajo: el motor lo dibuja después de que el hook responde. Las
/// pruebas pulsaron aun sin margen; este cubre una máquina cargada.
const MARGEN_PULSAR: std::time::Duration = std::time::Duration::from_millis(100);

/// `mods_pulsar_listo { pulsar, accion }`: el adaptador armó el botón de otro
/// mod con `accion` (y [`Teclado`] comprobó que es el `mods_pulsar` en curso,
/// una sola vez y sin permisos pendientes). Se escribe en el PTY el acorde que
/// la persona tiene para esa acción (leído ahora de `keybindings.json`, por si
/// lo cambió durante la sesión), si está en la lista cerrada. Si no hay forma,
/// no se escribe nada y el adaptador recibe `mods_pulsar_cancelar` (que termina
/// en `mods_pulsar_fin` con `sin_atajo`). El resultado de una pulsación llega
/// como `mods_pulsar_fin`.
///
/// En otro hilo: aquí se está dentro del manejo de `/eventos`, y el canal y el
/// PTY tienen sus candados.
fn pulsar_en_terminal(app: &AppHandle, sesion: &str, id: String, accion: String) {
    let app = app.clone();
    let sesion = sesion.to_string();
    std::thread::spawn(move || {
        let usuario = pulsar::leer_atajos(proyectos::dir_claude().as_deref());
        let bytes = pulsar::acorde_de(&accion, usuario.as_ref()).and_then(|a| pulsar::bytes_de(&a));
        let estado = app.state::<PanelState>();
        let Some(bytes) = bytes else {
            if let Some(c) = canal_de(&estado) {
                let _ = c.encolar(
                    &sesion,
                    json!({ "orden": "mods_pulsar_cancelar", "id": format!("cancelar-{id}"), "pulsar": id, "error": "sin_atajo" }),
                );
            }
            return;
        };
        std::thread::sleep(MARGEN_PULSAR);
        // Un permiso que llegó durante el margen: no se escribe.
        let libre = bloquear(&estado.0.teclado).get(&sesion).map_or(true, Teclado::sin_permisos);
        if !libre {
            return;
        }
        if let Some(v) = bloquear(&estado.0.vivas).get_mut(&sesion) {
            let _ = v.writer.write_all(bytes.as_bytes()).and_then(|_| v.writer.flush());
        };
    });
}

// ── El modo `!` (ver `bash.rs`) ─────────────────────────────────────────────

/// Escribe en el PTY un paso del `!` que [`Teclado`] aceptó. En otro hilo,
/// como `pulsar_en_terminal`.
/// `modo_teclas { orden }` (`FUN-S-52`): [`Teclado`] ya comprobó que es la
/// orden `modo_permisos` en curso, dentro de su tope y sin permisos pendientes.
/// Se escribe el acorde que la persona tiene para `chat:cycleMode` (leído ahora
/// de `keybindings.json`). Sin uno de la lista cerrada no se escribe nada y el
/// adaptador recibe `modo_sin_atajo`.
fn cambiar_modo_en_terminal(app: &AppHandle, sesion: &str, orden: String) {
    let usuario = pulsar::leer_atajos(proyectos::dir_claude().as_deref());
    match modo::acorde(usuario.as_ref()).and_then(|a| modo::bytes_de(&a)) {
        Some(bytes) => escribir_en_terminal(app, sesion, bytes),
        None => {
            let estado = app.state::<PanelState>();
            if let Some(c) = canal_de(&estado) {
                let _ = c.encolar(sesion, json!({ "orden": "modo_sin_atajo", "id": format!("sin-atajo-{orden}"), "modo_orden": orden }));
            }
        }
    }
}

fn escribir_en_terminal(app: &AppHandle, sesion: &str, bytes: String) {
    let app = app.clone();
    let sesion = sesion.to_string();
    std::thread::spawn(move || {
        let estado = app.state::<PanelState>();
        if let Some(v) = bloquear(&estado.0.vivas).get_mut(&sesion) {
            let _ = v.writer.write_all(bytes.as_bytes()).and_then(|_| v.writer.flush());
        };
    });
}

/// El servidor, levantándolo si es la primera vez. Devuelve el canal y el puerto.
async fn asegurar_servidor(app: &AppHandle, estado: &PanelState) -> Result<(Arc<Canal>, u16), String> {
    if let Some(s) = bloquear(&estado.0.servidor).clone() {
        return Ok(s);
    }
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| format!("No se pudo abrir el canal local del panel: {e}"))?;
    let puerto = listener.local_addr().map_err(|e| e.to_string())?.port();
    let mut servidor = bloquear(&estado.0.servidor);
    // Dos sesiones creadas a la vez: gana la primera, el otro socket se suelta.
    if let Some(s) = servidor.clone() {
        return Ok(s);
    }
    let canal = Arc::new(Canal::nuevo(Box::new(EmisorTauri { app: app.clone() })));
    tauri::async_runtime::spawn(canal::servir(listener, canal.clone()));
    *servidor = Some((canal.clone(), puerto));
    Ok((canal, puerto))
}

fn canal_de(estado: &PanelState) -> Option<Arc<Canal>> {
    bloquear(&estado.0.servidor).as_ref().map(|(c, _)| c.clone())
}

// ── Comandos ────────────────────────────────────────────────────────────────

/// `Deteccion` de `comandos.ts`.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deteccion {
    instalado: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    ruta: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
    sesion_iniciada: Option<bool>,
}

/// Qué hay instalado. Corre `claude --version` (con plazo), así que va fuera
/// del hilo principal.
#[tauri::command]
pub async fn claude_detectar() -> Result<Deteccion, String> {
    tauri::async_runtime::spawn_blocking(|| match lanzar::ubicar_claude() {
        None => Deteccion { instalado: false, ruta: None, version: None, sesion_iniciada: None },
        Some(ruta) => Deteccion {
            instalado: true,
            version: lanzar::version(&ruta),
            ruta: Some(ruta.to_string_lossy().to_string()),
            sesion_iniciada: lanzar::sesion_iniciada(),
        },
    })
    .await
    .map_err(|e| e.to_string())
}

/// `OpcionesSesion` de `comandos.ts`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpcionesSesion {
    vault: String,
    retomar: Option<String>,
    modelo: Option<String>,
    /// El nombre de una sesión nueva (`FUN-S-53`). Al retomar se ignora.
    nombre: Option<String>,
}

/// Si una sesión se puede retomar desde una ventana del vault `vault`: con
/// entrada en el índice del panel, solo si es de ese vault (el índice manda);
/// sin entrada, solo si su transcripción está en la carpeta de proyecto del
/// vault (`transcripcion`).
fn puede_retomar(vault_del_indice: Option<&str>, vault: &str, transcripcion: bool) -> bool {
    match vault_del_indice {
        Some(v) => mycelium_vault::rutas::misma_ruta(v, vault),
        None => transcripcion,
    }
}

/// La transcripción de Claude Code de la sesión `id` (un uuid), si está en la
/// carpeta de proyecto del vault y corrió en él ([`proyectos::es_del_vault`]).
fn transcripcion_del_vault(vault: &str, id: &str) -> Option<PathBuf> {
    if !es_uuid(id) {
        return None;
    }
    proyectos::dir_proyecto(vault)
        .map(|d| d.join(format!("{id}.jsonl")))
        .filter(|r| r.is_file() && proyectos::es_del_vault(r, vault))
}

/// Margen para decidir que una transcripción ya existía cuando el panel creó
/// la entrada (ver [`historial_de`]).
const MARGEN_ANTERIOR_MS: i64 = 60_000;

/// Qué parte de la transcripción de Claude Code va antes del registro del
/// panel al redibujar una sesión (`DEF-215`): `None`, nada (la lanzó el panel:
/// todo está en su registro); `Some(None)`, toda (una anterior que el panel
/// nunca lanzó); `Some(Some(ms))`, lo escrito antes de que el panel la retomara.
///
/// Las retomadas antes de anotar `retomada` (2.10.0) se reconocen porque su
/// transcripción empieza bastante antes de que el panel creara la entrada:
/// una que lanzó el panel empieza después.
fn historial_de(entrada: Option<&registro::Entrada>, hay_registro: bool, primera_fecha: impl FnOnce() -> Option<i64>) -> Option<Option<i64>> {
    let Some(e) = entrada else { return Some(None) };
    if let Some(cuando) = e.retomada {
        return Some(Some(cuando));
    }
    if !e.panel || !hay_registro {
        return Some(None);
    }
    primera_fecha().filter(|t| *t < e.creada - MARGEN_ANTERIOR_MS).map(|_| Some(e.creada))
}

/// Una sesión retomada que se está lanzando: se suelta al soltar esto.
struct Reserva {
    estado: PanelState,
    id: String,
}

impl Drop for Reserva {
    fn drop(&mut self) {
        bloquear(&self.estado.0.creando).remove(&self.id);
    }
}

/// Lanza Claude Code en un PTY oculto y devuelve el id de la sesión. Retomar
/// una sesión que ya está viva devuelve su id sin lanzar otra, y una que se
/// está lanzando (dos pedidos a la vez) da error.
#[tauri::command]
pub async fn claude_sesion_crear(
    ventana: tauri::Window,
    state: tauri::State<'_, PanelState>,
    opciones: OpcionesSesion,
) -> Result<String, String> {
    let vault = crate::ventanas::base_de_ventana(&ventana, &opciones.vault)?;
    let app = ventana.app_handle().clone();
    let estado = state.inner().clone();
    // Mientras se lanza, la sesión retomada queda reservada (se suelta al salir).
    let mut _reserva = None;
    if let Some(r) = &opciones.retomar {
        if !es_uuid(r) {
            return Err("El id de la sesión a retomar no es válido.".into());
        }
        let vivas = bloquear(&estado.0.vivas);
        if let Some(v) = vivas.get(r) {
            if v.ventana == ventana.label() {
                return Ok(r.clone());
            }
            return Err("Esa sesión ya está abierta en otra ventana.".into());
        }
        if !bloquear(&estado.0.creando).insert(r.clone()) {
            return Err("Esa sesión ya se está abriendo.".into());
        }
        _reserva = Some(Reserva { estado: estado.clone(), id: r.clone() });
    }
    // Solo se retoma una sesión de este vault: la del índice del panel o, si no
    // está ahí, una con su transcripción en la carpeta de proyecto del vault.
    // Una anterior de Claude Code que el panel no lanzó (sin registro): se anota
    // cuándo se retomó y su título, para que al reabrirla se vea lo de antes
    // (de la transcripción) y no la renombre el primer mensaje (`DEF-215`).
    let mut externa: Option<(i64, Option<String>)> = None;
    if let Some(r) = &opciones.retomar {
        let dir = dir_datos(&app)?;
        let de = bloquear(&estado.0.indice).leer(&dir).sesiones.get(r).map(|e| e.vault.clone());
        let transcripcion = transcripcion_del_vault(&vault, r);
        if !puede_retomar(de.as_deref(), &vault, transcripcion.is_some()) {
            return Err("Esa sesión es de otro vault.".into());
        }
        if !registro::ruta_registro(&dir, r).exists() {
            if let Some(t) = &transcripcion {
                let titulo = t.parent().and_then(|p| proyectos::titulo_de_sesion(p, r));
                externa = Some((ahora_ms(), titulo));
            }
        }
    }
    let modelo = opciones.modelo.as_deref().map(str::trim).filter(|m| !m.is_empty());
    if modelo.is_some_and(|m| !lanzar::modelo_valido(m)) {
        return Err("El nombre del modelo no es válido.".into());
    }
    let claude = lanzar::ubicar_claude().ok_or("No se encontró Claude Code en este equipo.")?;
    let mod_claude = ruta_mod(&app).ok_or("No se encontró el complemento de Claude dentro de Mycelium (mod-claude).")?;
    let retomar = opciones.retomar.is_some();
    let nombre = opciones.nombre.as_deref().filter(|_| !retomar).and_then(lanzar::nombre_limpio);
    let id = match opciones.retomar {
        Some(r) => r,
        None => uuid_v4()?,
    };

    let (canal, puerto) = asegurar_servidor(&app, &estado).await?;
    // El de arranque: el adaptador lo canjea por el de la sesión y lo quita
    // del entorno de Claude Code (ver `canal.rs`, «Dos tokens»).
    let token = canal.registrar(&id)?;
    bloquear(&estado.0.teclado).remove(&id);

    let (programa, mut args) = lanzar::programa(&claude);
    args.extend(lanzar::argumentos(&id, retomar, &mod_claude, modelo));
    args.extend(nombre.as_deref().and_then(|n| lanzar::argumento_nombre(&programa, n)));
    let mut cmd = CommandBuilder::new(&programa);
    cmd.args(&args);
    cmd.cwd(&vault);
    for v in ENTORNO_HEREDADO_DE_CLAUDE {
        cmd.env_remove(v);
    }
    // Que los hooks del usuario escritos en Node encuentren `node` (ver `path_con_node`).
    if let Some(path) = lanzar::path_con_node() {
        cmd.env("PATH", path);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("MYCELIUM_PANEL_URL", format!("http://127.0.0.1:{puerto}"));
    cmd.env("MYCELIUM_PANEL_TOKEN", &token);
    cmd.env("MYCELIUM_PANEL_SESION", &id);
    cmd.env("MYCELIUM_PANEL_VAULT", &vault);
    // Retomada: ya tiene nombre en Claude Code, y el primer mensaje no lo pisa (`DEF-226`).
    if retomar {
        cmd.env("MYCELIUM_PANEL_RETOMADA", "1");
    }
    // La carpeta de capturas, para el «siempre» de leerlas (`FUN-S-48`, `permisos.js`).
    if let Some(c) = crate::pegar::carpeta_capturas() { cmd.env("MYCELIUM_PANEL_CAPTURAS", c); }
    // Con qué acción del motor (y su atajo) se pulsan los botones de otros mods.
    let atajos = pulsar::leer_atajos(proyectos::dir_claude().as_deref());
    cmd.env("MYCELIUM_PANEL_ATAJOS", pulsar::atajos_para_entorno(atajos.as_ref()));

    let lanzado = (|| -> Result<_, String> {
        let par = native_pty_system()
            .openpty(PtySize { rows: FILAS, cols: COLUMNAS, pixel_width: 0, pixel_height: 0 })
            .map_err(|e| format!("No se pudo crear la pseudo-terminal: {e}"))?;
        let child = par.slave.spawn_command(cmd).map_err(|e| format!("No se pudo iniciar Claude Code: {e}"))?;
        drop(par.slave);
        let reader = par.master.try_clone_reader().map_err(|e| format!("No se pudo leer la terminal: {e}"))?;
        let writer = par.master.take_writer().map_err(|e| format!("No se pudo escribir en la terminal: {e}"))?;
        Ok((par.master, child, reader, writer))
    })();
    let (master, mut child, reader, writer) = match lanzado {
        Ok(l) => l,
        Err(e) => {
            canal.quitar(&id);
            return Err(e);
        }
    };
    let killer = child.clone_killer();
    let arbol = child.process_id().and_then(arbol::Arbol::de);
    let etiqueta = ventana.label().to_string();
    let compartido = Arc::new(Mutex::new(Compartido { receptor: etiqueta.clone(), cruda: None, historial: Historial::default() }));

    // En el índice: de qué vault es y cuándo se creó (al retomar, se conserva).
    if let Ok(dir) = dir_datos(&app) {
        let _ = bloquear(&estado.0.indice).cambiar(&dir, |indice| {
            let e = indice.sesiones.entry(id.clone()).or_insert_with(|| registro::Entrada {
                vault: vault.clone(),
                creada: ahora_ms(),
                // El nombre elegido se recuerda: el primer mensaje no lo pisa.
                titulo_auto: nombre,
                ..Default::default()
            });
            let mut cambia = !e.panel;
            e.panel = true;
            if let Some((cuando, titulo)) = externa {
                if e.retomada.is_none() {
                    e.retomada = Some(cuando);
                    if e.titulo_auto.is_none() {
                        e.titulo_auto = titulo;
                    }
                    cambia = true;
                }
            }
            cambia
        });
    }

    bloquear(&estado.0.vivas).insert(
        id.clone(),
        Viva { ventana: etiqueta, master, writer, killer, arbol, compartido: compartido.clone() },
    );

    // Hilo lector: guarda la salida y, con la terminal cruda adjunta, la emite.
    // Sin ella, contesta las consultas de terminal (ver `respuestas_de_terminal`).
    {
        let app = app.clone();
        let compartido = compartido.clone();
        let estado_lector = estado.clone();
        let id_lector = id.clone();
        let id_terminal = format!("{PREFIJO_TERMINAL}{id}");
        let mut reader = reader;
        std::thread::spawn(move || {
            let mut buf = [0u8; 8192];
            let mut pendiente = Vec::new();
            // El final de la lectura anterior, si cortó una consulta a la mitad.
            let mut cola_consulta = String::new();
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        let datos = crate::terminal::decodificar(&mut pendiente, &buf[..n]);
                        if datos.is_empty() {
                            continue;
                        }
                        // Bajo el mismo candado que el adjuntar: lo que sale en
                        // vivo va siempre después del historial enviado.
                        let mut c = bloquear(&compartido);
                        c.historial.agregar(&datos);
                        if let Some(v) = c.cruda.clone() {
                            // La consulta la contesta el xterm de la terminal cruda.
                            cola_consulta.clear();
                            let _ = app.emit_to(v.as_str(), "terminal-datos", json!({ "id": id_terminal, "datos": datos }));
                        } else {
                            let respuesta = respuestas_de_terminal(&mut cola_consulta, &datos);
                            if !respuesta.is_empty() {
                                drop(c);
                                if let Some(v) = bloquear(&estado_lector.0.vivas).get_mut(&id_lector) {
                                    let _ = v.writer.write_all(respuesta.as_bytes()).and_then(|_| v.writer.flush());
                                }
                            }
                        }
                    }
                }
            }
        });
    }

    // Hilo de espera: al terminar el proceso, limpia y avisa.
    {
        let app = app.clone();
        let estado = estado.clone();
        let id = id.clone();
        std::thread::spawn(move || {
            let codigo = child.wait().map(|s| s.exit_code() as i64).unwrap_or(-1);
            terminada(&app, &estado, &id, codigo, &compartido);
        });
    }

    Ok(id)
}

/// Las consultas que se contestan (ver [`respuestas_de_terminal`]).
const CONSULTAS: [&str; 3] = ["\x1b[6n", "\x1b[c", "\x1b[0c"];

/// Lo que una terminal le contestaría a las consultas que aparecen en `datos`.
///
/// El PTY de la sesión no tiene terminal mientras nadie mira la cruda, y en
/// Windows **ConPTY pregunta la posición del cursor (`ESC[6n`) al arrancar y
/// no deja correr al programa hasta recibir la respuesta**: Claude Code quedaba
/// congelado antes de cargar el mod y la pestaña decía «El complemento no
/// respondió» hasta que alguien abría la terminal cruda, cuyo xterm sí contesta.
/// Se contesta lo mínimo que contesta xterm: la posición (`ESC[6n` → `ESC[1;1R`)
/// y los atributos del dispositivo (`ESC[c` / `ESC[0c` → un VT100 con opciones).
///
/// Una consulta puede llegar partida entre dos lecturas del PTY: `cola` guarda
/// el final de la anterior cuando es el principio de una consulta (a lo sumo 3
/// caracteres) y se antepone a la siguiente.
fn respuestas_de_terminal(cola: &mut String, datos: &str) -> String {
    let unido;
    let texto = if cola.is_empty() {
        datos
    } else {
        unido = format!("{cola}{datos}");
        unido.as_str()
    };
    let mut r = String::new();
    for _ in 0..texto.matches(CONSULTAS[0]).count() {
        r.push_str("\x1b[1;1R");
    }
    for _ in 0..(texto.matches(CONSULTAS[1]).count() + texto.matches(CONSULTAS[2]).count()) {
        r.push_str("\x1b[?1;2c");
    }
    // El sufijo más largo que es el principio (incompleto) de una consulta.
    let nueva = (1..=3)
        .rev()
        .filter(|&n| n <= texto.len() && texto.is_char_boundary(texto.len() - n))
        .map(|n| &texto[texto.len() - n..])
        .find(|fin| CONSULTAS.iter().any(|c| c.len() > fin.len() && c.starts_with(fin)))
        .unwrap_or("")
        .to_string();
    *cola = nueva;
    r
}

/// El proceso de una sesión terminó: fuera del mapa (eso cierra el PTY), fuera
/// del canal, y avisos a la ventana y a la terminal cruda.
fn terminada(app: &AppHandle, estado: &PanelState, id: &str, codigo: i64, compartido: &Arc<Mutex<Compartido>>) {
    let viva = bloquear(&estado.0.vivas).remove(id);
    // Se suelta fuera del candado: cerrar un ConPTY puede esperar al lector.
    drop(viva);
    if let Some(c) = canal_de(estado) {
        c.quitar(id);
    }
    bloquear(&estado.0.teclado).remove(id);
    let (receptor, cruda) = {
        let c = bloquear(compartido);
        (c.receptor.clone(), c.cruda.clone())
    };
    let descartada = descartar_si_no_se_uso(app, estado, id);
    emitir_a(app, &receptor, EVENTO_FIN, json!({ "sesion": id, "codigo": codigo, "descartada": descartada }));
    if let Some(v) = cruda {
        let _ = app.emit_to(v.as_str(), "terminal-salida", json!({ "id": format!("{PREFIJO_TERMINAL}{id}") }));
    }
}

/// Una sesión que terminó sin que nadie escribiera nada no queda guardada
/// (`FUN-S-53`): si Claude Code no la guardó, Mycelium tampoco. Devuelve si se
/// descartó.
fn descartar_si_no_se_uso(app: &AppHandle, estado: &PanelState, id: &str) -> bool {
    let Ok(dir) = dir_datos(app) else { return false };
    let Some(e) = bloquear(&estado.0.indice).leer(&dir).sesiones.get(id).cloned() else { return false };
    let proyecto = proyectos::dir_proyecto(&e.vault);
    if !registro::sin_usar(&dir, proyecto.as_deref(), &e.vault, id, &e) || registro::descartar(&dir, &e.vault, id).is_err() {
        return false;
    }
    let _ = bloquear(&estado.0.indice).cambiar(&dir, |i| i.sesiones.remove(id).is_some());
    true
}

/// Lo último que imprimió el PTY: los últimos [`TOPE_HISTORIAL`] bytes, en un
/// límite de carácter. Guarda hasta el doble y recorta de a mucho: antes, una
/// vez lleno, cada lectura del PTY movía los 256 KB enteros para quitar unos
/// pocos bytes del principio.
#[derive(Default)]
struct Historial(String);

impl Historial {
    fn agregar(&mut self, datos: &str) {
        self.0.push_str(datos);
        if self.0.len() > 2 * TOPE_HISTORIAL {
            let corte = inicio_de_cola(&self.0, TOPE_HISTORIAL);
            self.0.drain(..corte);
        }
    }

    /// Lo que se manda al adjuntar la terminal cruda.
    fn ver(&self) -> &str {
        &self.0[inicio_de_cola(&self.0, TOPE_HISTORIAL)..]
    }
}

/// Dónde empiezan los últimos `tope` bytes de `h`, corrido al próximo límite de carácter.
fn inicio_de_cola(h: &str, tope: usize) -> usize {
    if h.len() <= tope {
        return 0;
    }
    let mut corte = h.len() - tope;
    while !h.is_char_boundary(corte) {
        corte += 1;
    }
    corte
}

/// Si la ventana puede operar la sesión: la dueña o la que la adoptó.
fn con_permiso<T>(
    estado: &PanelState,
    etiqueta: &str,
    sesion: &str,
    f: impl FnOnce(&mut Viva) -> Result<T, String>,
) -> Result<T, String> {
    let mut vivas = bloquear(&estado.0.vivas);
    let v = vivas.get_mut(sesion).ok_or("Esa sesión ya no está abierta.")?;
    let receptor = bloquear(&v.compartido).receptor.clone();
    if v.ventana != etiqueta && receptor != etiqueta {
        return Err("Esa sesión es de otra ventana.".into());
    }
    f(v)
}

/// Encola una orden para el adaptador (`OrdenSesion`). Rust no la interpreta.
#[tauri::command]
pub fn claude_ordenar(ventana: tauri::Window, state: tauri::State<'_, PanelState>, sesion: String, orden: Value) -> Result<(), String> {
    if !orden.is_object() {
        return Err("La orden no es válida.".into());
    }
    con_permiso(&state, ventana.label(), &sesion, |_| Ok(()))?;
    let canal = canal_de(&state).ok_or("La sesión no está conectada a Mycelium.")?;
    let tipo = orden.get("orden").and_then(Value::as_str).unwrap_or_default();
    let id = orden.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    let ahora = Instant::now();
    match tipo {
        // El modo `!`: Rust guarda el comando, que es lo único que tecleará
        // como texto cuando el adaptador lo pida (`bash_teclas`, ver `bash.rs`).
        "bash" => {
            let comando = orden.get("comando").and_then(Value::as_str).unwrap_or_default().trim().to_string();
            bash::comando_valido(&comando)?;
            if id.is_empty() {
                return Err("La orden no es válida.".into());
            }
            bloquear(&state.0.teclado).entry(sesion.clone()).or_default().ordenar_bash(id.clone(), comando, ahora)?;
        }
        // Pulsar el botón de otro mod: el acorde se escribe una vez, cuando el
        // adaptador avise que lo armó (`mods_pulsar_listo`).
        // Cambiar el modo de permisos: el acorde de `chat:cycleMode` se escribe
        // cuando el adaptador lo pida (`modo_teclas`, ver `modo.rs`).
        "modo_permisos" => {
            if id.is_empty() {
                return Err("La orden no es válida.".into());
            }
            bloquear(&state.0.teclado).entry(sesion.clone()).or_default().ordenar_modo(id.clone(), ahora);
        }
        "mods_pulsar" => {
            if id.is_empty() {
                return Err("La orden no es válida.".into());
            }
            bloquear(&state.0.teclado).entry(sesion.clone()).or_default().ordenar_pulsar(id.clone(), ahora);
        }
        _ => {}
    }
    let r = canal.encolar(&sesion, orden);
    if r.is_err() {
        // No llegó al adaptador: no queda nada en curso.
        if let Some(t) = bloquear(&state.0.teclado).get_mut(&sesion) {
            t.respuesta(&json!({ "orden_id": id, "ok": false }));
        }
    }
    r
}

/// Termina la sesión: el token deja de valer y el proceso se mata. El aviso
/// (`panel-claude-fin`) llega cuando el proceso termina de verdad.
#[tauri::command]
pub fn claude_sesion_terminar(ventana: tauri::Window, state: tauri::State<'_, PanelState>, sesion: String) -> Result<(), String> {
    let r = con_permiso(&state, ventana.label(), &sesion, |v| {
        if let Some(a) = &v.arbol {
            a.matar();
        }
        v.killer.kill().map_err(|e| format!("No se pudo terminar la sesión: {e}"))
    });
    if r.is_ok() {
        if let Some(c) = canal_de(&state) {
            c.quitar(&sesion);
        }
        bloquear(&state.0.teclado).remove(&sesion);
    }
    r
}

/// Si la ventana `etiqueta` puede recibir los eventos de `sesion`, cuya dueña
/// es `duena`: la dueña misma (para traerla de vuelta), o la ventana
/// desprendida **de esa sesión** que salió de la dueña (`satelite`: la
/// sesión y la ventana de origen de la desprendida que llama, si lo es).
pub fn puede_adoptar(etiqueta: &str, sesion: &str, duena: &str, satelite: Option<(&str, &str)>) -> bool {
    etiqueta == duena || satelite.is_some_and(|(s, origen)| s == sesion && origen == duena)
}

/// Agregado al contrato, para «Desprender»: la ventana que llama pasa a
/// recibir los eventos de la sesión. Puede hacerlo la dueña o la ventana
/// desprendida de esa sesión (ver [`puede_adoptar`]). Si la que la adoptó se
/// cierra, los eventos vuelven a la dueña.
#[tauri::command]
pub fn claude_sesion_adoptar(ventana: tauri::Window, state: tauri::State<'_, PanelState>, sesion: String) -> Result<(), String> {
    let etiqueta = ventana.label().to_string();
    let satelite = crate::ventanas::satelite_de(&ventana);
    let mut vivas = bloquear(&state.0.vivas);
    let v = vivas.get_mut(&sesion).ok_or("Esa sesión ya no está abierta.")?;
    let de_satelite = satelite.as_ref().map(|s| (s.sesion.as_str(), s.origen.as_str()));
    if !puede_adoptar(&etiqueta, &sesion, &v.ventana, de_satelite) {
        return Err("Solo la ventana del vault o la ventana propia de esta sesión pueden mostrarla.".into());
    }
    bloquear(&v.compartido).receptor = etiqueta;
    Ok(())
}

/// Si `etiqueta` puede llevar `sesion` a una ventana propia: una sesión viva,
/// solo su dueña. Una que ya terminó se puede desprender para leerla (su
/// registro solo lo da `claude_registro`, que comprueba el vault).
pub fn puede_desprender(state: &PanelState, etiqueta: &str, sesion: &str) -> Result<(), String> {
    if !es_uuid(sesion) {
        return Err("El id de la sesión no es válido.".into());
    }
    match bloquear(&state.0.vivas).get(sesion) {
        Some(v) if v.ventana != etiqueta => Err("Esa sesión es de otra ventana.".into()),
        _ => Ok(()),
    }
}

/// `ResumenSesion` de `comandos.ts`.
#[derive(Serialize, Debug)]
pub struct ResumenSesion {
    id: String,
    titulo: String,
    creada: i64,
    actualizada: i64,
    viva: bool,
    origen: &'static str,
}

/// Las sesiones del vault: las del panel (con registro) y las anteriores de
/// Claude Code, de la más reciente a la más vieja.
#[tauri::command]
pub async fn claude_sesiones(ventana: tauri::Window, state: tauri::State<'_, PanelState>, vault: String) -> Result<Vec<ResumenSesion>, String> {
    let vault = crate::ventanas::base_de_ventana(&ventana, &vault)?;
    let dir = dir_datos(ventana.app_handle())?;
    let vivas: Vec<String> = bloquear(&state.0.vivas).keys().cloned().collect();
    let indice = bloquear(&state.0.indice).leer(&dir).clone();
    let estado = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let proyecto = proyectos::dir_proyecto(&vault);
        let migrados = migrar_renombres(proyecto.as_deref(), &vault, &indice, &vivas);
        if !migrados.is_empty() {
            let _ = bloquear(&estado.0.indice).cambiar(&dir, |i| {
                for (id, titulo) in &migrados {
                    if let Some(e) = i.sesiones.get_mut(id) {
                        e.titulo = None;
                        e.titulo_auto = titulo.clone().or(e.titulo_auto.take());
                    }
                }
                true
            });
        }
        descartar_sin_usar(&estado, &dir, proyecto.as_deref(), &vault);
        let indice = bloquear(&estado.0.indice).leer(&dir).clone();
        listar(&dir, proyecto.as_deref(), &vault, &indice, &vivas)
    })
    .await
    .map_err(|e| e.to_string())
}

/// Lo mínimo que tiene que tener una sesión sin proceso para darla por sin
/// usar al listar: mientras se lanza ya está en el índice y todavía no en `vivas`.
const EDAD_SIN_USAR_MS: i64 = 60_000;

/// Las sesiones de este vault que quedaron sin usar porque Mycelium se cerró
/// con ellas abiertas (`FUN-S-53`; las que terminan con la app abierta las
/// descarta `terminada`).
fn descartar_sin_usar(estado: &PanelState, dir: &Path, proyecto: Option<&Path>, vault: &str) {
    let ahora = ahora_ms();
    let indice = bloquear(&estado.0.indice).leer(dir).clone();
    let vivas: std::collections::HashSet<String> = bloquear(&estado.0.vivas).keys().cloned().collect();
    let salen: Vec<String> = indice
        .sesiones
        .iter()
        .filter(|(id, e)| !vivas.contains(*id) && ahora - e.creada > EDAD_SIN_USAR_MS && mycelium_vault::rutas::misma_ruta(&e.vault, vault))
        .filter(|(id, e)| !bloquear(&estado.0.creando).contains(*id) && registro::sin_usar(dir, proyecto, vault, id, e))
        .filter(|(id, e)| registro::descartar(dir, &e.vault, id).is_ok())
        .map(|(id, _)| id.clone())
        .collect();
    if !salen.is_empty() {
        let _ = bloquear(&estado.0.indice).cambiar(dir, |i| salen.iter().fold(false, |c, id| i.sesiones.remove(id).is_some() || c));
    }
}

/// Lleva a la sesión de Claude Code los nombres que el panel guardaba aparte
/// antes de `DEF-226` (`Entrada::titulo`): de las sesiones de este vault que no
/// están corriendo (con la sesión viva, Claude Code reescribe el suyo; se
/// migra en otra pasada). Devuelve las que hay que limpiar en el índice, con
/// el nombre si llegó a la transcripción (sin transcripción, no hay sesión que
/// renombrar y el nombre se descarta).
fn migrar_renombres(proyecto: Option<&Path>, vault: &str, indice: &registro::Indice, vivas: &[String]) -> Vec<(String, Option<String>)> {
    let mut out = Vec::new();
    for (id, e) in &indice.sesiones {
        let Some(titulo) = &e.titulo else { continue };
        if vivas.contains(id) || !mycelium_vault::rutas::misma_ruta(&e.vault, vault) {
            continue;
        }
        let transcripcion = proyecto.map(|p| p.join(format!("{id}.jsonl"))).filter(|t| t.is_file() && proyectos::es_del_vault(t, vault));
        match (proyecto, transcripcion) {
            (Some(p), Some(_)) => {
                let ya = proyectos::titulo_de_sesion(p, id).as_deref() == Some(titulo.as_str());
                // Si no se pudo escribir, queda para la próxima.
                if ya || proyectos::renombrar_transcripcion(p, id, titulo).is_ok() {
                    out.push((id.clone(), Some(titulo.clone())));
                }
            }
            _ => out.push((id.clone(), None)),
        }
    }
    out
}

/// `proyecto`: la carpeta de Claude Code del vault (`proyectos::dir_proyecto`).
fn listar(dir: &std::path::Path, proyecto: Option<&Path>, vault: &str, indice: &registro::Indice, vivas: &[String]) -> Vec<ResumenSesion> {
    let anteriores: HashMap<String, proyectos::Anterior> = proyecto
        .map(|d| proyectos::sesiones_de(d, vault))
        .unwrap_or_default()
        .into_iter()
        .map(|a| (a.id.clone(), a))
        .collect();
    let mut out = Vec::new();
    for (id, e) in &indice.sesiones {
        if !e.panel || !mycelium_vault::rutas::misma_ruta(&e.vault, vault) {
            continue;
        }
        let registro = registro::ruta_registro(dir, id);
        let mtime = std::fs::metadata(&registro)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64);
        let ant = anteriores.get(id);
        if mtime.is_none() && ant.is_none() && !vivas.contains(id) {
            continue;
        }
        let titulo = titulo_efectivo(ant.and_then(|a| a.titulo.clone()), e.titulo_auto.as_deref()).unwrap_or_else(|| "Nueva sesión".into());
        let actualizada = mtime.unwrap_or(e.creada).max(ant.map(|a| a.actualizada).unwrap_or(0));
        out.push(ResumenSesion { id: id.clone(), titulo, creada: e.creada, actualizada, viva: vivas.contains(id), origen: "panel" });
    }
    for (id, a) in &anteriores {
        if out.iter().any(|s| &s.id == id) {
            continue;
        }
        let titulo = a.titulo.clone().unwrap_or_else(|| "Sesión sin título".into());
        out.push(ResumenSesion {
            id: id.clone(),
            titulo,
            creada: a.creada,
            actualizada: a.actualizada,
            viva: vivas.contains(id),
            origen: "claude",
        });
    }
    out.sort_by(|a, b| b.actualizada.cmp(&a.actualizada));
    out
}

/// La conversación de una sesión para redibujarla: lo que haya en la
/// transcripción de Claude Code y el panel no tenga (ver [`historial_de`]),
/// traducido a eventos, seguido del registro del panel. Solo una sesión del
/// vault de esta ventana: la del índice si es de este vault, o una que no está
/// en el índice pero cuya transcripción está en la carpeta de proyecto del
/// vault y corrió en él (una anterior creada en la terminal, `DEF-215`). Una
/// que no cumple ninguna de las dos no se devuelve.
#[tauri::command]
pub async fn claude_registro(ventana: tauri::Window, state: tauri::State<'_, PanelState>, sesion: String) -> Result<Vec<Value>, String> {
    if !es_uuid(&sesion) {
        return Err("El id de la sesión no es válido.".into());
    }
    let dir = dir_datos(ventana.app_handle())?;
    let propio = crate::ventanas::vault_de_ventana(&ventana).ok_or("Esta ventana no tiene ningún vault abierto.")?;
    let entrada = bloquear(&state.0.indice).leer(&dir).sesiones.get(&sesion).cloned();
    if entrada.as_ref().is_some_and(|e| !mycelium_vault::rutas::misma_ruta(&e.vault, &propio)) {
        return Err("Esa sesión no es de este vault.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let transcripcion = transcripcion_del_vault(&propio, &sesion);
        if entrada.is_none() && transcripcion.is_none() {
            return Err("Esa sesión no es de este vault.".to_string());
        }
        let hay_registro = registro::ruta_registro(&dir, &sesion).exists();
        let mut eventos = match &transcripcion {
            Some(t) => match historial_de(entrada.as_ref(), hay_registro, || proyectos::primera_fecha(t)) {
                Some(hasta) => proyectos::leer_sesion(t, &propio, &sesion, hasta).map(|(e, _)| e).unwrap_or_default(),
                None => Vec::new(),
            },
            None => Vec::new(),
        };
        eventos.extend(registro::leer(&dir, &sesion)?);
        // Al final, el nombre de la sesión real (`DEF-226`): la vista rehecha
        // (al volver de la ventana propia, al reabrir) queda con él aunque el
        // registro no lo traiga o traiga uno viejo.
        let de_claude = transcripcion.as_deref().and_then(|t| t.parent()).and_then(|p| proyectos::titulo_de_sesion(p, &sesion));
        if let Some(titulo) = titulo_efectivo(de_claude, entrada.as_ref().and_then(|e| e.titulo_auto.as_deref())) {
            // Con la fecha del último evento: el nombre no mueve la sesión en la lista.
            let ts = eventos.iter().filter_map(|e| e.get("ts").and_then(Value::as_i64)).max();
            let ts = ts.unwrap_or_else(|| entrada.as_ref().map(|e| e.creada).unwrap_or(0));
            eventos.push(json!({ "tipo": "titulo", "titulo": titulo, "sesion": sesion, "ts": ts }));
        }
        Ok(eventos)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// La transcripción de un subagente, traducida a eventos.
#[tauri::command]
pub async fn claude_agente(ventana: tauri::Window, vault: String, sesion: String, agente: String) -> Result<Vec<Value>, String> {
    let vault = crate::ventanas::base_de_ventana(&ventana, &vault)?;
    if !es_uuid(&sesion) {
        return Err("El id de la sesión no es válido.".into());
    }
    let agente = proyectos::id_agente(&agente).ok_or("El id del subagente no es válido.")?.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = proyectos::dir_proyecto(&vault).ok_or("Claude Code no tiene sesiones guardadas para este vault.")?;
        proyectos::leer_agente(&dir, &vault, &sesion, &agente)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// El id de consola del PTY oculto, para abrirlo con la consola de siempre.
#[tauri::command]
pub fn claude_terminal_cruda(ventana: tauri::Window, state: tauri::State<'_, PanelState>, sesion: String) -> Result<String, String> {
    con_permiso(&state, ventana.label(), &sesion, |_| Ok(()))?;
    Ok(format!("{PREFIJO_TERMINAL}{sesion}"))
}

/// Renombra **la sesión de Claude Code** (`DEF-226`): el nombre es el que se
/// ve en `/resume` y en la terminal, y Mycelium no guarda uno propio.
///
/// - Viva: por el mismo camino que `/rename` (orden `renombrar` del
///   adaptador, que lo corre con `$.command.run`); con la sesión corriendo es
///   el único que vale, porque Claude Code vuelve a escribir el título que
///   tiene en memoria. El nombre nuevo vuelve en el lote del adaptador
///   (`titulo_de_lote`) y desde ahí a todas las ventanas.
/// - Parada: escribiendo en su transcripción lo mismo que Claude Code
///   ([`proyectos::renombrar_transcripcion`]), y avisando a todas las ventanas.
///
/// Solo una sesión del vault de esta ventana. Un nombre vacío no vale.
#[tauri::command]
pub fn claude_renombrar(ventana: tauri::Window, state: tauri::State<'_, PanelState>, sesion: String, titulo: String) -> Result<(), String> {
    if !es_uuid(&sesion) {
        return Err("El id de la sesión no es válido.".into());
    }
    let vault = crate::ventanas::vault_de_ventana(&ventana).ok_or("Esta ventana no tiene ningún vault abierto.")?;
    let dir = dir_datos(ventana.app_handle())?;
    let titulo = titulo.split_whitespace().collect::<Vec<_>>().join(" ");
    if titulo.is_empty() {
        return Err("El nombre de la sesión no puede quedar vacío.".into());
    }
    let titulo: String = titulo.chars().take(200).collect();
    let de = bloquear(&state.0.indice).leer(&dir).sesiones.get(&sesion).map(|e| e.vault.clone());
    if de.is_some_and(|v| !mycelium_vault::rutas::misma_ruta(&v, &vault)) {
        return Err("Esa sesión es de otro vault.".into());
    }
    if bloquear(&state.0.vivas).contains_key(&sesion) {
        con_permiso(&state, ventana.label(), &sesion, |_| Ok(()))?;
        let canal = canal_de(&state).ok_or("La sesión no está conectada a Mycelium.")?;
        let id = format!("renombrar-{}", ahora_ms());
        return canal.encolar(&sesion, json!({ "orden": "renombrar", "id": id, "titulo": titulo }));
    }
    let proyecto = transcripcion_del_vault(&vault, &sesion)
        .and_then(|t| t.parent().map(Path::to_path_buf))
        .ok_or("Claude Code todavía no guardó esta sesión: no hay nada que renombrar.")?;
    proyectos::renombrar_transcripcion(&proyecto, &sesion, &titulo)?;
    let _ = bloquear(&state.0.indice).cambiar(&dir, |indice| match indice.sesiones.get_mut(&sesion) {
        Some(e) => {
            e.titulo = None;
            e.titulo_auto = Some(titulo.clone());
            true
        }
        None => false,
    });
    avisar_titulo(ventana.app_handle(), &sesion, &titulo);
    Ok(())
}

// ── La terminal cruda, para `terminal.rs` ───────────────────────────────────

/// El id de sesión si `id` es el de una terminal cruda (`claude-<uuid>`).
pub fn sesion_de_terminal(id: &str) -> Option<&str> {
    id.strip_prefix(PREFIJO_TERMINAL).filter(|s| es_uuid(s))
}

/// `terminal_abrir` sobre una terminal cruda: la adjunta a la ventana, manda el
/// historial y desde ahí la salida en vivo.
pub fn terminal_adjuntar(app: &AppHandle, etiqueta: &str, sesion: &str, cols: u16, rows: u16) -> Result<(), String> {
    let estado = app.state::<PanelState>();
    con_permiso(&estado, etiqueta, sesion, |v| {
        let _ = v.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
        let mut c = bloquear(&v.compartido);
        c.cruda = Some(etiqueta.to_string());
        let historial = c.historial.ver();
        if !historial.is_empty() {
            let id = format!("{PREFIJO_TERMINAL}{sesion}");
            let _ = app.emit_to(etiqueta, "terminal-datos", json!({ "id": id, "datos": historial }));
        }
        Ok(())
    })
}

pub fn terminal_escribir(app: &AppHandle, etiqueta: &str, sesion: &str, datos: &str) -> Result<(), String> {
    let estado = app.state::<PanelState>();
    con_permiso(&estado, etiqueta, sesion, |v| {
        v.writer.write_all(datos.as_bytes()).map_err(|e| format!("No se pudo escribir en la terminal: {e}"))
    })
}

pub fn terminal_redimensionar(app: &AppHandle, etiqueta: &str, sesion: &str, cols: u16, rows: u16) -> Result<(), String> {
    let estado = app.state::<PanelState>();
    con_permiso(&estado, etiqueta, sesion, |v| {
        v.master
            .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .map_err(|e| format!("No se pudo redimensionar la terminal: {e}"))
    })
}

/// `terminal_cerrar` sobre una terminal cruda: la suelta, **sin** matar a
/// Claude. Solo la ventana que puede operar la sesión; una sesión que ya
/// terminó no tiene nada que soltar.
pub fn terminal_soltar(app: &AppHandle, etiqueta: &str, sesion: &str) -> Result<(), String> {
    let estado = app.state::<PanelState>();
    if !bloquear(&estado.0.vivas).contains_key(sesion) {
        return Ok(());
    }
    con_permiso(&estado, etiqueta, sesion, |v| {
        bloquear(&v.compartido).cruda = None;
        // De vuelta al tamaño de la terminal oculta, para que los mods vuelvan a
        // dibujar con su ancho (la consola lo había cambiado al adjuntarse).
        let _ = v.master.resize(PtySize { rows: FILAS, cols: COLUMNAS, pixel_width: 0, pixel_height: 0 });
        Ok(())
    })
}

// ── Ciclo de vida ───────────────────────────────────────────────────────────

/// Al cerrar una ventana o cambiar de vault: mueren sus sesiones (el aviso
/// llega por el hilo de espera), y las que había adoptado vuelven a su dueña.
pub fn cerrar_de_ventana(state: &PanelState, etiqueta: &str) {
    let canal = canal_de(state);
    let mut muertas = Vec::new();
    let mut vivas = bloquear(&state.0.vivas);
    for (id, v) in vivas.iter_mut() {
        let mut c = bloquear(&v.compartido);
        if v.ventana == etiqueta {
            muertas.push(id.clone());
            if let Some(canal) = &canal {
                canal.quitar(id);
            }
            if let Some(a) = &v.arbol {
                a.matar();
            }
            let _ = v.killer.kill();
        } else if c.receptor == etiqueta {
            c.receptor = v.ventana.clone();
        }
        if c.cruda.as_deref() == Some(etiqueta) {
            c.cruda = None;
        }
    }
    drop(vivas);
    let mut teclado = bloquear(&state.0.teclado);
    for id in muertas {
        teclado.remove(&id);
    }
    drop(teclado);
    bloquear(&state.0.claves).remove(etiqueta);
}

#[cfg(test)]
mod tests_terminal {
    use super::respuestas_de_terminal;

    fn una(datos: &str) -> String {
        respuestas_de_terminal(&mut String::new(), datos)
    }

    #[test]
    fn contesta_la_posicion_del_cursor_y_los_atributos() {
        assert_eq!(una("hola"), "");
        assert_eq!(una("\x1b[6n"), "\x1b[1;1R");
        assert_eq!(una("a\x1b[6nb\x1b[6n"), "\x1b[1;1R\x1b[1;1R");
        assert_eq!(una("\x1b[c"), "\x1b[?1;2c");
        assert_eq!(una("\x1b[0c\x1b[6n"), "\x1b[1;1R\x1b[?1;2c");
    }

    #[test]
    fn una_consulta_partida_entre_dos_lecturas_se_contesta_una_vez() {
        let consulta = "\x1b[6n";
        for corte in 1..4 {
            let mut cola = String::new();
            assert_eq!(respuestas_de_terminal(&mut cola, &format!("texto{}", &consulta[..corte])), "", "corte {corte}");
            assert_eq!(cola, &consulta[..corte]);
            assert_eq!(respuestas_de_terminal(&mut cola, &format!("{}más", &consulta[corte..])), "\x1b[1;1R", "corte {corte}");
            assert_eq!(cola, "");
        }
        // `ESC[` al final puede ser el principio de cualquiera de las tres.
        let mut cola = String::new();
        respuestas_de_terminal(&mut cola, "a\x1b[");
        assert_eq!(respuestas_de_terminal(&mut cola, "0c"), "\x1b[?1;2c");
        // Lo que no es el principio de una consulta no se guarda.
        respuestas_de_terminal(&mut cola, "ñ\x1b[5");
        assert_eq!(cola, "");
        // Una consulta completa al final no queda en la cola (no se contesta dos veces).
        assert_eq!(respuestas_de_terminal(&mut cola, "\x1b[6n"), "\x1b[1;1R");
        assert_eq!(respuestas_de_terminal(&mut cola, "n"), "");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_de_sesion_y_de_terminal() {
        let id = uuid_v4().unwrap();
        assert!(es_uuid(&id));
        assert_eq!(&id[14..15], "4");
        assert_ne!(uuid_v4().unwrap(), id);
        let t = format!("{PREFIJO_TERMINAL}{id}");
        assert_eq!(sesion_de_terminal(&t), Some(id.as_str()));
        assert_eq!(sesion_de_terminal("claude-x"), None);
        assert_eq!(sesion_de_terminal(&id), None);
    }

    #[test]
    fn el_historial_se_recorta_en_un_caracter() {
        let mut h = Historial::default();
        h.agregar(&"ñ".repeat(TOPE_HISTORIAL));
        assert!(h.ver().len() <= TOPE_HISTORIAL);
        assert!(h.ver().chars().all(|c| c == 'ñ'));
        h.agregar("fin");
        assert!(h.ver().ends_with("fin"));
        assert!(h.ver().len() <= TOPE_HISTORIAL);
        // Recorta de a mucho: nunca guarda más del doble.
        for _ in 0..100 {
            h.agregar(&"x".repeat(8192));
            assert!(h.0.len() <= 2 * TOPE_HISTORIAL);
            // Si el corte cae en una «ñ», la cola empieza en el carácter siguiente.
            assert!((TOPE_HISTORIAL - 1..=TOPE_HISTORIAL).contains(&h.ver().len()));
        }
        assert_eq!(h.ver().len(), TOPE_HISTORIAL);
        assert!(h.ver().chars().all(|c| c == 'x'));
    }

    #[test]
    fn cada_ventana_tiene_su_clave_de_eventos() {
        let estado = PanelState::default();
        let a = clave_de(&estado, "vault-1").unwrap();
        assert_eq!(a.len(), 64);
        assert_eq!(clave_de(&estado, "vault-1").unwrap(), a, "la misma mientras viva la ventana");
        assert_ne!(clave_de(&estado, "vault-2").unwrap(), a);
        cerrar_de_ventana(&estado, "vault-1");
        assert_ne!(clave_de(&estado, "vault-1").unwrap(), a, "al cerrarla se olvida");
    }

    #[test]
    fn solo_se_retoma_una_sesion_del_vault() {
        // En el índice: manda su vault, haya o no transcripción.
        assert!(puede_retomar(Some("Z:/V"), "z:/v/", false));
        assert!(!puede_retomar(Some("Z:/Otro"), "Z:/V", true));
        // Fuera del índice: solo con la transcripción en la carpeta del vault.
        assert!(puede_retomar(None, "Z:/V", true));
        assert!(!puede_retomar(None, "Z:/V", false));
        // Un id que no es uuid no arma la ruta de la transcripción.
        assert!(transcripcion_del_vault("Z:/V", "../x").is_none());
    }

    #[test]
    fn solo_la_duena_o_su_ventana_propia_adoptan() {
        let s = "11111111-1111-4111-8111-111111111111";
        let otra = "22222222-2222-4222-8222-222222222222";
        // La dueña, siempre.
        assert!(puede_adoptar("vault-1", s, "vault-1", None));
        // La ventana propia de esa sesión, salida de la dueña.
        assert!(puede_adoptar("claude-ventana-1", s, "vault-1", Some((s, "vault-1"))));
        // La ventana propia de otra sesión, o salida de otra ventana: no.
        assert!(!puede_adoptar("claude-ventana-1", s, "vault-1", Some((otra, "vault-1"))));
        assert!(!puede_adoptar("claude-ventana-1", s, "vault-1", Some((s, "vault-2"))));
        // Cualquier otra ventana (con vault, el selector, la captura): no.
        assert!(!puede_adoptar("vault-2", s, "vault-1", None));
        assert!(!puede_adoptar("main", s, "vault-1", None));
        assert!(!puede_adoptar("captura", s, "vault-1", None));
    }

    #[test]
    fn modo_solo_para_la_orden_en_curso_y_hasta_el_tope() {
        let ahora = Instant::now();
        let mut t = Teclado::default();
        let tecla = |o: &str| json!({"tipo":"modo_teclas","orden":o});
        // Sin orden de la pestaña, nada.
        assert_eq!(t.evento(&tecla("m1"), ahora), Tecla::Nada);
        t.ordenar_modo("m1".into(), ahora);
        assert_eq!(t.evento(&tecla("otra"), ahora), Tecla::Nada);
        for _ in 0..modo::TOPE_PULSACIONES {
            assert_eq!(t.evento(&tecla("m1"), ahora), Tecla::CambiarModo("m1".into()));
        }
        assert_eq!(t.evento(&tecla("m1"), ahora), Tecla::Nada, "pasado el tope");
        assert_eq!(t.evento(&tecla("m1"), ahora), Tecla::Nada, "y la orden se olvidó");
        // Con un permiso pendiente no se pulsa, y la orden se olvida.
        t.ordenar_modo("m2".into(), ahora);
        t.evento(&json!({"tipo":"permiso_pedido","permiso":"p"}), ahora);
        assert_eq!(t.evento(&tecla("m2"), ahora), Tecla::Nada);
        t.evento(&json!({"tipo":"permiso_resuelto","permiso":"p"}), ahora);
        assert_eq!(t.evento(&tecla("m2"), ahora), Tecla::Nada);
        // La respuesta del adaptador la cierra.
        t.ordenar_modo("m3".into(), ahora);
        t.respuesta(&json!({"orden_id":"m3","ok":true}));
        assert_eq!(t.evento(&tecla("m3"), ahora), Tecla::Nada);
    }

    /// La orden `bash` en un `Teclado`, con la secuencia de una ronda hasta el comando.
    fn teclado_con_bash(ahora: Instant) -> Teclado {
        let mut t = Teclado::default();
        t.ordenar_bash("b1".into(), "git status".into(), ahora).unwrap();
        for paso in ["salir", "modo", "texto"] {
            assert!(matches!(t.evento(&json!({"tipo":"bash_teclas","bash":"b1","paso":paso}), ahora), Tecla::Escribir(_)), "{paso}");
        }
        t
    }

    #[test]
    fn el_teclado_acepta_un_enter_por_orden() {
        let ahora = Instant::now();
        let mut t = teclado_con_bash(ahora);
        let enter = json!({"tipo":"bash_teclas","bash":"b1","paso":"enter"});
        assert_eq!(t.evento(&enter, ahora), Tecla::Escribir("\r".into()));
        // El segundo, en el mismo lote o en otro: nada, y la orden se descarta.
        assert_eq!(t.evento(&enter, ahora), Tecla::Nada);
        assert!(t.bash.is_none());
        assert_eq!(t.evento(&enter, ahora), Tecla::Nada);
        // Sin orden en curso, ningún paso teclea.
        let mut t = Teclado::default();
        for paso in ["salir", "modo", "texto", "enter"] {
            assert_eq!(t.evento(&json!({"tipo":"bash_teclas","bash":"b1","paso":paso}), ahora), Tecla::Nada);
        }
        // Otro id no toca la orden en curso.
        let mut t = teclado_con_bash(ahora);
        assert_eq!(t.evento(&json!({"tipo":"bash_teclas","bash":"otra","paso":"fin"}), ahora), Tecla::Nada);
        assert!(t.bash.is_some());
        // `fin`, la respuesta a la orden o el vencimiento la cierran.
        assert_eq!(t.evento(&json!({"tipo":"bash_teclas","bash":"b1","paso":"fin"}), ahora), Tecla::Nada);
        assert!(t.bash.is_none());
        let mut t = teclado_con_bash(ahora);
        t.respuesta(&json!({"orden_id":"b1","ok":true}));
        assert!(t.bash.is_none());
        let mut t = teclado_con_bash(ahora);
        assert_eq!(t.evento(&enter, ahora + bash::VIGENCIA), Tecla::Nada);
        assert!(t.bash.is_none());
    }

    #[test]
    fn una_orden_bash_a_la_vez_hasta_que_vence() {
        let ahora = Instant::now();
        let mut t = Teclado::default();
        t.ordenar_bash("b1".into(), "ls".into(), ahora).unwrap();
        assert!(t.ordenar_bash("b2".into(), "ls".into(), ahora).is_err());
        assert!(t.ordenar_bash("b2".into(), "ls".into(), ahora + bash::VIGENCIA).is_ok());
        // Una orden que no llegó al adaptador no queda en curso.
        t.respuesta(&json!({"orden_id":"b2","ok":false}));
        assert!(t.ordenar_bash("b3".into(), "ls".into(), ahora).is_ok());
    }

    #[test]
    fn con_un_permiso_pendiente_no_se_teclea() {
        let ahora = Instant::now();
        let mut t = Teclado::default();
        t.ordenar_bash("b1".into(), "ls".into(), ahora).unwrap();
        t.evento(&json!({"tipo":"bash_teclas","bash":"b1","paso":"salir"}), ahora);
        t.evento(&json!({"tipo":"permiso_pedido","permiso":"perm-1"}), ahora);
        assert_eq!(t.evento(&json!({"tipo":"bash_teclas","bash":"b1","paso":"modo"}), ahora), Tecla::Nada);
        assert!(t.bash.is_none(), "la orden se descarta");
        // Tampoco la pulsación de un botón.
        t.ordenar_pulsar("p1".into(), ahora);
        assert_eq!(t.evento(&json!({"tipo":"mods_pulsar_listo","pulsar":"p1","accion":"a"}), ahora), Tecla::Nada);
        // Resuelto el permiso, sí.
        t.evento(&json!({"tipo":"permiso_resuelto","permiso":"perm-1"}), ahora);
        assert!(t.sin_permisos());
        t.ordenar_pulsar("p2".into(), ahora);
        assert_eq!(
            t.evento(&json!({"tipo":"mods_pulsar_listo","pulsar":"p2","accion":"a"}), ahora),
            Tecla::Pulsar { pulsar: "p2".into(), accion: "a".into() }
        );
    }

    #[test]
    fn con_una_pregunta_de_claude_pendiente_no_se_teclea() {
        // DEF-229: la pregunta abre un diálogo en la terminal oculta, como un permiso.
        let ahora = Instant::now();
        let mut t = Teclado::default();
        t.evento(&json!({"tipo":"pregunta","pregunta":"preg-1"}), ahora);
        assert!(!t.sin_permisos());
        t.ordenar_pulsar("p1".into(), ahora);
        assert_eq!(t.evento(&json!({"tipo":"mods_pulsar_listo","pulsar":"p1","accion":"a"}), ahora), Tecla::Nada);
        // Un permiso con el mismo id no la resuelve.
        t.evento(&json!({"tipo":"permiso_resuelto","permiso":"preg-1"}), ahora);
        assert!(!t.sin_permisos());
        t.evento(&json!({"tipo":"pregunta_resuelta","pregunta":"preg-1"}), ahora);
        assert!(t.sin_permisos());
    }

    #[test]
    fn la_pulsacion_solo_con_su_orden_y_una_vez() {
        let ahora = Instant::now();
        let listo = |id: &str| json!({"tipo":"mods_pulsar_listo","pulsar":id,"accion":"app:diffFileListDown"});
        let mut t = Teclado::default();
        // Sin `mods_pulsar` mandado por la pestaña: nada.
        assert_eq!(t.evento(&listo("p1"), ahora), Tecla::Nada);
        t.ordenar_pulsar("p1".into(), ahora);
        assert_eq!(t.evento(&listo("otra"), ahora), Tecla::Nada);
        assert!(matches!(t.evento(&listo("p1"), ahora), Tecla::Pulsar { .. }));
        assert_eq!(t.evento(&listo("p1"), ahora), Tecla::Nada, "una sola vez");
        // Vencida.
        t.ordenar_pulsar("p2".into(), ahora);
        assert_eq!(t.evento(&listo("p2"), ahora + VIGENCIA_PULSAR), Tecla::Nada);
        // Terminada o rechazada antes de armarse.
        t.ordenar_pulsar("p3".into(), ahora);
        t.evento(&json!({"tipo":"mods_pulsar_fin","pulsar":"p3","ok":false}), ahora);
        assert_eq!(t.evento(&listo("p3"), ahora), Tecla::Nada);
        t.ordenar_pulsar("p4".into(), ahora);
        t.respuesta(&json!({"orden_id":"p4","ok":true}));
        assert!(matches!(t.evento(&listo("p4"), ahora), Tecla::Pulsar { .. }), "el acuse de armado no la cierra");
        t.ordenar_pulsar("p5".into(), ahora);
        t.respuesta(&json!({"orden_id":"p5","ok":false,"error":"ocupado"}));
        assert_eq!(t.evento(&listo("p5"), ahora), Tecla::Nada);
    }

    #[test]
    fn listar_mezcla_panel_y_anteriores() {
        let dir = std::env::temp_dir().join(format!("mic-panel-listar-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let a = "11111111-1111-4111-8111-111111111111";
        let b = "22222222-2222-4222-8222-222222222222";
        let c = "33333333-3333-4333-8333-333333333333";
        registro::agregar(&dir, a, &[json!({"tipo":"hola"})]).unwrap();
        let mut indice = registro::Indice::default();
        indice.sesiones.insert(a.into(), registro::Entrada { vault: "Z:/V".into(), titulo_auto: Some("Auto".into()), panel: true, creada: 1, ..Default::default() });
        // De otro vault: no sale.
        registro::agregar(&dir, b, &[json!({"tipo":"hola"})]).unwrap();
        indice.sesiones.insert(b.into(), registro::Entrada { vault: "Z:/Otro".into(), panel: true, creada: 1, ..Default::default() });
        // Renombrada pero sin registro ni proceso: no sale.
        indice.sesiones.insert(c.into(), registro::Entrada { vault: "Z:/V".into(), titulo: Some("R".into()), panel: true, creada: 1, ..Default::default() });
        let l = listar(&dir, None, "z:/v/", &indice, &[a.to_string()]);
        assert_eq!(l.len(), 1, "{l:?}");
        assert_eq!((l[0].id.as_str(), l[0].titulo.as_str(), l[0].viva, l[0].origen), (a, "Auto", true, "panel"));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// `DEF-215`: retomar una anterior de la terminal no saca a las demás de la
    /// lista, y la retomada conserva el título de Claude Code.
    #[test]
    fn listar_antes_y_despues_de_retomar_una_anterior() {
        let base = std::env::temp_dir().join(format!("mic-panel-listar-retomar-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (dir, proyecto) = (base.join("datos"), base.join("proyecto"));
        std::fs::create_dir_all(&proyecto).unwrap();
        let x = "44444444-4444-4444-8444-444444444444";
        let y = "55555555-5555-4555-8555-555555555555";
        for (id, titulo) in [(x, "Investigar el grafo"), (y, "Revisar la bandeja")] {
            std::fs::write(
                proyecto.join(format!("{id}.jsonl")),
                format!(
                    "{{\"type\":\"user\",\"cwd\":\"Z:\\\\V\",\"timestamp\":\"2026-11-01T10:00:00.000Z\",\"message\":{{\"role\":\"user\",\"content\":\"hola\"}}}}\n{{\"type\":\"ai-title\",\"aiTitle\":\"{titulo}\"}}\n"
                ),
            )
            .unwrap();
        }
        let mut indice = registro::Indice::default();
        let antes = listar(&dir, Some(&proyecto), "Z:/V", &indice, &[]);
        let ids: HashSet<&str> = antes.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, HashSet::from([x, y]));
        assert!(antes.iter().all(|s| s.origen == "claude" && !s.viva));

        // Lo que deja `claude_sesion_crear` al retomar `x`, y el primer lote del panel.
        indice.sesiones.insert(
            x.into(),
            registro::Entrada {
                vault: "Z:/V".into(),
                panel: true,
                creada: 5,
                retomada: Some(5),
                titulo_auto: proyectos::titulo_de_sesion(&proyecto, x),
                ..Default::default()
            },
        );
        let lote = [json!({"tipo":"hola"}), json!({"tipo":"mensaje_usuario","texto":"sigue"})];
        assert_eq!(registro::titulo_del_lote(&lote, indice.sesiones[x].titulo_auto.as_deref()), None, "el primer mensaje no la renombra");
        registro::agregar(&dir, x, &lote).unwrap();
        let despues = listar(&dir, Some(&proyecto), "Z:/V", &indice, &[x.to_string()]);
        assert_eq!(despues.len(), 2, "{despues:?}");
        let rx = despues.iter().find(|s| s.id == x).unwrap();
        assert_eq!((rx.titulo.as_str(), rx.viva, rx.origen), ("Investigar el grafo", true, "panel"));
        let ry = despues.iter().find(|s| s.id == y).unwrap();
        assert_eq!((ry.titulo.as_str(), ry.viva, ry.origen), ("Revisar la bandeja", false, "claude"));
        // Y al terminar, sigue en la lista.
        let terminada = listar(&dir, Some(&proyecto), "Z:/V", &indice, &[]);
        assert_eq!(terminada.len(), 2);
        let _ = std::fs::remove_dir_all(base);
    }

    /// `DEF-226`: el nombre de un lote del mod.
    #[test]
    fn el_nombre_de_un_lote_es_el_de_claude_code() {
        let tipos = |l: &[Value]| l.iter().map(|e| e["tipo"].as_str().unwrap_or("").to_string()).collect::<Vec<_>>();
        let nunca = || -> Option<String> { panic!("no hacía falta leer la transcripción") };
        // Sesión nueva: el primer mensaje es el nombre provisional, sin leer nada.
        let mut l = vec![json!({"tipo":"mensaje_usuario","texto":"Revisa la bandeja"})];
        assert_eq!(nombre_del_lote(&mut l, None, nunca).as_deref(), Some("Revisa la bandeja"));
        // La pista del mod con el primer mensaje: sin nombre en Claude Code, provisional.
        let mut l = vec![json!({"tipo":"mensaje_usuario","texto":"m"}), json!({"tipo":"titulo","titulo":"Revisa"})];
        assert_eq!(nombre_del_lote(&mut l, None, || None).as_deref(), Some("Revisa"));
        assert_eq!(tipos(&l), ["mensaje_usuario"], "el `titulo` del mod sale del lote");
        // Al terminar el turno, Claude Code ya puso su `ai-title`: manda.
        let mut l = vec![json!({"tipo":"turno_fin"})];
        assert_eq!(nombre_del_lote(&mut l, Some("Revisa"), || Some("Revisar la bandeja".into())).as_deref(), Some("Revisar la bandeja"));
        // Retomada y renombrada: el `titulo` del mod con el primer mensaje no la pisa.
        let mut l = vec![json!({"tipo":"hola"}), json!({"tipo":"mensaje_usuario","texto":"sigue"}), json!({"tipo":"titulo","titulo":"sigue"})];
        assert_eq!(nombre_del_lote(&mut l, Some("Mi nombre"), || Some("Mi nombre".into())), None);
        assert_eq!(tipos(&l), ["hola", "mensaje_usuario"]);
        // Aunque el índice no la recuerde (una retomada de antes), gana Claude Code.
        let mut l = vec![json!({"tipo":"hola"}), json!({"tipo":"titulo","titulo":"sigue"})];
        assert_eq!(nombre_del_lote(&mut l, None, || Some("Mi nombre".into())).as_deref(), Some("Mi nombre"));
        // Un `/rename` en la terminal: la pista vacía del mod hace leer el nombre nuevo.
        let mut l = vec![json!({"tipo":"titulo","titulo":""})];
        assert_eq!(nombre_del_lote(&mut l, Some("Viejo"), || Some("Nuevo".into())).as_deref(), Some("Nuevo"));
        assert!(l.is_empty());
        // Lo que no cambia nada no lee la transcripción.
        let mut l = vec![json!({"tipo":"texto","delta":"x"}), json!({"tipo":"mensaje_usuario","texto":"otro"})];
        assert_eq!(nombre_del_lote(&mut l, Some("Viejo"), nunca), None);
        assert_eq!(titulo_efectivo(None, None), None);
        assert_eq!(titulo_efectivo(Some("C".into()), Some("R")).as_deref(), Some("C"));
    }

    /// `DEF-226`: la lista muestra el nombre de Claude Code, no uno del panel,
    /// y los renombres que el panel guardaba aparte se llevan a la sesión real.
    #[test]
    fn la_lista_muestra_el_nombre_de_claude_code_y_migra_los_renombres_viejos() {
        let base = std::env::temp_dir().join(format!("mic-panel-nombre-real-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (dir, proyecto) = (base.join("datos"), base.join("proyecto"));
        std::fs::create_dir_all(&proyecto).unwrap();
        let x = "66666666-6666-4666-8666-666666666666";
        let viva = "77777777-7777-4777-8777-777777777777";
        let sin = "88888888-8888-4888-8888-888888888888";
        for id in [x, viva] {
            std::fs::write(
                proyecto.join(format!("{id}.jsonl")),
                "{\"type\":\"user\",\"cwd\":\"Z:\\\\V\",\"message\":{\"role\":\"user\",\"content\":\"hola\"}}\n{\"type\":\"ai-title\",\"aiTitle\":\"De la IA\"}\n",
            )
            .unwrap();
        }
        let mut indice = registro::Indice::default();
        for id in [x, viva, sin] {
            registro::agregar(&dir, id, &[json!({"tipo":"hola"})]).unwrap();
            let e = registro::Entrada { vault: "Z:/V".into(), titulo: Some("Del panel".into()), titulo_auto: Some("Recordado".into()), panel: true, creada: 1, ..Default::default() };
            indice.sesiones.insert(id.into(), e);
        }
        // Sin migrar, el renombre guardado aparte ya no se muestra.
        let l = listar(&dir, Some(&proyecto), "Z:/V", &indice, &[viva.to_string()]);
        let titulo = |l: &[ResumenSesion], id: &str| l.iter().find(|s| s.id == id).unwrap().titulo.clone();
        assert_eq!(titulo(&l, x), "De la IA");
        assert_eq!(titulo(&l, sin), "Recordado", "sin transcripción, el último recordado");
        // La migración: la parada se renombra en Claude Code; la viva espera; sin transcripción, se descarta.
        let mut m = migrar_renombres(Some(&proyecto), "Z:/V", &indice, &[viva.to_string()]);
        m.sort();
        assert_eq!(m, vec![(x.to_string(), Some("Del panel".to_string())), (sin.to_string(), None)]);
        assert_eq!(proyectos::titulo_de_sesion(&proyecto, x).as_deref(), Some("Del panel"));
        assert_eq!(proyectos::titulo_de_sesion(&proyecto, viva).as_deref(), Some("De la IA"));
        // Otra pasada no la vuelve a escribir.
        let largo = std::fs::metadata(proyecto.join(format!("{x}.jsonl"))).unwrap().len();
        migrar_renombres(Some(&proyecto), "Z:/V", &indice, &[viva.to_string()]);
        assert_eq!(std::fs::metadata(proyecto.join(format!("{x}.jsonl"))).unwrap().len(), largo);
        let _ = std::fs::remove_dir_all(base);
    }

    /// `DEF-215`: qué parte de la transcripción de Claude Code va antes del registro.
    #[test]
    fn que_historial_se_trae_de_claude_code() {
        let e = |panel: bool, creada: i64, retomada: Option<i64>| registro::Entrada {
            vault: "Z:/V".into(),
            panel,
            creada,
            retomada,
            ..Default::default()
        };
        let nunca = || -> Option<i64> { panic!("no hacía falta leer la transcripción") };
        // Una anterior sin entrada: toda.
        assert_eq!(historial_de(None, false, nunca), Some(None));
        // Retomada por el panel: lo de antes.
        assert_eq!(historial_de(Some(&e(true, 100, Some(900_000))), true, nunca), Some(Some(900_000)));
        // Solo renombrada (sin registro del panel): toda.
        assert_eq!(historial_de(Some(&e(false, 100, None)), false, nunca), Some(None));
        // Lanzada por el panel: su transcripción empieza después de crearla; nada.
        assert_eq!(historial_de(Some(&e(true, 1_000_000, None)), true, || Some(1_000_500)), None);
        assert_eq!(historial_de(Some(&e(true, 1_000_000, None)), true, || None), None);
        // Retomada con la 2.10.0 (sin `retomada`): empieza mucho antes; lo de antes de crearla.
        assert_eq!(historial_de(Some(&e(true, 1_000_000, None)), true, || Some(1)), Some(Some(1_000_000)));
    }
}
