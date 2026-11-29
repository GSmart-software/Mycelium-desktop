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
mod lanzar;
pub mod proyectos;
mod pulsar;
pub mod registro;

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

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
    /// El `!` que se está tecleando en cada sesión (orden `bash`): sesión → (id
    /// de la orden, comando). Lo único que Rust teclea como texto (ver `bash.rs`).
    bash: Mutex<HashMap<String, (String, String)>>,
}

/// Estado gestionado por Tauri.
#[derive(Default, Clone)]
pub struct PanelState(Arc<Interior>);

fn bloquear<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// `<datos de la app>/panel-claude`.
fn dir_datos<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo resolver la carpeta de datos: {e}"))?
        .join("panel-claude"))
}

/// El mod de Claude Code, **copiado** a `<datos de la app>/panel-claude/mod-claude`.
///
/// El original está en los recursos de la app instalada o, en desarrollo, en
/// `src-tauri/recursos/mod-claude`. No se usa en su lugar porque Claude Code,
/// lanzado con `--plugin-dir`, **escribe dentro de la carpeta del plugin**
/// (`.claude-plugin/types/`, un `tsconfig.json`): en Program Files no puede, y
/// en desarrollo ensuciaría el repo. Se vuelve a copiar en cada lanzamiento
/// (son unos pocos KB), así una actualización de Mycelium trae su mod.
fn ruta_mod<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let instalado = app.path().resource_dir().ok().map(|r| r.join("recursos").join("mod-claude"));
    let desarrollo = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("recursos").join("mod-claude");
    let origen = instalado.into_iter().chain([desarrollo]).find(|p| p.join(".claude-plugin").is_dir())?;
    let destino = dir_datos(app).ok()?.join("mod-claude");
    for sub in [".claude-plugin", "hooks"] {
        if copiar_carpeta(&origen.join(sub), &destino.join(sub)).is_err() {
            return None;
        }
    }
    Some(destino)
}

/// Copia los archivos de `origen` a `destino` (sin bajar a subcarpetas que el
/// motor genera, como `types/`).
fn copiar_carpeta(origen: &Path, destino: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(destino)?;
    for e in std::fs::read_dir(origen)? {
        let e = e?;
        if e.file_type()?.is_file() {
            std::fs::copy(e.path(), destino.join(e.file_name()))?;
        }
    }
    Ok(())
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
        for e in &eventos {
            match e.get("tipo").and_then(Value::as_str) {
                Some("mods_pulsar_listo") => pulsar_en_terminal(&self.app, sesion, e),
                Some("bash_teclas") => bash_en_terminal(&self.app, sesion, e),
                _ => {}
            }
        }
        if let Ok(dir) = dir_datos(&self.app) {
            let _ = registro::agregar(&dir, sesion, &eventos);
            // El índice está en memoria: un lote sin título nuevo no toca el disco.
            let estado = self.app.state::<PanelState>();
            let _ = bloquear(&estado.0.indice).cambiar(&dir, |indice| {
                let Some(entrada) = indice.sesiones.get_mut(sesion) else { return false };
                match registro::titulo_del_lote(&eventos, entrada.titulo_auto.as_deref()) {
                    Some(t) => {
                        entrada.titulo_auto = Some(t);
                        true
                    }
                    None => false,
                }
            });
        }
        if let Some(r) = self.receptor(sesion) {
            let _ = self.app.emit_to(r.as_str(), EVENTO_EVENTOS, json!({ "sesion": sesion, "eventos": eventos }));
        }
    }

    fn respuestas(&self, sesion: &str, respuestas: Vec<Value>) {
        if let Some(r) = self.receptor(sesion) {
            let _ = self.app.emit_to(r.as_str(), EVENTO_RESPUESTAS, json!({ "sesion": sesion, "respuestas": respuestas }));
        }
    }
}

// ── Pulsar los botones de otros mods (ver `pulsar.rs`) ─────────────────────

