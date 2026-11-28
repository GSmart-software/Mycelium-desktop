//! Pulsar los botones de otros mods desde Mycelium (`FUN-XL-06`, orden
//! `mods_pulsar` de `protocolo.ts`).
//!
//! Claude Code no tiene una forma de pulsar el `Button` de otro mod: su
//! `onPress` vive en el entorno de ese mod. Pero el adaptador está en la cadena
//! de `ui.render` y lo que devuelve es lo que se dibuja, así que al botón pedido
//! le presta una **acción del motor** (`action`), cuyo atajo lo pulsa desde el
//! prompt. Cuando el árbol armado ya salió, avisa `mods_pulsar_listo` y Rust
//! escribe ese atajo en el PTY: el motor levanta un `ui.press` genuino.
//!
//! Dos defensas:
//!
//! - **Lista cerrada de acordes** ([`bytes_de`]): el adaptador nombra una
//!   acción, nunca manda bytes. Solo flechas, Inicio/Fin y Re Pág/Av Pág con un
//!   modificador, y ninguna que el motor ya use por defecto para otra cosa.
//! - **El atajo como lo dejó la persona**: el motor pulsa con el acorde de la
//!   acción «as the person bound it», así que se lee `keybindings.json` de la
//!   carpeta de Claude Code (`CLAUDE_CONFIG_DIR` o `~/.claude`). Si la persona
//!   le quitó a la acción sus atajos y no le dio uno de la lista, no se escribe
//!   nada y el adaptador recibe `mods_pulsar_cancelar` con `sin_atajo`.

use std::path::Path;

use serde_json::{json, Map, Value};

/// Las acciones del motor que se le pueden prestar a un botón, con sus atajos
/// por defecto. Su manejador propio solo existe en la lista de archivos del
/// diff: en el prompt no hacen nada más que pulsar el botón armado.
pub const ACCIONES: &[(&str, &[&str])] = &[
    ("app:diffFileListDown", &["ctrl+down", "meta+down"]),
    ("app:diffFileListUp", &["ctrl+up", "meta+up"]),
];

/// Acordes que el motor ya usa por defecto para otra cosa en el prompt o en la
/// vista (esfuerzo, selección, desplazamiento): no se escriben aunque la
/// persona se los haya dado a la acción, porque harían las dos cosas.
const OCUPADOS: &[&str] = &["shift+up", "shift+down", "shift+left", "shift+right", "shift+home", "shift+end", "ctrl+home", "ctrl+end"];

/// La forma canónica de un atajo de `keybindings.json`: minúsculas, alias
/// resueltos (`control` → `ctrl`; `alt`, `opt`, `option` → `meta`) y los
/// modificadores en orden `ctrl`, `shift`, `meta`. `None` si no es una sola
/// tecla con modificadores (un acorde de varias teclas, `cmd`, algo vacío).
pub fn normalizar(atajo: &str) -> Option<String> {
    let a = atajo.trim().to_ascii_lowercase();
    if a.is_empty() || a.contains(char::is_whitespace) {
        return None;
    }
    let partes: Vec<&str> = a.split('+').collect();
    let (tecla, mods) = partes.split_last()?;
    if tecla.is_empty() {
        return None;
    }
    let (mut ctrl, mut shift, mut meta) = (false, false, false);
    for m in mods {
        match *m {
            "ctrl" | "control" => ctrl = true,
            "shift" => shift = true,
            "meta" | "alt" | "opt" | "option" => meta = true,
            _ => return None,
        }
    }
    let mut s = String::new();
    if ctrl {
        s.push_str("ctrl+");
    }
    if shift {
        s.push_str("shift+");
    }
    if meta {
        s.push_str("meta+");
    }
    s.push_str(tecla);
    Some(s)
}

