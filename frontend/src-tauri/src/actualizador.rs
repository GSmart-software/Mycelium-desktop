//! Autoactualización asistida (`FUN-L-14`) y selección de versión (`FUN-M-16`).
//!
//! Toda la lógica del updater vive en Rust y NO en el webview, por dos motivos:
//!
//! 1. `UpdaterBuilder::version_comparator` —lo único que permite instalar una
//!    versión ANTERIOR sin salirse del plugin oficial— solo existe del lado
//!    Rust: el comando JS del plugin no lo expone.
//! 2. La petición del manifiesto la hace `reqwest`, no `fetch`, así que no
//!    interviene ninguna política de navegador (no hay CORS que configurar en
//!    el bucket).
//!
//! El estado del updater (última comprobación, versión omitida, versión fijada,
//! endpoint propio, modo desarrollador) vive en `actualizador.json` dentro del
//! config-dir de la app, **no** en las preferencias del vault: la comprobación
//! ocurre al arrancar —cuando puede no haber ningún vault abierto— y "omití la
//! 1.4.0" es una decisión de la instalación, no de un vault concreto. Es el
//! mismo criterio y el mismo mecanismo que `vault_config.rs`.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

const ARCHIVO: &str = "actualizador.json";

/// Marcador de la clave pública en `tauri.conf.json`. Mientras la config siga
/// teniendo este valor, el updater queda **desactivado con un mensaje claro**:
/// sin clave real no se puede verificar nada, y arrancar la descarga para morir
/// al verificar la firma sería peor que no ofrecerla. Se cambia una sola vez,
/// con la salida de `npx tauri signer generate` (ver
/// `docs/procesos/Publicar una version.md`).
const CLAVE_SIN_CONFIGURAR: &str = "SIN-CONFIGURAR-generar-con-npx-tauri-signer-generate";

/// Host del endpoint de ejemplo. `.invalid` es un TLD reservado (RFC 2606) que
/// por definición nunca resuelve: si alguien olvida cambiarlo, el updater no
/// habla con nada de nadie. Se detecta por subcadena para no depender de la URL
/// completa.
const HOST_SIN_CONFIGURAR: &str = ".invalid";

/// Nombre del manifiesto dentro de la carpeta de cada versión publicada. Es el
/// MISMO formato que `latest.json` (el plugin no distingue): publicar una
/// versión es escribir el manifiesto dos veces, en la raíz y en su carpeta.
const MANIFIESTO: &str = "latest.json";

/// Índice de versiones publicadas que lee el modo desarrollador (`FUN-M-16`,
/// `FUN-S-36`).
const INDICE_VERSIONES: &str = "versions.json";

// ── Configuración persistida ────────────────────────────────────────────────

/// Contenido de `actualizador.json`. Todos los campos son opcionales o tienen
/// default para que una config vieja (o ausente) siga siendo válida.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
struct ConfigUpdater {
    /// Comprobación automática diaria al arrancar. Por defecto activada.
    #[serde(default = "verdadero")]
    auto: bool,
    /// Fecha local (`AAAA-MM-DD`) de la última comprobación. La calcula el
    /// frontend: el huso horario del usuario es del webview, no de Rust.
    #[serde(default)]
    ultima_comprobacion: Option<String>,
    /// Versión que el usuario decidió omitir ("Omitir esta versión").
    #[serde(default)]
    version_omitida: Option<String>,
    /// Versión instalada a mano desde el modo desarrollador. Mientras esté puesta,
    /// NO se comprueba nada automáticamente (`FUN-M-16`, criterio 17).
    #[serde(default)]
    version_fijada: Option<String>,
    /// Endpoint propio que sustituye al compilado (bucket de pruebas, cambio de
    /// dominio). `None` → se usa el de `tauri.conf.json`.
    #[serde(default)]
    endpoint: Option<String>,
    /// Modo desarrollador (`FUN-S-36`): se activa con el comando oculto `>dev`
    /// de la paleta. Persistente y global a la app. Hasta la 2.4 se llamaba
    /// «modo avanzado» (siete clics en el número de versión, `FUN-M-16`) y se
    /// guardaba como `avanzado`: el alias lee esos archivos, así quien lo tenía
    /// encendido sigue con el modo desarrollador encendido.
    #[serde(default, alias = "avanzado")]
    dev: bool,
}

fn verdadero() -> bool {
    true
}