/// Margen entre que el adaptador devolvió el árbol con el botón armado y que se
/// escribe el atajo: el motor lo dibuja después de que el hook responde. Las
/// pruebas pulsaron aun sin margen; este cubre una máquina cargada.
const MARGEN_PULSAR: std::time::Duration = std::time::Duration::from_millis(100);

/// `mods_pulsar_listo { pulsar, accion }`: el adaptador armó el botón de otro
/// mod con `accion`. Se escribe en el PTY el acorde que la persona tiene para
/// esa acción (leído ahora de `keybindings.json`, por si lo cambió durante la
/// sesión), si está en la lista cerrada. Si no hay forma, no se escribe nada y
/// el adaptador recibe `mods_pulsar_cancelar` (que termina en `mods_pulsar_fin`
/// con `sin_atajo`). El resultado de una pulsación llega como `mods_pulsar_fin`.
///
/// En otro hilo: aquí se está dentro del manejo de `/eventos`, y el canal y el
/// PTY tienen sus candados.
fn pulsar_en_terminal(app: &AppHandle, sesion: &str, evento: &Value) {
    let Some(id) = evento.get("pulsar").and_then(Value::as_str).map(str::to_string) else {
        return;
    };
    let accion = evento.get("accion").and_then(Value::as_str).unwrap_or("app:diffFileListDown").to_string();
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
        if let Some(v) = bloquear(&estado.0.vivas).get_mut(&sesion) {
            let _ = v.writer.write_all(bytes.as_bytes()).and_then(|_| v.writer.flush());
        };
    });
}

// ── El modo `!` (ver `bash.rs`) ─────────────────────────────────────────────

/// `bash_teclas { bash, paso }`: el adaptador pide teclear un paso del `!` que
/// está corriendo. Solo vale para la orden `bash` que la pestaña mandó a esta
/// sesión (mismo id), y solo los pasos de la lista cerrada; `fin` la olvida.
/// En otro hilo, como `pulsar_en_terminal`.
fn bash_en_terminal(app: &AppHandle, sesion: &str, evento: &Value) {
    let (Some(id), Some(paso)) = (evento.get("bash").and_then(Value::as_str), evento.get("paso").and_then(Value::as_str)) else {
        return;
    };
    let estado = app.state::<PanelState>();
    let bytes = {
        let mut pendientes = bloquear(&estado.0.bash);
        let Some((pedido, comando)) = pendientes.get(sesion) else { return };
        if pedido != id {
            return;
        }
        let bytes = bash::bytes_de(paso, comando);
        if paso == "fin" {
            pendientes.remove(sesion);
        }
        bytes
    };
    let Some(bytes) = bytes else { return };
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
}

/// Lanza Claude Code en un PTY oculto y devuelve el id de la sesión. Retomar
/// una sesión que ya está viva devuelve su id sin lanzar otra.
#[tauri::command]
pub async fn claude_sesion_crear(
    ventana: tauri::Window,
    state: tauri::State<'_, PanelState>,
    opciones: OpcionesSesion,
) -> Result<String, String> {
    let vault = crate::ventanas::base_de_ventana(&ventana, &opciones.vault)?;
    let app = ventana.app_handle().clone();
    let estado = state.inner().clone();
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
    }
    let modelo = opciones.modelo.as_deref().map(str::trim).filter(|m| !m.is_empty());
    if modelo.is_some_and(|m| !lanzar::modelo_valido(m)) {
        return Err("El nombre del modelo no es válido.".into());
    }
    let claude = lanzar::ubicar_claude().ok_or("No se encontró Claude Code en este equipo.")?;
    let mod_claude = ruta_mod(&app).ok_or("No se encontró el complemento de Claude dentro de Mycelium (mod-claude).")?;
    let retomar = opciones.retomar.is_some();
    let id = match opciones.retomar {
        Some(r) => r,
        None => uuid_v4()?,
    };

    let (canal, puerto) = asegurar_servidor(&app, &estado).await?;
    let token = canal.registrar(&id)?;

    let (programa, mut args) = lanzar::programa(&claude);
    args.extend(lanzar::argumentos(&id, retomar, &mod_claude, modelo));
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
                ..Default::default()
            });
            let cambia = !e.panel;
            e.panel = true;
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
    let (receptor, cruda) = {
        let c = bloquear(compartido);
        (c.receptor.clone(), c.cruda.clone())
    };
    let _ = app.emit_to(receptor.as_str(), EVENTO_FIN, json!({ "sesion": id, "codigo": codigo }));
    if let Some(v) = cruda {
        let _ = app.emit_to(v.as_str(), "terminal-salida", json!({ "id": format!("{PREFIJO_TERMINAL}{id}") }));
    }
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
    // El modo `!`: Rust guarda el comando, que es lo único que tecleará como
    // texto cuando el adaptador lo pida (`bash_teclas`, ver `bash.rs`).
    if orden.get("orden").and_then(Value::as_str) == Some("bash") {
        let id = orden.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        let comando = orden.get("comando").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        bash::comando_valido(&comando)?;
        if id.is_empty() {
            return Err("La orden no es válida.".into());
        }
        bloquear(&state.0.bash).insert(sesion.clone(), (id, comando));
    }
    canal.encolar(&sesion, orden)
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
    }
    r
}

