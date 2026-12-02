//! El tablero del panel de Claude y los pendientes del vault (`FUN-XL-06`,
//! spec § 5 y § 4.10), guardados en la **carpeta de datos de la app**, una
//! carpeta por vault:
//!
//! ```text
//! <datos de la app>/panel-claude/vaults/<clave del vault>/
//!     tableros/<sesion>.json   el tablero de una sesión (decisiones,
//!                              anotaciones, propuestas y fijados)
//!     pendientes.json          los pendientes del vault, los mismos en
//!                              todas sus sesiones
//! ```
//!
//! La clave del vault es [`mycelium_vault::rutas::hash_ruta`] de la ruta
//! normalizada (la misma carpeta escrita con otras barras o mayúsculas da la
//! misma clave). Que cada vault tenga su carpeta hace que una ventana solo
//! alcance los tableros de **su** vault (`base_de_ventana`), sin consultar el
//! índice de sesiones.
//!
//! Hasta la 2.9.1 sin publicar vivían **dentro del vault**, en
//! `.mycelium/panel-claude/`. La primera lectura o escritura de un vault
//! ([`migrar`]) pasa lo que haya ahí a la carpeta nueva y lo borra del vault.
//!
//! El contenido es **opaco para Rust** (el esquema lo decide el frontend,
//! `stores/tableroStore.ts`) y la escritura es atómica. La única excepción es
//! `contexto` (`FUN-M-63`): el tablero entero en texto, que la app escribe al
//! guardar y Rust le da al complemento cuando Claude compacta o retoma la
//! sesión ([`contexto_en`], ruta `GET /tablero` del canal). El nombre del archivo
//! depende de la sesión: se valida que el id sea un identificador simple (sin
//! `/`, `\`, `..` ni nada fuera de `[A-Za-z0-9_-]`), para que no se pueda
//! escribir fuera de la carpeta.

use std::path::{Path, PathBuf};

use tauri::Manager;

use crate::vault_fs::escribir_atomico;

/// Donde vivían dentro del vault (solo para migrar).
const DIR_VIEJO: &str = ".mycelium/panel-claude";

