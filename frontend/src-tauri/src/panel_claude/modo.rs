//! Cambiar el modo de permisos desde la pestaña de Claude (`FUN-S-52`, orden
//! `modo_permisos` de `protocolo.ts`).
//!
//! La API de hooks deja **leer** el modo (`{ plugin: "engine", key: "mode" }`)
//! pero no cambiarlo, y no hay un comando para cada modo (solo `/plan`). Lo que
//! sí hay es la acción del motor `chat:cycleMode`, la de Shift+Tab en la
//! terminal: pasa al modo siguiente. El adaptador la pide una vez por paso
//! (`modo_teclas { orden }`), comprueba en qué modo quedó y sigue hasta el que
//! eligió la persona. El adaptador nunca manda bytes: Rust escribe **solo el
//! acorde de esa acción**, como la persona lo dejó en `keybindings.json`, y solo
//! mientras la orden `modo_permisos` que mandó la pestaña siga en curso, a lo
//! sumo [`TOPE_PULSACIONES`] veces y durante [`VIGENCIA`].

use std::time::{Duration, Instant};

use serde_json::Value;

use super::pulsar::normalizar;

/// La acción del motor que pasa al modo siguiente.
pub const ACCION: &str = "chat:cycleMode";

/// Sus atajos de fábrica en el contexto `Chat`: Shift+Tab (con Bun en Windows,
/// también; `meta+m` es el de las terminales que no distinguen Shift+Tab).
const FABRICA: &[&str] = &["shift+tab"];

/// Cuánto vale una orden `modo_permisos` desde que la pestaña la manda. Cada
/// paso tarda lo que el motor en cambiar de modo (décimas de segundo).
pub const VIGENCIA: Duration = Duration::from_secs(20);

/// Lo más que se pulsa por orden: el ciclo más largo tiene cinco modos
/// (normal, aceptar ediciones, plan, omitir permisos y auto).
pub const TOPE_PULSACIONES: u8 = 5;

/// Una orden `modo_permisos` en curso.
#[derive(Debug)]
pub struct OrdenModo {
    pub id: String,
    desde: Instant,
    pulsaciones: u8,
}

impl OrdenModo {
    pub fn nueva(id: String, ahora: Instant) -> Self {
        OrdenModo { id, desde: ahora, pulsaciones: 0 }
    }

    pub fn vencida(&self, ahora: Instant) -> bool {
        ahora.saturating_duration_since(self.desde) >= VIGENCIA
    }

    /// Si se puede pulsar una vez más (y la cuenta).
    pub fn pulsar(&mut self, ahora: Instant) -> bool {
        if self.vencida(ahora) || self.pulsaciones >= TOPE_PULSACIONES {
            return false;
        }
        self.pulsaciones += 1;
        true
    }
}

/// Los bytes de un acorde de la lista cerrada (como los manda xterm), o `None`.
pub fn bytes_de(acorde: &str) -> Option<String> {
    match normalizar(acorde)?.as_str() {
        "shift+tab" => Some("\x1b[Z".into()),
        "meta+m" => Some("\x1bm".into()),
        _ => None,
    }
}

/// El acorde de `chat:cycleMode` según los atajos de la persona (`usuario`: el
/// contenido de `keybindings.json`, o `None`): el de fábrica salvo que lo haya
/// quitado (`null`) o dado a otra acción; si no, el primero que ella le haya
/// dado y esté en la lista cerrada.
pub fn acorde(usuario: Option<&Value>) -> Option<String> {
    let mut quitados: Vec<String> = Vec::new();
    let mut agregados: Vec<String> = Vec::new();
    let bloques = usuario.and_then(|u| u.get("bindings")).and_then(Value::as_array);
    for b in bloques.into_iter().flatten() {
        let Some(mapa) = b.get("bindings").and_then(Value::as_object) else { continue };
        for (tecla, valor) in mapa {
            let Some(t) = normalizar(tecla) else { continue };
            if valor.as_str() == Some(ACCION) {
                agregados.push(t);
            } else {
                quitados.push(t);
            }
        }
    }
    FABRICA
        .iter()
        .filter_map(|t| normalizar(t))
        .filter(|t| !quitados.contains(t))
        .chain(agregados)
        .find(|t| bytes_de(t).is_some())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn lista_cerrada() {
        assert_eq!(bytes_de("shift+tab").as_deref(), Some("\x1b[Z"));
        assert_eq!(bytes_de("Shift+Tab").as_deref(), Some("\x1b[Z"));
        assert_eq!(bytes_de("alt+m").as_deref(), Some("\x1bm"));
        assert_eq!(bytes_de("tab"), None);
        assert_eq!(bytes_de("ctrl+c"), None);
        assert_eq!(bytes_de("enter"), None);
    }

    #[test]
    fn sin_archivo_shift_tab() {
        assert_eq!(acorde(None).as_deref(), Some("shift+tab"));
    }

    #[test]
    fn respeta_lo_que_la_persona_reasigno() {
        // Le dio Shift+Tab a otra cosa y alt+m al ciclo.
        let u = json!({ "bindings": [{ "context": "Chat", "bindings": { "shift+tab": "chat:stash", "alt+m": "chat:cycleMode" } }] });
        assert_eq!(acorde(Some(&u)).as_deref(), Some("meta+m"));
        // Lo quitó y no dio otro de la lista: nada.
        let u = json!({ "bindings": [{ "context": "Chat", "bindings": { "shift+tab": null, "ctrl+k": "chat:cycleMode" } }] });
        assert_eq!(acorde(Some(&u)), None);
    }

    #[test]
    fn tope_y_vigencia() {
        let ahora = Instant::now();
        let mut o = OrdenModo::nueva("m1".into(), ahora);
        for _ in 0..TOPE_PULSACIONES {
            assert!(o.pulsar(ahora));
        }
        assert!(!o.pulsar(ahora), "no más que el tope");
        let mut o = OrdenModo::nueva("m2".into(), ahora);
        assert!(!o.pulsar(ahora + VIGENCIA), "vencida");
    }
}