impl Default for ConfigUpdater {
    fn default() -> Self {
        Self {
            auto: true,
            ultima_comprobacion: None,
            version_omitida: None,
            version_fijada: None,
            endpoint: None,
            dev: false,
        }
    }
}

fn ruta_config(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("No se pudo resolver el config-dir: {e}"))?;
    Ok(dir.join(ARCHIVO))
}

/// Lee la config (archivo ausente o corrupto → defaults). Pura, testeable.
fn leer_config(archivo: &Path) -> ConfigUpdater {
    std::fs::read_to_string(archivo)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

/// Escribe la config (crea el config-dir si falta). Pura, testeable.
fn escribir_config(archivo: &Path, cfg: &ConfigUpdater) -> Result<(), String> {
    if let Some(padre) = archivo.parent() {
        std::fs::create_dir_all(padre)
            .map_err(|e| format!("No se pudo crear el config-dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    std::fs::write(archivo, json)
        .map_err(|e| format!("No se pudo guardar la config del updater: {e}"))
}

/// Aplica una mutación sobre la config y la persiste.
fn mutar(app: &tauri::AppHandle, f: impl FnOnce(&mut ConfigUpdater)) -> Result<(), String> {
    let archivo = ruta_config(app)?;
    let mut cfg = leer_config(&archivo);
    f(&mut cfg);
    escribir_config(&archivo, &cfg)
}

// ── Lectura de la config compilada (tauri.conf.json) ────────────────────────

/// Clave pública y primer endpoint tal como quedaron **compilados** dentro del
/// binario. Devuelve `("", "")` si el bloque `plugins.updater` no existe.
fn config_compilada(app: &tauri::AppHandle) -> (String, String) {
    let Some(updater) = app.config().plugins.0.get("updater") else {
        return (String::new(), String::new());
    };
    let clave = updater
        .get("pubkey")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    let endpoint = updater
        .get("endpoints")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    (clave, endpoint)
}

/// Motivo por el que el updater no puede funcionar, o `None` si está listo.
/// Es lo que hace que la app **degrade con elegancia**: sin clave o sin bucket
/// no revienta ni falla en silencio, lo dice en Configuración.
fn motivo_desactivado(clave: &str, endpoint: &str) -> Option<String> {
    if clave.is_empty() || clave == CLAVE_SIN_CONFIGURAR {
        return Some(
            "No hay clave pública de firma configurada, así que no se puede verificar \
             ninguna actualización. Genérala con «npx tauri signer generate» y pega la \
             pública en tauri.conf.json (plugins.updater.pubkey). Ver «Publicar una \
             versión» en la documentación."
                .into(),
        );
    }
    if endpoint.is_empty() || endpoint.contains(HOST_SIN_CONFIGURAR) {
        return Some(
            "No hay servidor de actualizaciones configurado (el endpoint compilado sigue \
             siendo el de ejemplo)."
                .into(),
        );
    }
    None
}

// ── Tipos que ve el frontend ────────────────────────────────────────────────

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EstadoUpdater {
    /// `true` si hay clave y endpoint reales: solo entonces se comprueba nada.
    pub habilitado: bool,
    /// Por qué NO está habilitado (texto para mostrar en Configuración).
    pub motivo: Option<String>,
    pub version_actual: String,
    /// Endpoint que se usa de verdad (el propio si lo hay, si no el compilado).
    pub endpoint: String,
    /// El compilado, para poder volver a él.
    pub endpoint_defecto: String,
    pub endpoint_personalizado: bool,
    /// `true` solo en la build de desarrollo: en producción el servidor es
    /// siempre el compilado y Configuración no ofrece cambiarlo.
    pub endpoint_editable: bool,
    pub auto: bool,
    pub ultima_comprobacion: Option<String>,
    pub version_omitida: Option<String>,
    pub version_fijada: Option<String>,
    pub dev: bool,
}

/// Una actualización disponible, tal como la anuncia el manifiesto.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct InfoActualizacion {
    pub version: String,
    pub version_actual: String,
    /// Markdown de las notas de la release (lo renderiza el motor de Mycelium).
    pub notas: Option<String>,
    /// Fecha de publicación en ISO-8601, si el manifiesto la trae.
    pub fecha: Option<String>,
}

/// Una versión publicada según `versions.json` (modo desarrollador, `FUN-M-16`).
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct VersionPublicada {
    pub version: String,
    pub fecha: Option<String>,
    pub notas: Option<String>,
    /// URL absoluta del manifiesto de ESA versión, ya resuelta.
    pub manifiesto: String,
}

/// Forma cruda de `versions.json`. `manifest` es opcional: si falta se asume
/// `<version>/latest.json`, que es lo que produce el proceso de publicación.
#[derive(Deserialize, Debug)]
struct EntradaVersiones {
    version: String,
    #[serde(default, alias = "pub_date", alias = "pubDate")]
    fecha: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    manifest: Option<String>,
}

#[derive(Deserialize, Debug)]
struct IndiceVersiones {
    #[serde(default)]
    versions: Vec<EntradaVersiones>,
}

/// Progreso de descarga que se emite al webview (`updater-progreso`).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progreso {
    descargado: u64,
    /// `null` si el servidor no manda `Content-Length`.
    total: Option<u64>,
}

/// Paquete ya descargado y **con la firma verificada**, a la espera de que el
/// usuario confirme la instalación. Se guarda entre comandos porque instalar
/// cierra la app: descargar y decidir tienen que poder ocurrir por separado
/// (mientras baja, el usuario sigue trabajando).
#[derive(Default)]
pub struct DescargaState(pub Mutex<Option<(Update, Vec<u8>)>>);

// ── Utilidades de URL ───────────────────────────────────────────────────────

/// Base del bucket a partir del endpoint: todo menos el último segmento.
/// `https://x/y/latest.json` → `https://x/y/`.
fn base_de(endpoint: &str) -> String {
    match endpoint.rfind('/') {
        Some(i) => endpoint[..=i].to_string(),
        None => format!("{endpoint}/"),
    }
}

/// Resuelve una referencia del índice: absoluta se respeta, relativa se cuelga
/// de la base. Así, cambiar de dominio no obliga a reescribir `versions.json`.
fn resolver(base: &str, referencia: &str) -> String {
    if referencia.starts_with("http://") || referencia.starts_with("https://") {
        referencia.to_string()
    } else {
        format!("{base}{}", referencia.trim_start_matches('/'))
    }
}

/// ¿Se puede cambiar el servidor de actualizaciones? Solo en la build de
/// desarrollo: en producción el servidor es siempre el compilado, así que un
/// script en la webview no tiene cómo redirigir la comprobación diaria ni las
/// notas que muestra el diálogo de actualización.
const ENDPOINT_EDITABLE: bool = cfg!(debug_assertions);

/// El endpoint que se usa: el guardado solo si la build lo permite; si no, el
/// compilado (un valor guardado por una build de desarrollo, o por una versión
/// anterior, se ignora). Pura, testeable.
fn endpoint_elegido(guardado: Option<&str>, compilado: &str, editable: bool) -> String {
    match guardado {
        Some(g) if editable => g.to_string(),
        _ => compilado.to_string(),
    }
}

/// Endpoint efectivo + comprobación de que el updater está utilizable.
fn endpoint_efectivo(app: &tauri::AppHandle) -> Result<String, String> {
    let (clave, compilado) = config_compilada(app);
    let cfg = leer_config(&ruta_config(app)?);
    let endpoint = endpoint_elegido(cfg.endpoint.as_deref(), &compilado, ENDPOINT_EDITABLE);
    if let Some(motivo) = motivo_desactivado(&clave, &endpoint) {
        return Err(motivo);
    }
    Ok(endpoint)
}

// ── Comandos ────────────────────────────────────────────────────────────────

/// Estado completo del updater. Es lo primero que consulta el frontend: si
/// `habilitado` es `false`, no se hace ninguna petición de red.
#[tauri::command]
pub fn updater_estado(app: tauri::AppHandle) -> Result<EstadoUpdater, String> {
    let (clave, compilado) = config_compilada(&app);
    let cfg = leer_config(&ruta_config(&app)?);
    let endpoint = endpoint_elegido(cfg.endpoint.as_deref(), &compilado, ENDPOINT_EDITABLE);
    let motivo = motivo_desactivado(&clave, &endpoint);
    Ok(EstadoUpdater {
        habilitado: motivo.is_none(),
        motivo,
        version_actual: app.package_info().version.to_string(),
        endpoint,
        endpoint_defecto: compilado,
        endpoint_personalizado: ENDPOINT_EDITABLE && cfg.endpoint.is_some(),
        endpoint_editable: ENDPOINT_EDITABLE,
        auto: cfg.auto,
        ultima_comprobacion: cfg.ultima_comprobacion,
        version_omitida: cfg.version_omitida,
        version_fijada: cfg.version_fijada,
        dev: cfg.dev,
    })
}

/// Activa/desactiva la comprobación automática diaria.
#[tauri::command]
pub fn updater_set_auto(app: tauri::AppHandle, valor: bool) -> Result<(), String> {
    mutar(&app, |c| c.auto = valor)
}

/// ¿Está encendido el modo desarrollador? Lo consultan otros módulos que solo
/// permiten algo con él encendido (`devtools::alternar_devtools` con `forzar`).
pub fn modo_dev_activo<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> bool {
    app.path()
        .app_config_dir()
        .map(|d| leer_config(&d.join(ARCHIVO)).dev)
        .unwrap_or(false)
}

// ── Cambios sensibles ───────────────────────────────────────────────────────
//
// Encender el modo desarrollador (habilita bajar de versión) y fijar una
// versión (apaga la comprobación diaria) son configuración de seguridad: si
// bastara un `invoke`, cualquier script en la webview los cambiaría de forma
// persistente. Por eso pasan por un diálogo nativo que abre Rust y que la
// webview no puede contestar. Volver al valor seguro (apagar, soltar la
// fijación) no pide nada. Esos comandos devuelven `true` si el cambio se
// aplicó y `false` si el usuario lo canceló. El servidor de actualizaciones
// no se puede cambiar en producción (`ENDPOINT_EDITABLE`).

/// Normaliza y valida un endpoint pedido. `None` = el compilado. Solo `https`
/// con host: ni `http`, ni `file:`, ni una ruta local. Pura, testeable.
fn validar_endpoint(valor: Option<&str>, compilado: &str) -> Result<Option<String>, String> {
    let Some(v) = valor.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    let url = tauri::Url::parse(v).map_err(|_| format!("«{v}» no es una URL válida."))?;
    if url.scheme() != "https" || url.host_str().map_or(true, str::is_empty) {
        return Err("El servidor de actualizaciones tiene que ser una URL https:// (el updater \
                    rechaza el transporte inseguro y las rutas locales)."
            .into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("La URL del servidor no puede llevar usuario ni contraseña.".into());
    }
    // El oficial se guarda como «sin endpoint propio»: es volver al valor seguro.
    Ok(if v == compilado { None } else { Some(v.to_string()) })
}

/// ¿Este cambio necesita la confirmación nativa? Solo lo que se aleja del
/// valor seguro y no es lo que ya está guardado. Pura, testeable.
fn pide_confirmacion_dev(actual: bool, pedido: bool) -> bool {
    pedido && !actual
}

fn pide_confirmacion_fijar(actual: Option<&str>, pedida: Option<&str>) -> bool {
    pedida.is_some() && pedida != actual
}

/// Activa/desactiva el modo desarrollador (comando oculto `>dev`, `FUN-S-36`).
/// Encenderlo pide confirmación nativa.
#[tauri::command]
pub async fn updater_set_dev(ventana: tauri::Window, valor: bool) -> Result<bool, String> {
    let app = ventana.app_handle().clone();
    let actual = leer_config(&ruta_config(&app)?).dev;
    if pide_confirmacion_dev(actual, valor) {
        let ok = crate::dialogos::confirmar_nativo(
            &ventana,
            "¿Encender el modo desarrollador?",
            "Permite instalar versiones anteriores de Mycelium y abrir las herramientas \
             de desarrollo en cualquier vault.\n\n\
             Enciéndelo solo si lo pediste tú."
                .into(),
            "Encender",
        )
        .await;
        if !ok {
            return Ok(false);
        }
    }
    mutar(&app, |c| c.dev = valor)?;
    Ok(true)
}

/// Fija un endpoint propio (o `null` para volver al compilado). Solo en la
/// build de desarrollo (ver `ENDPOINT_EDITABLE`). Se valida acá para que un
/// pegado con un espacio no se descubra recién al comprobar.
#[tauri::command]
pub fn updater_set_endpoint(app: tauri::AppHandle, valor: Option<String>) -> Result<(), String> {
    if !ENDPOINT_EDITABLE {
        return Err("Solo en la versión de desarrollo.".into());
    }
    let (_, compilado) = config_compilada(&app);
    let limpio = validar_endpoint(valor.as_deref(), &compilado)?;
    mutar(&app, |c| c.endpoint = limpio)
}

/// Guarda la versión que el usuario decidió omitir (o `null` para olvidarla).
#[tauri::command]
pub fn updater_omitir_version(
    app: tauri::AppHandle,
    version: Option<String>,
) -> Result<(), String> {
    mutar(&app, |c| c.version_omitida = version)
}

/// Fija (o suelta, con `null`) la versión elegida a mano. Con una versión
/// fijada NO se comprueba nada al arrancar, así que fijarla pide confirmación
/// nativa; soltarla, no.
#[tauri::command]
pub async fn updater_fijar_version(
    ventana: tauri::Window,
    version: Option<String>,
) -> Result<bool, String> {
    let app = ventana.app_handle().clone();
    let version = version.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    if let Some(v) = &version {
        semver::Version::parse(v).map_err(|_| format!("«{v}» no es un número de versión."))?;
    }
    let actual = leer_config(&ruta_config(&app)?).version_fijada;
    if pide_confirmacion_fijar(actual.as_deref(), version.as_deref()) {
        let v = version.clone().unwrap_or_default();
        let ok = crate::dialogos::confirmar_nativo(
            &ventana,
            "¿Quedarte en esta versión?",
            format!(
                "Mycelium quedará fijo en la versión {v} y dejará de buscar actualizaciones \
                 al arrancar, incluidas las de seguridad, hasta que la sueltes en \
                 Configuración."
            ),
            "Fijar",
        )
        .await;
        if !ok {
            return Ok(false);
        }
    }
    mutar(&app, |c| c.version_fijada = version)?;
    Ok(true)
}

/// Anota que hoy ya se comprobó. La fecha (`AAAA-MM-DD`) la calcula el frontend
/// con el huso del usuario, que es el que importa para "una vez al día".
#[tauri::command]
pub fn updater_marcar_comprobacion(app: tauri::AppHandle, fecha: String) -> Result<(), String> {
    mutar(&app, |c| c.ultima_comprobacion = Some(fecha))
}

/// Consulta el manifiesto y devuelve la actualización si hay una MÁS NUEVA.
/// `Ok(None)` = ya se está en la última. Un fallo de red devuelve `Err`, y es
/// el frontend el que decide callarlo (arranque) o mostrarlo (botón manual).
#[tauri::command]
pub async fn updater_buscar(app: tauri::AppHandle) -> Result<Option<InfoActualizacion>, String> {
    let endpoint = endpoint_efectivo(&app)?;
    let actual = app.package_info().version.to_string();
    let update = construir(&app, &endpoint, None).await?;
    Ok(update.map(|u| InfoActualizacion {
        version: u.version.clone(),
        version_actual: actual,
        notas: u.body.clone(),
        // La fecha sale del JSON crudo y no de `u.date` para no arrastrar el
        // crate `time` solo por formatearla: el manifiesto ya la trae en ISO.
        fecha: u
            .raw_json
            .get("pub_date")
            .and_then(|v| v.as_str())
            .map(str::to_string),
    }))
}

/// Lista lo publicado según `versions.json` (modo desarrollador, `FUN-M-16`).
#[tauri::command]
pub async fn updater_versiones(app: tauri::AppHandle) -> Result<Vec<VersionPublicada>, String> {
    let endpoint = endpoint_efectivo(&app)?;
    let base = base_de(&endpoint);
    let indice = pedir_json::<IndiceVersiones>(&format!("{base}{INDICE_VERSIONES}")).await?;
    Ok(indice
        .versions
        .into_iter()
        .map(|e| {
            // Sin `manifest`, la convención: `<base>/<version>/latest.json`. Y
            // si lo trae, se resuelve contra la base, así que mudar el bucket
            // no obliga a reescribir el índice entero.
            let manifiesto = match &e.manifest {
                Some(m) => resolver(&base, m),
                None => format!("{base}{}/{MANIFIESTO}", e.version),
            };
            VersionPublicada {
                version: e.version,
                fecha: e.fecha,
                notas: e.notes,
                manifiesto,
            }
        })
        .collect())
}

/// Descarga el paquete y **verifica su firma**, sin instalar nada. Emite
/// `updater-progreso` mientras baja. Con `version`, baja esa versión concreta
/// (aunque sea anterior a la instalada); sin ella, la última.
#[tauri::command]
pub async fn updater_descargar(
    app: tauri::AppHandle,
    version: Option<String>,
    manifiesto: Option<String>,
    estado: tauri::State<'_, DescargaState>,
) -> Result<(), String> {
    let endpoint = endpoint_efectivo(&app)?;
    let objetivo = version.clone().map(|v| (v, manifiesto));
    let update = construir(&app, &endpoint, objetivo)
        .await?
        .ok_or_else(|| match version {
            // Puede ser que el manifiesto anuncie otra o que la pedida no sea más
            // nueva que la instalada y no se permita bajar (`version_aceptable`).
            Some(v) => format!(
                "No se puede instalar la versión {v}: el manifiesto no la anuncia o no \
                 es más nueva que la instalada."
            ),
            None => "No hay ninguna versión más nueva que la instalada.".to_string(),
        })?;

    let app_evt = app.clone();
    let mut descargado: u64 = 0;
    let bytes = update
        .download(
            move |trozo, total| {
                descargado += trozo as u64;
                let _ = app_evt.emit("updater-progreso", Progreso { descargado, total });
            },
            || {},
        )
        .await
        .map_err(|e| format!("No se pudo descargar la actualización: {e}"))?;

    *estado.0.lock().unwrap() = Some((update, bytes));
    Ok(())
}

/// Instala el paquete ya descargado. **No vuelve**: el plugin lanza el
/// instalador y termina el proceso. El frontend tiene que haber vaciado los
/// guardados pendientes ANTES de llamar acá.
#[tauri::command]
pub fn updater_instalar(estado: tauri::State<'_, DescargaState>) -> Result<(), String> {
    let paquete = estado.0.lock().unwrap().take();
    let (update, bytes) =
        paquete.ok_or_else(|| "No hay ninguna actualización descargada.".to_string())?;
    update
        .install(bytes)
        .map_err(|e| format!("No se pudo instalar la actualización: {e}"))
}

/// Descarta el paquete descargado (el usuario cerró el diálogo sin instalar).
#[tauri::command]
pub fn updater_descartar(estado: tauri::State<'_, DescargaState>) -> Result<(), String> {
    *estado.0.lock().unwrap() = None;
    Ok(())
}

// ── Motor ───────────────────────────────────────────────────────────────────

/// Decide si el updater acepta la versión `remota` estando instalada `actual`.
///
/// - Sin `pedida` (la búsqueda normal): solo una MAYOR que la instalada.
/// - Con `pedida` (elegir versión): tiene que ser exactamente esa, y además,
///   **fuera del modo desarrollador**, mayor que la instalada. Bajar de versión
///   —o reinstalar la misma— queda solo para el modo desarrollador: sin este
///   control, cualquiera que llegara a invocar `updater_descargar` con una
///   versión vieja (firmada, pero quizá con fallos ya corregidos) la instalaba.
///
/// El control vive acá y no en la UI porque el comando es lo que se expone al
/// webview: la UI solo esconde el selector.
fn version_aceptable(
    actual: &semver::Version,
    remota: &semver::Version,
    pedida: Option<&str>,
    dev: bool,
) -> bool {
    match pedida {
        None => remota > actual,
        Some(pedida) => remota.to_string() == pedida && (dev || remota > actual),
    }
}

/// Construye el `Update` a partir del manifiesto que toque.
///
/// - Sin `version`: el manifiesto raíz y solo una versión MAYOR que la
///   instalada (lo mismo que el `>` por defecto del plugin, dicho explícito).
/// - Con `version`: el manifiesto de esa carpeta y exactamente esa versión. El
///   `version_comparator` **sustituye por completo** al `>` por defecto, que es
///   lo que permite bajar de versión sin salirse del plugin —solo en modo
///   desarrollador, ver `version_aceptable`—; el instalador NSIS lo admite
///   porque `bundle.windows.allowDowngrades` vale su default (`true`).
async fn construir(
    app: &tauri::AppHandle,
    endpoint: &str,
    objetivo: Option<(String, Option<String>)>,
) -> Result<Option<Update>, String> {
    let (url, pedida) = match objetivo {
        Some((v, manifiesto)) => {
            let url = manifiesto
                .unwrap_or_else(|| format!("{}{v}/{MANIFIESTO}", base_de(endpoint)));
            (url, Some(v))
        }
        None => (endpoint.to_string(), None),
    };
    let url = tauri::Url::parse(&url).map_err(|e| format!("Endpoint inválido ({url}): {e}"))?;

    let mut builder = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| format!("Endpoint rechazado: {e}"))?;

    let dev = leer_config(&ruta_config(app)?).dev;
    builder = builder.version_comparator(move |actual, remota| {
        version_aceptable(&actual, &remota.version, pedida.as_deref(), dev)
    });

    builder
        .build()
        .map_err(|e| format!("No se pudo preparar el updater: {e}"))?
        .check()
        .await
        .map_err(|e| format!("No se pudo consultar el servidor de actualizaciones: {e}"))
}

/// GET + JSON con el mismo cliente TLS que usa el plugin. Se usa solo para
/// `versions.json`, que el plugin no conoce.
async fn pedir_json<T: serde::de::DeserializeOwned>(url: &str) -> Result<T, String> {
    // `reqwest` viene con `rustls-no-provider` (lo fija el plugin del updater),
    // así que el backend criptográfico NO se autoinstala: hay que fijar el del
    // proceso antes del primer TLS o falla al conectar. El plugin hace lo mismo
    // en su `check()`; acá se repite porque esta petición puede ser la primera.
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    let respuesta = reqwest::Client::builder()
        .build()
        .map_err(|e| format!("No se pudo crear el cliente HTTP: {e}"))?
        .get(url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("No se pudo leer {url}: {e}"))?;
    if !respuesta.status().is_success() {
        return Err(format!(
            "El servidor respondió {} al pedir {url}",
            respuesta.status()
        ));
    }
    respuesta
        .json::<T>()
        .await
        .map_err(|e| format!("El índice de versiones no tiene el formato esperado: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_persiste_y_tolera_ausencia() {
        let base = std::env::temp_dir().join(format!("mycelium-updater-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let archivo = base.join("sub").join(ARCHIVO); // el padre no existe aún

        // Sin archivo: defaults sensatos (comprobar sí, nada omitido ni fijado).
        let cfg = leer_config(&archivo);
        assert!(cfg.auto);
        assert_eq!(cfg.version_omitida, None);
        assert_eq!(cfg.version_fijada, None);
        assert!(!cfg.dev);

        let mut cfg = leer_config(&archivo);
        cfg.auto = false;
        cfg.ultima_comprobacion = Some("2026-08-03".into());
        cfg.version_omitida = Some("1.4.0".into());
        cfg.endpoint = Some("https://pruebas.example/latest.json".into());
        cfg.dev = true;
        escribir_config(&archivo, &cfg).unwrap();

        let leida = leer_config(&archivo);
        assert_eq!(leida, cfg);

        // Archivo corrupto: defaults, no pánico.
        std::fs::write(&archivo, "{ esto no es json").unwrap();
        assert!(leer_config(&archivo).auto);

        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn el_modo_avanzado_guardado_se_lee_como_dev() {
        // `actualizador.json` escrito por una versión anterior a `FUN-S-36`.
        let viejo: ConfigUpdater = serde_json::from_str(r#"{"auto":true,"avanzado":true}"#).unwrap();
        assert!(viejo.dev);
        let nuevo: ConfigUpdater = serde_json::from_str(r#"{"dev":true}"#).unwrap();
        assert!(nuevo.dev);
        assert!(!serde_json::from_str::<ConfigUpdater>("{}").unwrap().dev);
        // Se vuelve a guardar con el nombre nuevo.
        assert!(serde_json::to_string(&viejo).unwrap().contains("\"dev\":true"));
    }

    #[test]
    fn desactivado_mientras_la_clave_o_el_endpoint_sean_de_ejemplo() {
        assert!(motivo_desactivado("", "https://x/latest.json").is_some());
        assert!(motivo_desactivado(CLAVE_SIN_CONFIGURAR, "https://x/latest.json").is_some());
        assert!(motivo_desactivado("dW50cnVzdGVk", "https://x.invalid/latest.json").is_some());
        assert!(motivo_desactivado("dW50cnVzdGVk", "").is_some());
        assert!(motivo_desactivado("dW50cnVzdGVk", "https://x/latest.json").is_none());
    }

    #[test]
    fn bajar_de_version_solo_en_modo_dev() {
        let v = |s: &str| semver::Version::parse(s).unwrap();
        let actual = v("2.5.0");

        // Búsqueda normal: solo una mayor, con o sin modo dev.
        assert!(version_aceptable(&actual, &v("2.6.0"), None, false));
        assert!(!version_aceptable(&actual, &v("2.5.0"), None, false));
        assert!(!version_aceptable(&actual, &v("2.4.1"), None, true));

        // Versión elegida, sin modo dev: menor e igual, rechazadas.
        assert!(!version_aceptable(&actual, &v("2.4.0"), Some("2.4.0"), false));
        assert!(!version_aceptable(&actual, &v("2.5.0"), Some("2.5.0"), false));
        assert!(version_aceptable(&actual, &v("2.6.0"), Some("2.6.0"), false));

        // Con modo dev: se permite bajar o reinstalar.
        assert!(version_aceptable(&actual, &v("2.4.0"), Some("2.4.0"), true));
        assert!(version_aceptable(&actual, &v("2.5.0"), Some("2.5.0"), true));

        // Siempre tiene que ser la pedida: un manifiesto que anuncia otra no vale.
        assert!(!version_aceptable(&actual, &v("2.6.0"), Some("2.7.0"), true));
        assert!(!version_aceptable(&actual, &v("2.3.0"), Some("2.4.0"), true));
    }

    #[test]
    fn el_endpoint_solo_admite_https_con_host() {
        let oficial = "https://oficial.example/latest.json";
        // Vacío o el oficial: sin endpoint propio.
        assert_eq!(validar_endpoint(None, oficial).unwrap(), None);
        assert_eq!(validar_endpoint(Some("   "), oficial).unwrap(), None);
        assert_eq!(validar_endpoint(Some(oficial), oficial).unwrap(), None);
        assert_eq!(
            validar_endpoint(Some(" https://pruebas.example/latest.json "), oficial).unwrap(),
            Some("https://pruebas.example/latest.json".into())
        );
        for mal in [
            "http://pruebas.example/latest.json",
            "file:///C:/x/latest.json",
            "C:\\x\\latest.json",
            "/tmp/latest.json",
            "https://",
            "https://usuario:clave@pruebas.example/latest.json",
            "javascript:alert(1)",
        ] {
            assert!(validar_endpoint(Some(mal), oficial).is_err(), "{mal}");
        }
    }

    #[test]
    fn en_produccion_el_endpoint_es_siempre_el_compilado() {
        let compilado = "https://oficial.example/latest.json";
        let guardado = Some("https://ajeno.example/latest.json");
        assert_eq!(endpoint_elegido(guardado, compilado, false), compilado);
        assert_eq!(endpoint_elegido(None, compilado, false), compilado);
        // En desarrollo, el guardado gana.
        assert_eq!(endpoint_elegido(guardado, compilado, true), "https://ajeno.example/latest.json");
        assert_eq!(endpoint_elegido(None, compilado, true), compilado);
    }

    #[test]
    fn solo_alejarse_del_valor_seguro_pide_confirmacion() {
        // Modo dev: encender sí; apagar o dejarlo como está, no.
        assert!(pide_confirmacion_dev(false, true));
        assert!(!pide_confirmacion_dev(true, true));
        assert!(!pide_confirmacion_dev(true, false));
        assert!(!pide_confirmacion_dev(false, false));
        // Fijar: una versión nueva sí; soltar o repetir, no.
        assert!(pide_confirmacion_fijar(None, Some("2.4.0")));
        assert!(pide_confirmacion_fijar(Some("2.3.0"), Some("2.4.0")));
        assert!(!pide_confirmacion_fijar(Some("2.4.0"), Some("2.4.0")));
        assert!(!pide_confirmacion_fijar(Some("2.4.0"), None));
    }

    #[test]
    fn la_base_es_el_endpoint_sin_su_ultimo_segmento() {
        assert_eq!(base_de("https://x.com/latest.json"), "https://x.com/");
        assert_eq!(base_de("https://x.com/r/latest.json"), "https://x.com/r/");
        assert_eq!(
            resolver("https://x.com/r/", "1.4.0/latest.json"),
            "https://x.com/r/1.4.0/latest.json"
        );
        assert_eq!(
            resolver("https://x.com/r/", "/1.4.0/latest.json"),
            "https://x.com/r/1.4.0/latest.json"
        );
        assert_eq!(
            resolver("https://x.com/r/", "https://otro.com/m.json"),
            "https://otro.com/m.json"
        );
    }
}