/// Un id de sesión aceptable como nombre de archivo: uuid o similar.
fn id_valido(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// La carpeta de un vault dentro de `<datos de la app>/panel-claude`.
pub(crate) fn dir_del_vault(datos: &Path, vault: &str) -> PathBuf {
    let clave = mycelium_vault::rutas::hash_ruta(&mycelium_vault::rutas::normalizar_para_comparar(vault));
    datos.join("vaults").join(clave)
}

/// La ruta del archivo dentro de `base`: `None` es `pendientes.json`; `Some(id)`, el tablero de esa sesión.
fn ruta_en(base: &Path, sesion: Option<&str>) -> Result<PathBuf, String> {
    match sesion {
        None => Ok(base.join("pendientes.json")),
        Some(id) if id_valido(id) => Ok(base.join("tableros").join(format!("{id}.json"))),
        Some(id) => Err(format!("Id de sesión inválido: {id}")),
    }
}

/// Un archivo común (no una carpeta ni un enlace).
fn es_archivo(ruta: &Path) -> bool {
    std::fs::symlink_metadata(ruta).map(|m| m.file_type().is_file()).unwrap_or(false)
}

/// Pasa un archivo viejo del vault al destino (si el destino no existe ya: lo
/// nuevo manda) y lo borra del vault.
fn pasar(viejo: &Path, nuevo: &Path) {
    if !es_archivo(viejo) {
        return;
    }
    if !nuevo.exists() {
        let Ok(texto) = std::fs::read_to_string(viejo) else { return };
        if let Some(dir) = nuevo.parent() {
            if std::fs::create_dir_all(dir).is_err() {
                return;
            }
        }
        if escribir_atomico(nuevo, &texto).is_err() {
            return;
        }
    }
    let _ = std::fs::remove_file(viejo);
}

/// Migra `.mycelium/panel-claude/` del vault a `destino`, una vez: lo que se
/// pasó se borra del vault, y la carpeta vieja también si quedó vacía.
pub(crate) fn migrar(vault: &Path, destino: &Path) {
    let viejo = vault.join(DIR_VIEJO);
    if !std::fs::symlink_metadata(&viejo).map(|m| m.is_dir()).unwrap_or(false) {
        return;
    }
    pasar(&viejo.join("pendientes.json"), &destino.join("pendientes.json"));
    let tableros = viejo.join("tableros");
    if let Ok(entradas) = std::fs::read_dir(&tableros) {
        for e in entradas.flatten() {
            let nombre = e.file_name().to_string_lossy().to_string();
            let Some(id) = nombre.strip_suffix(".json").filter(|id| id_valido(id)) else { continue };
            pasar(&e.path(), &destino.join("tableros").join(format!("{id}.json")));
        }
    }
    // `remove_dir` solo borra carpetas vacías: lo que no se reconoció queda.
    let _ = std::fs::remove_dir(&tableros);
    let _ = std::fs::remove_dir(&viejo);
}

/// El principio del error de un archivo dañado que se apartó: el frontend lo
/// reconoce, lo avisa y sigue con el tablero (o los pendientes) vacío.
pub(crate) const APARTADO: &str = "APARTADO";

/// Si el texto tiene la forma del archivo: JSON con `datos`, una lista para los
/// pendientes y un objeto para un tablero. Lo de adentro lo valida el frontend.
fn forma_valida(texto: &str, sesion: Option<&str>) -> bool {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(texto) else { return false };
    match v.get("datos") {
        Some(d) if sesion.is_none() => d.is_array(),
        Some(d) => d.is_object(),
        None => false,
    }
}

/// Aparta un archivo dañado (`<nombre>.roto-<ms>`, al lado) para que el
/// próximo guardado no lo pise: así se puede recuperar a mano.
fn apartar(ruta: &Path) -> Result<PathBuf, String> {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let nombre = ruta.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let destino = ruta.with_file_name(format!("{nombre}.roto-{ms}"));
    std::fs::rename(ruta, &destino).map_err(|e| format!("No se pudo apartar {}: {e}", ruta.display()))?;
    Ok(destino)
}

/// Lee el archivo. Ausente → `None` (se arranca vacío). Dañado (no es JSON o no
/// tiene la forma) → se aparta y se devuelve un error que empieza con
/// [`APARTADO`]. Ilegible por otra razón → error, y el frontend no lo pisa.
pub(crate) fn leer_en(datos: &Path, vault: &str, sesion: Option<&str>) -> Result<Option<String>, String> {
    let base = dir_del_vault(datos, vault);
    let destino = ruta_en(&base, sesion)?;
    migrar(Path::new(vault), &base);
    let bytes = match std::fs::read(&destino) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("No se pudo leer {}: {e}", destino.display())),
    };
    match String::from_utf8(bytes) {
        Ok(texto) if forma_valida(&texto, sesion) => Ok(Some(texto)),
        _ => {
            let apartado = apartar(&destino)?;
            let que = if sesion.is_some() { "El tablero de esta sesión" } else { "La lista de pendientes" };
            Err(format!(
                "{APARTADO}: {que} estaba dañado y no se podía leer. Se apartó como «{}» y se empieza de cero.",
                apartado.display()
            ))
        }
    }
}

/// Tope del contexto que se le devuelve a Claude (bytes). La app ya lo recorta
/// (`TOPE_CONTEXTO` de `tableroLogica.ts`); esto es el techo por si no.
pub(crate) const TOPE_CONTEXTO: usize = 8 * 1024;

/// El `contexto` guardado con el tablero de `sesion` (`FUN-M-63`), si hay:
/// solo lee, no migra ni aparta nada. Recortado a [`TOPE_CONTEXTO`].
pub(crate) fn contexto_en(datos: &Path, vault: &str, sesion: &str) -> Option<String> {
    let ruta = ruta_en(&dir_del_vault(datos, vault), Some(sesion)).ok()?;
    if !es_archivo(&ruta) {
        return None;
    }
    let texto = std::fs::read_to_string(&ruta).ok()?;
    let v = serde_json::from_str::<serde_json::Value>(&texto).ok()?;
    let c = v.get("contexto")?.as_str()?.trim();
    if c.is_empty() {
        return None;
    }
    if c.len() <= TOPE_CONTEXTO {
        return Some(c.to_string());
    }
    let mut corte = TOPE_CONTEXTO;
    while !c.is_char_boundary(corte) {
        corte -= 1;
    }
    Some(format!("{}…", &c[..corte]))
}

pub(crate) fn escribir_en(datos: &Path, vault: &str, sesion: Option<&str>, contenido: &str) -> Result<(), String> {
    let base = dir_del_vault(datos, vault);
    let destino = ruta_en(&base, sesion)?;
    migrar(Path::new(vault), &base);
    if let Some(dir) = destino.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("No se pudo crear {}: {e}", dir.display()))?;
    }
    escribir_atomico(&destino, contenido)
}