/// Los bytes de un acorde de la lista cerrada (como los manda xterm), o `None`.
pub fn bytes_de(acorde: &str) -> Option<String> {
    let a = normalizar(acorde)?;
    if OCUPADOS.contains(&a.as_str()) {
        return None;
    }
    let (mods, tecla) = match a.rfind('+') {
        Some(i) => (&a[..i], &a[i + 1..]),
        None => return None, // sin modificador: una flecha sola mueve el historial
    };
    let ctrl = mods.contains("ctrl");
    let shift = mods.contains("shift");
    let meta = mods.contains("meta");
    let m = 1 + u8::from(shift) + 2 * u8::from(meta) + 4 * u8::from(ctrl);
    let fin = match tecla {
        "up" => "A",
        "down" => "B",
        "right" => "C",
        "left" => "D",
        "home" => "H",
        "end" => "F",
        "pageup" => return Some(format!("\x1b[5;{m}~")),
        "pagedown" => return Some(format!("\x1b[6;{m}~")),
        _ => return None,
    };
    Some(format!("\x1b[1;{m}{fin}"))
}

/// El acorde con el que el motor pulsa un botón armado con `accion`, según los
/// atajos de la persona (`usuario`: el contenido de `keybindings.json`, o
/// `None` si no existe o no se puede leer, y entonces valen los de fábrica).
///
/// Los de fábrica primero, salvo los que la persona quitó (`null`) o le dio a
/// otra acción; después, los que la persona le agregó. El primero que esté en la
/// lista cerrada. `None` si la acción no es de [`ACCIONES`] o no le queda ninguno.
pub fn acorde_de(accion: &str, usuario: Option<&Value>) -> Option<String> {
    let (_, fabrica) = ACCIONES.iter().find(|(a, _)| *a == accion)?;
    let mut quitados: Vec<String> = Vec::new();
    let mut agregados: Vec<String> = Vec::new();
    let bloques = usuario.and_then(|u| u.get("bindings")).and_then(Value::as_array);
    for b in bloques.into_iter().flatten() {
        let Some(mapa) = b.get("bindings").and_then(Value::as_object) else { continue };
        for (tecla, valor) in mapa {
            let Some(t) = normalizar(tecla) else { continue };
            if valor.as_str() == Some(accion) {
                agregados.push(t);
            } else {
                quitados.push(t);
            }
        }
    }
    fabrica
        .iter()
        .filter_map(|t| normalizar(t))
        .chain(agregados)
        .filter(|t| !quitados.contains(t))
        .find(|t| bytes_de(t).is_some())
}

/// `keybindings.json` de la carpeta de Claude Code, si existe y es JSON.
pub fn leer_atajos(dir_claude: Option<&Path>) -> Option<Value> {
    let ruta = dir_claude?.join("keybindings.json");
    let texto = std::fs::read_to_string(ruta).ok()?;
    serde_json::from_str(&texto).ok()
}

