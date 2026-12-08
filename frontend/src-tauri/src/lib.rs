use std::sync::Mutex;

use tauri::Manager;

mod actualizador;
mod archivos;
mod bandeja_personal;
mod bienvenida;
mod captura_global;
mod config_local;
mod control;
mod devtools;
mod dialogos;
mod diccionarios;
mod drawio_origen;
mod exportaciones;
mod indice;
mod marco;
mod mycignore;
mod navegacion;
mod panel_claude;
mod pegar;
mod pellizco;
mod prefs_vault;
mod recordatorios;
mod recordatorios_personales;
mod reposo;
mod tablero_claude;
mod rutas_soltadas;
mod arrastre;
mod terminal;
mod vault_config;
mod vault_fs;
mod vault_watch;
mod ventanas;

// Sin menú nativo: todas las acciones (nueva nota/carpeta, buscar, alternar
// paneles, exportar) ya existen en la propia UI, así que no se añade barra de
// menú del SO (evita duplicar la interfaz).

/// Archivo abierto desde el SO (doble clic / "Abrir con"), leído en Rust y
/// entregado al frontend para importarlo al vault.
#[derive(Clone, serde::Serialize)]
struct OpenedFile {
    name: String,
    content: String,
    tipo: String,
}

/// Rutas de archivo pendientes del lanzamiento inicial (las drena el frontend
/// vía `take_opened_files` cuando ya tiene el vault cargado).
struct Pending(Mutex<Vec<String>>);

fn es_nota(path: &str) -> bool {
    let p = path.to_ascii_lowercase();
    p.ends_with(".md") || p.ends_with(".excalidraw")
}

/// Lee un archivo de nota del disco y lo convierte en `OpenedFile`.
fn leer_archivo(path: &str) -> Option<OpenedFile> {
    let content = std::fs::read_to_string(path).ok()?;
    let stem = std::path::Path::new(path).file_stem()?.to_string_lossy().to_string();
    let tipo = if path.to_ascii_lowercase().ends_with(".excalidraw") {
        "excalidraw"
    } else {
        "markdown"
    };
    Some(OpenedFile { name: stem, content, tipo: tipo.to_string() })
}

/// Rutas de nota presentes en los argumentos de línea de comandos (arg0 aparte).
fn args_de_nota(argv: &[String]) -> Vec<String> {
    argv.iter().skip(1).filter(|a| es_nota(a)).cloned().collect()
}

/// El frontend drena aquí los archivos del lanzamiento inicial (ya leídos).
#[tauri::command]
fn take_opened_files(state: tauri::State<Pending>) -> Vec<OpenedFile> {
    let paths: Vec<String> = state.0.lock().unwrap().drain(..).collect();
    paths.iter().filter_map(|p| leer_archivo(p)).collect()
}