/// Borra el tablero de una sesión («Borrar sesión»): el de los datos de la app
/// y, si quedó sin migrar, el del vault.
pub(crate) fn borrar_tablero_en(datos: &Path, vault: &str, sesion: &str) -> Result<(), String> {
    let nuevo = ruta_en(&dir_del_vault(datos, vault), Some(sesion))?;
    let viejo = ruta_en(&Path::new(vault).join(DIR_VIEJO), Some(sesion))?;
    for r in [nuevo, viejo] {
        match std::fs::remove_file(&r) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("No se pudo borrar el tablero de la sesión: {e}")),
        }
    }
    Ok(())
}

/// `<datos de la app>/panel-claude` (en desarrollo, `panel-claude-dev`: ver
/// `panel_claude::CARPETA_DATOS`, `DEF-232`).
pub(crate) fn dir_datos<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo resolver la carpeta de datos: {e}"))?
        .join(crate::panel_claude::CARPETA_DATOS))
}

/// Lee el tablero de `sesion`, o los pendientes si `sesion` es `None`.
#[tauri::command]
pub fn tablero_claude_leer(ventana: tauri::Window, ruta: String, sesion: Option<String>) -> Result<Option<String>, String> {
    let vault = crate::ventanas::base_de_ventana(&ventana, &ruta)?;
    leer_en(&dir_datos(ventana.app_handle())?, &vault, sesion.as_deref())
}