/// Para `MYCELIUM_PANEL_ATAJOS`: `{ acción: acorde }` de las acciones que hoy
/// se pueden prestar. El adaptador declara `mods_pulsar` solo si hay alguna.
pub fn atajos_para_entorno(usuario: Option<&Value>) -> String {
    let mut m = Map::new();
    for (accion, _) in ACCIONES {
        if let Some(a) = acorde_de(accion, usuario) {
            m.insert((*accion).to_string(), json!(a));
        }
    }
    Value::Object(m).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normaliza_alias_y_orden() {
        assert_eq!(normalizar("Ctrl+Down").as_deref(), Some("ctrl+down"));
        assert_eq!(normalizar("alt+shift+control+up").as_deref(), Some("ctrl+shift+meta+up"));
        assert_eq!(normalizar("option+pagedown").as_deref(), Some("meta+pagedown"));
        assert_eq!(normalizar("ctrl+x ctrl+k"), None);
        assert_eq!(normalizar("cmd+down"), None);
        assert_eq!(normalizar(""), None);
    }

    #[test]
    fn lista_cerrada_de_acordes() {
        assert_eq!(bytes_de("ctrl+down").as_deref(), Some("\x1b[1;5B"));
        assert_eq!(bytes_de("ctrl+up").as_deref(), Some("\x1b[1;5A"));
        assert_eq!(bytes_de("meta+down").as_deref(), Some("\x1b[1;3B"));
        assert_eq!(bytes_de("ctrl+shift+left").as_deref(), Some("\x1b[1;6D"));
        assert_eq!(bytes_de("ctrl+meta+pageup").as_deref(), Some("\x1b[5;7~"));
        // Fuera de la lista: letras, teclas sin modificador, las que el motor ya usa.
        assert_eq!(bytes_de("ctrl+c"), None);
        assert_eq!(bytes_de("down"), None);
        assert_eq!(bytes_de("shift+down"), None);
        assert_eq!(bytes_de("ctrl+end"), None);
        assert_eq!(bytes_de("ctrl+enter"), None);
        assert_eq!(bytes_de("ctrl+x ctrl+k"), None);
    }

    #[test]
    fn sin_archivo_valen_los_de_fabrica() {
        assert_eq!(acorde_de("app:diffFileListDown", None).as_deref(), Some("ctrl+down"));
        assert_eq!(acorde_de("app:diffFileListUp", None).as_deref(), Some("ctrl+up"));
        assert_eq!(acorde_de("app:toggleTodos", None), None);
    }

    #[test]
    fn respeta_lo_que_la_persona_reasigno() {
        // Quitó ctrl+down: queda meta+down.
        let u = json!({ "bindings": [{ "context": "Global", "bindings": { "ctrl+down": null } }] });
        assert_eq!(acorde_de("app:diffFileListDown", Some(&u)).as_deref(), Some("meta+down"));
        // Le dio ctrl+down a otra cosa en el prompt y quitó meta+down: le agregó ctrl+shift+down.
        let u = json!({ "bindings": [
            { "context": "Chat", "bindings": { "ctrl+down": "chat:stash" } },
            { "context": "Global", "bindings": { "meta+down": null, "ctrl+shift+down": "app:diffFileListDown" } }
        ] });
        assert_eq!(acorde_de("app:diffFileListDown", Some(&u)).as_deref(), Some("ctrl+shift+down"));
        // Solo le dejó un acorde fuera de la lista: no hay forma.
        let u = json!({ "bindings": [{ "context": "Global", "bindings": {
            "ctrl+down": null, "meta+down": null, "ctrl+x d": "app:diffFileListDown"
        } }] });
        assert_eq!(acorde_de("app:diffFileListDown", Some(&u)), None);
        // La otra acción sigue disponible.
        assert_eq!(acorde_de("app:diffFileListUp", Some(&u)).as_deref(), Some("ctrl+up"));
        // Un archivo raro no cambia nada.
        let u = json!({ "otra": 1 });
        assert_eq!(acorde_de("app:diffFileListDown", Some(&u)).as_deref(), Some("ctrl+down"));
    }

    #[test]
    fn entorno_para_el_adaptador() {
        assert_eq!(atajos_para_entorno(None), r#"{"app:diffFileListDown":"ctrl+down","app:diffFileListUp":"ctrl+up"}"#);
        let u = json!({ "bindings": [{ "context": "Global", "bindings": {
            "ctrl+down": null, "meta+down": null, "ctrl+up": null, "meta+up": null
        } }] });
        assert_eq!(atajos_para_entorno(Some(&u)), "{}");
    }

    #[test]
    fn lee_el_archivo_de_la_carpeta() {
        let d = std::env::temp_dir().join(format!("mycelium-pulsar-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        assert!(leer_atajos(Some(&d)).is_none());
        std::fs::write(d.join("keybindings.json"), r#"{"bindings":[{"context":"Global","bindings":{"ctrl+down":null}}]}"#).unwrap();
        let u = leer_atajos(Some(&d));
        assert_eq!(acorde_de("app:diffFileListDown", u.as_ref()).as_deref(), Some("meta+down"));
        std::fs::write(d.join("keybindings.json"), "{ roto").unwrap();
        assert!(leer_atajos(Some(&d)).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }
}
