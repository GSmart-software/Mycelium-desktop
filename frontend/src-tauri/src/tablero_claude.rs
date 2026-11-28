//! El tablero del panel de Claude y los pendientes del vault (`FUN-XL-06`,
//! spec § 5 y § 4.10), guardados **dentro del vault**, en
//! `.mycelium/panel-claude/`:
//!
//! - `tableros/<sesion>.json`: el tablero de una sesión (decisiones,
//!   anotaciones, propuestas y fijados).
//! - `pendientes.json`: los pendientes del vault, los mismos en todas las
//!   sesiones.
//!
//! Es el mismo criterio que `prefs_vault.rs`: el estado es del vault y viaja
//! con él, el contenido es **opaco para Rust** (el esquema lo decide el
//! frontend, `stores/tableroStore.ts`) y la escritura es atómica. Va aparte
//! porque `prefs_vault` tiene una lista cerrada de nombres fijos y acá el nombre
//! depende de la sesión: se valida que el id sea un identificador simple (sin
//! `/`, `\`, `..` ni nada fuera de `[A-Za-z0-9_-]`), para que no se pueda
//! escribir fuera de la carpeta.

use std::path::{Path, PathBuf};

use crate::vault_fs::escribir_atomico;

const DIR: &str = ".mycelium/panel-claude";

/// Un id de sesión aceptable como nombre de archivo: uuid o similar.
fn id_valido(id: &str) -> bool {
    !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// La ruta del archivo: `None` es `pendientes.json`; `Some(id)`, el tablero de esa sesión.
fn ruta_en(vault: &Path, sesion: Option<&str>) -> Result<PathBuf, String> {
    let base = vault.join(DIR);
    match sesion {
        None => Ok(base.join("pendientes.json")),
        Some(id) if id_valido(id) => Ok(base.join("tableros").join(format!("{id}.json"))),
        Some(id) => Err(format!("Id de sesión inválido: {id}")),
    }
}

pub(crate) fn leer_en(vault: String, sesion: Option<String>) -> Result<Option<String>, String> {
    let destino = ruta_en(Path::new(&vault), sesion.as_deref())?;
    // Ausente o ilegible → `None`: el frontend arranca vacío.
    Ok(std::fs::read_to_string(destino).ok())
}

pub(crate) fn escribir_en(vault: String, sesion: Option<String>, contenido: String) -> Result<(), String> {
    let destino = ruta_en(Path::new(&vault), sesion.as_deref())?;
    if let Some(dir) = destino.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("No se pudo crear {}: {e}", dir.display()))?;
    }
    escribir_atomico(&destino, &contenido)
}

/// Lee el tablero de `sesion`, o los pendientes si `sesion` es `None`.
#[tauri::command]
pub fn tablero_claude_leer(ventana: tauri::Window, ruta: String, sesion: Option<String>) -> Result<Option<String>, String> {
    leer_en(crate::ventanas::base_de_ventana(&ventana, &ruta)?, sesion)
}

/// Escribe el tablero de `sesion`, o los pendientes si `sesion` es `None`.
#[tauri::command]
pub fn tablero_claude_escribir(
    ventana: tauri::Window,
    ruta: String,
    sesion: Option<String>,
    contenido: String,
) -> Result<(), String> {
    escribir_en(crate::ventanas::base_de_ventana(&ventana, &ruta)?, sesion, contenido)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vault_temporal(nombre: &str) -> String {
        let dir = std::env::temp_dir().join(format!("mic-tablero-{nombre}"));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.to_string_lossy().to_string()
    }

    #[test]
    fn escribe_y_lee_tablero_y_pendientes() {
        let v = vault_temporal("ida-vuelta");
        assert_eq!(leer_en(v.clone(), None).unwrap(), None);
        escribir_en(v.clone(), None, "[1]".into()).unwrap();
        escribir_en(v.clone(), Some("abc-123".into()), "{}".into()).unwrap();
        assert_eq!(leer_en(v.clone(), None).unwrap().as_deref(), Some("[1]"));
        assert_eq!(leer_en(v.clone(), Some("abc-123".into())).unwrap().as_deref(), Some("{}"));
        assert!(Path::new(&v).join(".mycelium/panel-claude/tableros/abc-123.json").exists());
    }

    #[test]
    fn rechaza_ids_que_salen_de_la_carpeta() {
        let v = vault_temporal("ids");
        for malo in ["../x", "a/b", "a\\b", "..", "", "a.json"] {
            assert!(escribir_en(v.clone(), Some(malo.into()), "{}".into()).is_err(), "{malo}");
        }
    }
}