/// Escribe el tablero de `sesion`, o los pendientes si `sesion` es `None`.
#[tauri::command]
pub fn tablero_claude_escribir(
    ventana: tauri::Window,
    ruta: String,
    sesion: Option<String>,
    contenido: String,
) -> Result<(), String> {
    let vault = crate::ventanas::base_de_ventana(&ventana, &ruta)?;
    escribir_en(&dir_datos(ventana.app_handle())?, &vault, sesion.as_deref(), &contenido)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Un vault y una carpeta de datos vacíos, propios del test.
    fn temporal(nombre: &str) -> (PathBuf, String) {
        let dir = std::env::temp_dir().join(format!("mic-tablero-{nombre}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let vault = dir.join("vault");
        std::fs::create_dir_all(&vault).unwrap();
        (dir.join("datos"), vault.to_string_lossy().to_string())
    }

    #[test]
    fn escribe_y_lee_tablero_y_pendientes_fuera_del_vault() {
        let (d, v) = temporal("ida-vuelta");
        assert_eq!(leer_en(&d, &v, None).unwrap(), None);
        let (p, t) = ("{\"datos\":[1]}", "{\"datos\":{}}");
        escribir_en(&d, &v, None, p).unwrap();
        escribir_en(&d, &v, Some("abc-123"), t).unwrap();
        assert_eq!(leer_en(&d, &v, None).unwrap().as_deref(), Some(p));
        assert_eq!(leer_en(&d, &v, Some("abc-123")).unwrap().as_deref(), Some(t));
        assert!(dir_del_vault(&d, &v).join("tableros/abc-123.json").exists());
        assert!(!Path::new(&v).join(".mycelium").exists(), "nada queda en el vault");
    }

    #[test]
    fn cada_vault_tiene_su_carpeta_y_la_clave_no_depende_de_la_escritura() {
        let d = Path::new("D");
        assert_ne!(dir_del_vault(d, "C:/a"), dir_del_vault(d, "C:/b"));
        assert_eq!(dir_del_vault(d, r"C:\Notas\Vault\"), dir_del_vault(d, "c:/notas/vault"));
    }

    #[test]
    fn un_archivo_danado_se_aparta_y_no_se_pisa() {
        let (d, v) = temporal("roto");
        escribir_en(&d, &v, Some("s1"), "{\"version\":1,\"datos\":{\"decisiones\":[]}}").unwrap();
        assert!(leer_en(&d, &v, Some("s1")).unwrap().is_some());
        let base = dir_del_vault(&d, &v);
        for (sesion, malo) in [(Some("s1"), "{\"version\":1,\"da"), (Some("s1"), "[1,2]"), (None, "{\"datos\":{}}")] {
            escribir_en(&d, &v, sesion, malo).unwrap();
            let e = leer_en(&d, &v, sesion).unwrap_err();
            assert!(e.starts_with(APARTADO), "{e}");
            // Apartado al lado, con lo que tenía; el original ya no está.
            let dir = if sesion.is_some() { base.join("tableros") } else { base.clone() };
            let apartados: Vec<_> = std::fs::read_dir(&dir)
                .unwrap()
                .flatten()
                .filter(|x| x.file_name().to_string_lossy().contains(".roto-"))
                .collect();
            assert!(apartados.iter().any(|x| std::fs::read_to_string(x.path()).unwrap() == malo), "{malo}");
            assert_eq!(leer_en(&d, &v, sesion).unwrap(), None);
            for x in apartados {
                std::fs::remove_file(x.path()).unwrap();
            }
        }
    }

    #[test]
    fn rechaza_ids_que_salen_de_la_carpeta() {
        let (d, v) = temporal("ids");
        for malo in ["../x", "a/b", "a\\b", "..", "", "a.json"] {
            assert!(escribir_en(&d, &v, Some(malo), "{}").is_err(), "{malo}");
            assert!(borrar_tablero_en(&d, &v, malo).is_err(), "{malo}");
        }
    }

    #[test]
    fn migra_lo_que_habia_en_el_vault_y_lo_borra_de_ahi() {
        let (d, v) = temporal("migrar");
        let viejo = Path::new(&v).join(DIR_VIEJO);
        std::fs::create_dir_all(viejo.join("tableros")).unwrap();
        std::fs::write(viejo.join("pendientes.json"), "{\"datos\":[\"p\"]}").unwrap();
        std::fs::write(viejo.join("tableros/s1.json"), "{\"datos\":{\"t\":1}}").unwrap();
        std::fs::write(viejo.join("tableros/s2.json"), "{\"datos\":{\"t\":2}}").unwrap();
        // Lo que ya existe en el destino manda sobre lo viejo.
        escribir_en(&d, &v, Some("s2"), "{\"datos\":{\"nuevo\":true}}").unwrap();

        assert_eq!(leer_en(&d, &v, None).unwrap().as_deref(), Some("{\"datos\":[\"p\"]}"));
        assert_eq!(leer_en(&d, &v, Some("s1")).unwrap().as_deref(), Some("{\"datos\":{\"t\":1}}"));
        assert_eq!(leer_en(&d, &v, Some("s2")).unwrap().as_deref(), Some("{\"datos\":{\"nuevo\":true}}"));
        assert!(!viejo.exists(), "la carpeta vieja se borra del vault");
        assert!(Path::new(&v).join(".mycelium").exists(), "el resto de .mycelium queda");
    }

    #[test]
    fn la_migracion_deja_lo_que_no_reconoce() {
        let (d, v) = temporal("migrar-ajeno");
        let viejo = Path::new(&v).join(DIR_VIEJO);
        std::fs::create_dir_all(viejo.join("tableros")).unwrap();
        std::fs::write(viejo.join("tableros/s1.json"), "{}").unwrap();
        std::fs::write(viejo.join("otro.txt"), "x").unwrap();
        leer_en(&d, &v, None).unwrap();
        assert!(!viejo.join("tableros").exists());
        assert!(viejo.join("otro.txt").exists());
    }

    #[test]
    fn da_el_contexto_guardado_y_lo_recorta() {
        let (d, v) = temporal("contexto");
        assert_eq!(contexto_en(&d, &v, "s1"), None, "sin archivo");
        escribir_en(&d, &v, Some("s1"), "{\"version\":1,\"datos\":{}}").unwrap();
        assert_eq!(contexto_en(&d, &v, "s1"), None, "sin contexto");
        escribir_en(&d, &v, Some("s1"), "{\"version\":1,\"datos\":{},\"contexto\":\"  En curso: X  \"}").unwrap();
        assert_eq!(contexto_en(&d, &v, "s1").as_deref(), Some("En curso: X"));
        escribir_en(&d, &v, Some("s1"), "{\"version\":1,\"datos\":{},\"contexto\":null}").unwrap();
        assert_eq!(contexto_en(&d, &v, "s1"), None);
        let largo = "ñ".repeat(TOPE_CONTEXTO);
        escribir_en(&d, &v, Some("s1"), &serde_json::json!({"datos": {}, "contexto": largo}).to_string()).unwrap();
        let c = contexto_en(&d, &v, "s1").unwrap();
        assert!(c.len() <= TOPE_CONTEXTO + "…".len() && c.ends_with('…'));
        escribir_en(&d, &v, Some("s1"), "no es json").unwrap();
        assert_eq!(contexto_en(&d, &v, "s1"), None);
        assert_eq!(contexto_en(&d, &v, "../x"), None);
    }

    #[test]
    fn borra_el_tablero_nuevo_y_el_viejo() {
        let (d, v) = temporal("borrar");
        escribir_en(&d, &v, Some("s1"), "{}").unwrap();
        let viejo = Path::new(&v).join(DIR_VIEJO).join("tableros");
        std::fs::create_dir_all(&viejo).unwrap();
        std::fs::write(viejo.join("s1.json"), "{}").unwrap();
        borrar_tablero_en(&d, &v, "s1").unwrap();
        assert!(!dir_del_vault(&d, &v).join("tableros/s1.json").exists());
        assert!(!viejo.join("s1.json").exists());
        // Sin nada que borrar, no falla.
        borrar_tablero_en(&d, &v, "s1").unwrap();
    }
}