/// Agregado al contrato, para «Desprender»: la ventana que llama pasa a
/// recibir los eventos de la sesión. Puede hacerlo la dueña (para traerla de
/// vuelta) o una ventana sin vault propio (la desprendida). Si la que la
/// adoptó se cierra, los eventos vuelven a la dueña.
#[tauri::command]
pub fn claude_sesion_adoptar(ventana: tauri::Window, state: tauri::State<'_, PanelState>, sesion: String) -> Result<(), String> {
    let etiqueta = ventana.label().to_string();
    let sin_vault = crate::ventanas::vault_de_ventana(&ventana).is_none();
    let mut vivas = bloquear(&state.0.vivas);
    let v = vivas.get_mut(&sesion).ok_or("Esa sesión ya no está abierta.")?;
    if v.ventana != etiqueta && !sin_vault {
        return Err("Solo la ventana del vault o una ventana desprendida pueden mostrar esta sesión.".into());
    }
    bloquear(&v.compartido).receptor = etiqueta;
    Ok(())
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
    tauri::async_runtime::spawn_blocking(move || listar(&dir, &vault, &indice, &vivas))
        .await
        .map_err(|e| e.to_string())
}

fn listar(dir: &std::path::Path, vault: &str, indice: &registro::Indice, vivas: &[String]) -> Vec<ResumenSesion> {
    let anteriores: HashMap<String, proyectos::Anterior> = proyectos::dir_proyecto(vault)
        .map(|d| proyectos::sesiones_de(&d, vault))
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
        let titulo = e
            .titulo
            .clone()
            .or_else(|| e.titulo_auto.clone())
            .or_else(|| ant.and_then(|a| a.titulo.clone()))
            .unwrap_or_else(|| "Nueva sesión".into());
        let actualizada = mtime.unwrap_or(e.creada).max(ant.map(|a| a.actualizada).unwrap_or(0));
        out.push(ResumenSesion { id: id.clone(), titulo, creada: e.creada, actualizada, viva: vivas.contains(id), origen: "panel" });
    }
    for (id, a) in &anteriores {
        if out.iter().any(|s| &s.id == id) {
            continue;
        }
        let titulo = indice
            .sesiones
            .get(id)
            .and_then(|e| e.titulo.clone())
            .or_else(|| a.titulo.clone())
            .unwrap_or_else(|| "Sesión sin título".into());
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

/// Los eventos registrados de una sesión del panel. Solo los de una sesión
/// del vault de esta ventana: una sesión que no figura en el índice (o con el
/// índice roto o borrado) no se devuelve, porque no se puede saber de qué vault es.
#[tauri::command]
pub async fn claude_registro(ventana: tauri::Window, state: tauri::State<'_, PanelState>, sesion: String) -> Result<Vec<Value>, String> {
    if !es_uuid(&sesion) {
        return Err("El id de la sesión no es válido.".into());
    }
    let dir = dir_datos(ventana.app_handle())?;
    let propio = crate::ventanas::vault_de_ventana(&ventana).ok_or("Esta ventana no tiene ningún vault abierto.")?;
    let de = bloquear(&state.0.indice).leer(&dir).sesiones.get(&sesion).map(|e| e.vault.clone());
    if !de.is_some_and(|v| mycelium_vault::rutas::misma_ruta(&v, &propio)) {
        return Err("Esa sesión no es de este vault.".into());
    }
    tauri::async_runtime::spawn_blocking(move || registro::leer(&dir, &sesion))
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

/// Escribe texto crudo en el PTY (responder lo que Claude espera en la terminal).
#[tauri::command]
pub fn claude_escribir_crudo(ventana: tauri::Window, state: tauri::State<'_, PanelState>, sesion: String, datos: String) -> Result<(), String> {
    con_permiso(&state, ventana.label(), &sesion, |v| {
        v.writer.write_all(datos.as_bytes()).and_then(|_| v.writer.flush()).map_err(|e| format!("No se pudo escribir en la terminal: {e}"))
    })
}

/// Renombra la sesión en el índice del panel (vacío: vuelve al título automático).
#[tauri::command]
pub fn claude_renombrar(ventana: tauri::Window, state: tauri::State<'_, PanelState>, sesion: String, titulo: String) -> Result<(), String> {
    if !es_uuid(&sesion) {
        return Err("El id de la sesión no es válido.".into());
    }
    let vault = crate::ventanas::vault_de_ventana(&ventana).ok_or("Esta ventana no tiene ningún vault abierto.")?;
    let dir = dir_datos(ventana.app_handle())?;
    let titulo = titulo.split_whitespace().collect::<Vec<_>>().join(" ");
    let titulo: Option<String> = (!titulo.is_empty()).then(|| titulo.chars().take(200).collect());
    bloquear(&state.0.indice).cambiar(&dir, |indice| {
        let e = indice
            .sesiones
            .entry(sesion)
            .or_insert_with(|| registro::Entrada { vault, creada: ahora_ms(), ..Default::default() });
        e.titulo = titulo;
        true
    })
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

/// `terminal_cerrar` sobre una terminal cruda: la suelta, **sin** matar a Claude.
pub fn terminal_soltar(app: &AppHandle, sesion: &str) {
    let estado = app.state::<PanelState>();
    let vivas = bloquear(&estado.0.vivas);
    if let Some(v) = vivas.get(sesion) {
        bloquear(&v.compartido).cruda = None;
        // De vuelta al tamaño de la terminal oculta, para que los mods vuelvan a
        // dibujar con su ancho (la consola lo había cambiado al adjuntarse).
        let _ = v.master.resize(PtySize { rows: FILAS, cols: COLUMNAS, pixel_width: 0, pixel_height: 0 });
    }
}

// ── Ciclo de vida ───────────────────────────────────────────────────────────

/// Al cerrar una ventana o cambiar de vault: mueren sus sesiones (el aviso
/// llega por el hilo de espera), y las que había adoptado vuelven a su dueña.
pub fn cerrar_de_ventana(state: &PanelState, etiqueta: &str) {
    let canal = canal_de(state);
    let mut vivas = bloquear(&state.0.vivas);
    for (id, v) in vivas.iter_mut() {
        let mut c = bloquear(&v.compartido);
        if v.ventana == etiqueta {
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
        let l = listar(&dir, "z:/v/", &indice, &[a.to_string()]);
        assert_eq!(l.len(), 1, "{l:?}");
        assert_eq!((l[0].id.as_str(), l[0].titulo.as_str(), l[0].viva, l[0].origen), (a, "Auto", true, "panel"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