/// A qué ventana entregarle un archivo abierto desde el SO: la que tiene el foco,
/// y si ninguna lo tiene, la principal o cualquiera que quede.
///
/// Importa **una** y no todas: el receptor del evento (`FileOpenBridge`) importa
/// el archivo al vault de su ventana, así que emitirlo a todas metería una copia
/// en cada vault abierto (`FUN-L-16`).
#[cfg(desktop)]
fn ventana_para_abrir<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<tauri::WebviewWindow<R>> {
    let ventanas = app.webview_windows();
    // Solo ventanas de vault: la de la captura rápida (`captura_global.rs`)
    // no importa archivos.
    let de_app = |w: &&tauri::WebviewWindow<R>| captura_global::es_ventana_de_app(w.label());
    ventanas
        .values()
        .filter(de_app)
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| ventanas.get("main"))
        .or_else(|| ventanas.values().find(de_app))
        .cloned()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let pendientes: Vec<String> = args_de_nota(&std::env::args().collect::<Vec<_>>());

    // En Windows, las ventanas de `tauri.conf.json` nacen con el pellizco de
    // WebView2 encendido: después de la primera navegación ya no rige
    // (`DEF-187`, `pellizco.rs`).
    let mut contexto = tauri::generate_context!();
    pellizco::habilitar_en_config(&mut contexto);

    let mut builder = tauri::Builder::default();

    // Instancia única: un segundo lanzamiento (p. ej. doble clic en otro archivo)
    // reenvía su argv a la instancia viva y le enfoca la ventana, en vez de abrir
    // otro Mycelium. Es lo que hace que las asociaciones de archivo abran la nota
    // donde ya estás, y desde `FUN-L-16` además sostiene la garantía de «un vault
    // en una sola ventana»: `VentanasState` vive en el proceso, así que con dos
    // procesos habría dos indexadores escribiendo el mismo índice.
    //
    // **En desarrollo no se registra**, y a propósito: el mutex del plugin se
    // nombra solo con el `identifier`, así que el binario de desarrollo y el
    // instalado se excluirían entre sí y no se podría tener Mycelium abierto
    // mientras se lo desarrolla. Perder la instancia única ahí no cuesta nada:
    // las asociaciones de archivo apuntan al ejecutable instalado, no a este.
    #[cfg(desktop)]
    if !tauri::is_dev() {
        use tauri::Emitter;
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let archivos: Vec<OpenedFile> =
                args_de_nota(&argv).iter().filter_map(|p| leer_archivo(p)).collect();

            if archivos.is_empty() {
                // Doble clic en el acceso directo con Mycelium ya abierto: se
                // abre una ventana NUEVA (`DEF-073`). Levantar la que ya estaba
                // era lo que hacia antes, y contradecia lo que `FUN-L-16`
                // promete: varios vaults a la vez, uno por ventana.
                ventanas::abrir_ventana_de_seleccion(app);
                return;
            }

            // Con archivos en el argv es una asociacion de archivo: la nota va a
            // la ventana que este mirando el usuario, no a una ventana nueva.
            if let Some(win) = ventana_para_abrir(app) {
                // `emit_to` y no `emit`: en Tauri 2 `emit` llega a todas las
                // ventanas y la nota se abriría en cada vault (`DEF-158`).
                let _ = win.emit_to(win.label(), "open-files", archivos);
                let _ = win.unminimize();
                let _ = win.set_focus();
            }
        }));
    }

    // draw.io se sirve desde su propio origen (`drawio`), no desde el de la app;
    // la app le habla solo por `postMessage` (`DEF-168`, `drawio_origen.rs`).
    builder = drawio_origen::registrar(builder);

    builder
        // SQLite para el índice de cada vault (`index-<hash>.db` en el app-data).
        // Sin migraciones: el frontend crea el esquema con `CREATE TABLE IF NOT
        // EXISTS` al abrir el vault (`lib/db/indexer.ts`). No hay otra base: la
        // del modo SQLite clásico, que dejaron las instalaciones anteriores al
        // 2026-09-26, queda en el app-data sin que nadie la abra ni la borre.
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        // Abrir enlaces en el navegador del sistema (`FUN-S-20`).
        .plugin(tauri_plugin_opener::init())
        // Red de seguridad de `DEF-101`: ningún camino puede sacar a la app de
        // su propia página. Va DESPUÉS del opener porque lo usa para derivar.
        .plugin(navegacion::init())
        // Las DevTools nacen apagadas en cada webview y se encienden por vault;
        // en Windows, la puerta son los atajos y el menú contextual (`devtools.rs`).
        .plugin(devtools::init())
        // El pellizco del touchpad llega a la página sin que vuelva el zoom del
        // navegador (`DEF-187`, `pellizco.rs`).
        .plugin(pellizco::init())
        // Soltar archivos de fuera de la app sobre una consola escribe su ruta
        // (`FUN-S-43`): en Windows, WebView2 la da por `WebMessageReceived`.
        .plugin(rutas_soltadas::init())
        .plugin(arrastre::init())
        // Autoactualización (FUN-L-14). El plugin se registra SIEMPRE: la
        // decisión de si se puede actualizar o no la toma `actualizador.rs`
        // leyendo la config compilada, así que sin claves la app arranca igual
        // y solo queda el updater desactivado con su motivo a la vista.
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Notificación del sistema de los recordatorios (`FUN-L-22`). En Windows
        // el toast lo arma `recordatorios.rs` para atender el clic; el plugin
        // cubre los demás sistemas.
        .plugin(tauri_plugin_notification::init())
        .manage(Pending(Mutex::new(pendientes)))
        .manage(vault_watch::WatcherState::default())
        .manage(terminal::TerminalesState::default())
        .manage(actualizador::DescargaState::default())
        // Descargas de diccionarios del corrector en curso (`FUN-L-12`).
        .manage(diccionarios::DescargasState::default())
        .manage(ventanas::VentanasState::default())
        // Las pestañas de Claude desprendidas en su ventana (`FUN-XL-06`).
        .manage(ventanas::SatelitesState::default())
        // Carpetas de fuera del vault elegidas en el selector nativo (`DEF-161`).
        .manage(dialogos::ElegidasState::default())
        // Archivos elegidos en «Guardar como» para exportar (`FUN-M-22`).
        .manage(exportaciones::ExportadosState::default())
        // La escucha del MCP de control, una por ventana (`FUN-L-09`).
        .manage(control::ControlState::default())
        // La captura global (`FUN-L-33`, Parte C): el historial de foco, el
        // aviso del registro y los pedidos a la ventana del vault.
        .manage(captura_global::CapturaState::default())
        // El panel de Claude Code (`FUN-XL-06`): sus sesiones y el canal local.
        .manage(panel_claude::PanelState::default())
        // Al cerrarse una ventana hay que soltar lo suyo (`FUN-L-16`): su
        // watcher, sus terminales y el vault que tenía abierto. Sin esto el vault
        // quedaría marcado como abierto para siempre —no se podría reabrir en
        // ninguna ventana— y sus shells seguirían vivas sin nadie que las lea.
        .on_window_event(|ventana, evento| {
            // Minimizada, el WebView2 deja de dibujar (`DEF-174`).
            reposo::al_evento(ventana, evento);
            // La última ventana usada y la flotante de la captura (`FUN-L-33`).
            captura_global::al_evento(ventana, evento);
            if matches!(evento, tauri::WindowEvent::Destroyed) {
                ventanas::al_cerrar(ventana.app_handle(), ventana.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            take_opened_files,
            devtools::alternar_devtools,
            config_local::config_local_leer,
            config_local::config_local_fijar,
            terminal::terminal_shells,
            terminal::terminal_abrir,
            terminal::terminal_escribir,
            terminal::terminal_redimensionar,
            terminal::terminal_cerrar,
            // El panel de Claude Code (`FUN-XL-06`, `lib/ia/sesion/comandos.ts`).
            panel_claude::claude_detectar,
            panel_claude::claude_sesion_crear,
            panel_claude::claude_ordenar,
            panel_claude::claude_sesion_terminar,
            panel_claude::claude_sesion_adoptar,
            panel_claude::claude_sesiones,
            panel_claude::claude_registro,
            panel_claude::claude_agente,
            panel_claude::claude_terminal_cruda,
            panel_claude::claude_clave_eventos,
            panel_claude::claude_renombrar,
            panel_claude::registro::claude_borrar_sesion,
            archivos::exportar_a_carpeta,
            archivos::conflictos_de_copia,
            archivos::copiar_arbol,
            archivos::crear_temporal_importacion,
            archivos::escribir_trozo_importacion,
            archivos::borrar_temporal_importacion,
            archivos::extraer_zip_importacion,
            archivos::recorrer_vault,
            archivos::listar_otros_archivos,
            archivos::leer_archivos,
            archivos::leer_archivo_visor,
            archivos::escribir_archivo_visor,
            archivos::carpeta_no_vacia,
            mycignore::mycignore_default,
            marco::marco_zona_maximizar,
            marco::marco_olvidar_zona,
            ventanas::registrar_vault,
            ventanas::soltar_vault,
            ventanas::abrir_vault_en_ventana,
            ventanas::claude_desprender,
            ventanas::claude_traer_desprendida,
            control::mcp_control_encender,
            control::mcp_control_apagar,
            control::mcp_responder,
            control::mcp_sesiones,
            control::mcp_ruta_binario,
            control::mcp_config_borrar,
            prefs_vault::leer_estado_vault,
            prefs_vault::escribir_estado_vault,
            prefs_vault::agregar_estado_vault,
            prefs_vault::borrar_estado_vault,
            tablero_claude::tablero_claude_leer,
            tablero_claude::tablero_claude_escribir,
            diccionarios::diccionarios_manifiesto,
            diccionarios::diccionarios_listar,
            diccionarios::diccionarios_descargar,
            diccionarios::diccionarios_cancelar,
            diccionarios::diccionarios_borrar,
            diccionarios::diccionarios_leer,
            diccionarios::diccionarios_config_leer,
            diccionarios::diccionarios_config_escribir,
            diccionarios::diccionario_personal_leer,
            diccionarios::diccionario_personal_escribir,
            recordatorios::notificar_recordatorio,
            vault_config::listar_vaults,
            vault_config::elegir_vault,
            dialogos::elegir_carpeta,
            dialogos::elegir_zip,
            exportaciones::elegir_destino_exportacion,
            exportaciones::escribir_exportacion,
            pegar::portapapeles_archivos,
            pegar::pegar_imagen,
            exportaciones::revelar_exportacion,
            indice::abrir_indice_vault,
            indice::reconstruir_indice_vault,
            vault_config::desvincular_vault,
            vault_config::get_abrir_ultimo,
            vault_config::set_abrir_ultimo,
            vault_config::marcar_acceso,
            // La Bandeja personal (`FUN-L-33`): un único archivo fuera de los
            // vaults, sin ruta desde la interfaz (`bandeja_personal.rs`).
            bandeja_personal::bandeja_personal_leer,
            bandeja_personal::bandeja_personal_guardar,
            // Los recordatorios personales (`FUN-M-60`): un único archivo fuera
            // de los vaults, sin ruta desde la interfaz, y el reparto de sus
            // avisos entre ventanas (`recordatorios_personales.rs`).
            recordatorios_personales::recordatorios_personales_leer,
            recordatorios_personales::recordatorios_personales_guardar,
            recordatorios_personales::recordatorios_personales_reclamar,
            // La captura global (`FUN-L-33`, Parte C, `captura_global.rs`).
            captura_global::captura_flotante_destinos,
            captura_global::captura_flotante_ocultar,
            captura_global::captura_flotante_anotar_vault,
            captura_global::captura_anotada,
            captura_global::captura_global_aviso,
            vault_fs::escribir_nota,
            vault_fs::guardar_nota,
            vault_fs::mover_ruta,
            vault_fs::crear_directorio,
            vault_fs::copiar_archivo,
            vault_fs::crear_nota,
            vault_fs::borrar_a_papelera,
            vault_fs::restaurar_de_papelera,
            vault_fs::borrar_definitivo,
            vault_fs::leer_archivo_texto,
            vault_fs::ia_borrar_anterior,
            vault_fs::revelar_en_sistema,
            vault_fs::abrir_con_sistema,
            vault_watch::iniciar_watcher,
            vault_watch::detener_watcher,
            actualizador::updater_estado,
            actualizador::updater_set_auto,
            actualizador::updater_set_dev,
            actualizador::updater_set_endpoint,
            actualizador::updater_omitir_version,
            actualizador::updater_fijar_version,
            actualizador::updater_marcar_comprobacion,
            actualizador::updater_buscar,
            actualizador::updater_versiones,
            actualizador::updater_descargar,
            actualizador::updater_instalar,
            actualizador::updater_descartar
        ])
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            // Antes de que se pueda vincular un vault nuevo (`config_local.rs`).
            config_local::migrar_al_arrancar(app.handle());
            // Ctrl+Shift+Espacio desde cualquier programa (`FUN-L-33`, Parte C).
            captura_global::registrar(app.handle());
            Ok(())
        })
        .run(contexto)
        .expect("error while running tauri application");
}
