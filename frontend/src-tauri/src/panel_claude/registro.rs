//! Lo que el panel guarda de sus sesiones (`FUN-XL-06`), en
//! `<datos de la app>/panel-claude/`:
//!
//! - `<uuid>.jsonl`: el **registro** de la sesión, un `EventoSesion` por línea,
//!   tal como llegó del mod. Con él la pestaña se redibuja al reabrirla o al
//!   reiniciar la app (`claude_registro`).
//! - `indice.json`: por sesión, su vault, cuándo se creó y su título (el que le
//!   puso el usuario al renombrarla y el que llegó del mod o del primer
//!   mensaje). Es lo que `claude_sesiones` mezcla con las de Claude Code.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entrada {
    pub vault: String,
    /// Puesto por el usuario (`claude_renombrar`): manda sobre los demás.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub titulo: Option<String>,
    /// El del evento `titulo` del mod, o el primer mensaje del usuario.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub titulo_auto: Option<String>,
    /// Si la sesión se lanzó desde el panel (tiene registro). Una sesión de
    /// Claude Code renombrada desde el panel tiene entrada pero no esto.
    #[serde(default)]
    pub panel: bool,
    pub creada: i64,
}

#[derive(Serialize, Deserialize, Default, Debug, Clone)]
pub struct Indice {
    #[serde(default)]
    pub sesiones: BTreeMap<String, Entrada>,
}

pub fn ruta_indice(dir: &Path) -> PathBuf {
    dir.join("indice.json")
}

pub fn ruta_registro(dir: &Path, sesion: &str) -> PathBuf {
    dir.join(format!("{sesion}.jsonl"))
}

/// El índice; vacío si no existe o está roto (no se pierde nada importante:
/// los registros siguen ahí, solo se pierden los títulos).
pub fn leer_indice(dir: &Path) -> Indice {
    std::fs::read_to_string(ruta_indice(dir))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

/// Escribe el índice entero, por un temporal y un renombre (nunca queda a medias).
pub fn guardar_indice(dir: &Path, indice: &Indice) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("No se pudo crear {}: {e}", dir.display()))?;
    let tmp = dir.join("indice.json.tmp");
    let texto = serde_json::to_string_pretty(indice).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, texto).map_err(|e| format!("No se pudo guardar el índice del panel: {e}"))?;
    std::fs::rename(&tmp, ruta_indice(dir)).map_err(|e| format!("No se pudo guardar el índice del panel: {e}"))
}

/// El índice en memoria: se lee del disco una vez y se escribe **solo cuando
/// cambia** (antes se releía, y a veces se reescribía, con cada lote de eventos
/// de cada sesión). La app es de instancia única, así que nadie más lo escribe.
#[derive(Default)]
pub struct IndiceVivo {
    cargado: Option<(PathBuf, Indice)>,
}

impl IndiceVivo {
    fn asegurar(&mut self, dir: &Path) -> &mut Indice {
        if !matches!(&self.cargado, Some((d, _)) if d == dir) {
            self.cargado = Some((dir.to_path_buf(), leer_indice(dir)));
        }
        &mut self.cargado.as_mut().expect("recién cargado").1
    }

    /// El índice, leyéndolo del disco solo la primera vez.
    pub fn leer(&mut self, dir: &Path) -> &Indice {
        self.asegurar(dir)
    }

    /// Aplica `f`; si devuelve `true` (cambió algo), lo guarda en el disco con
    /// [`guardar_indice`]. Si guardar falla, el cambio queda en memoria y llega
    /// al disco con la próxima escritura.
    pub fn cambiar(&mut self, dir: &Path, f: impl FnOnce(&mut Indice) -> bool) -> Result<(), String> {
        let indice = self.asegurar(dir);
        if f(indice) {
            guardar_indice(dir, indice)
        } else {
            Ok(())
        }
    }
}

/// Agrega los eventos al registro de la sesión, uno por línea.
pub fn agregar(dir: &Path, sesion: &str, eventos: &[Value]) -> std::io::Result<()> {
    if !eventos.iter().any(se_registra) {
        return Ok(());
    }
    std::fs::create_dir_all(dir)?;
    let mut texto = String::new();
    for e in eventos.iter().filter(|e| se_registra(e)) {
        // `to_string` no mete saltos de línea: una línea por evento.
        texto.push_str(&e.to_string());
        texto.push('\n');
    }
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(ruta_registro(dir, sesion))?;
    f.write_all(texto.as_bytes())
}

/// Si un evento va al registro. `ui_mod` (lo que dibujan los otros mods) no:
/// es el presente, llega cada segundo mientras la pestaña lo mira y el
/// adaptador lo vuelve a mandar entero al suscribirse. Tampoco las pulsaciones
/// de sus botones (`mods_pulsar_*`): no son algo que pasó en la conversación.
pub fn se_registra(e: &Value) -> bool {
    let tipo = e.get("tipo").and_then(Value::as_str).unwrap_or("");
    tipo != "ui_mod" && !tipo.starts_with("mods_pulsar_")
}

/// Los eventos registrados de una sesión. Una línea rota (un corte a mitad de
/// escritura) se salta.
pub fn leer(dir: &Path, sesion: &str) -> Result<Vec<Value>, String> {
    let ruta = ruta_registro(dir, sesion);
    let f = match std::fs::File::open(&ruta) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(format!("No se pudo leer el registro de la sesión: {e}")),
    };
    Ok(BufReader::new(f)
        .lines()
        .map_while(Result::ok)
        .filter_map(|l| serde_json::from_str::<Value>(&l).ok())
        .collect())
}

/// Lo que los eventos de un lote cambian del título automático: el último
/// evento `titulo`, o si la entrada no tiene título, el primer mensaje del
/// usuario (recortado). `None` si el lote no cambia nada.
pub fn titulo_del_lote(eventos: &[Value], actual: Option<&str>) -> Option<String> {
    let del_mod = eventos
        .iter()
        .rev()
        .filter(|e| e.get("tipo").and_then(Value::as_str) == Some("titulo"))
        .find_map(|e| e.get("titulo").and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty()));
    if let Some(t) = del_mod {
        return (Some(t) != actual).then(|| t.chars().take(200).collect());
    }
    if actual.is_some() {
        return None;
    }
    eventos
        .iter()
        .filter(|e| e.get("tipo").and_then(Value::as_str) == Some("mensaje_usuario") && e.get("agente").is_none())
        .find_map(|e| e.get("texto").and_then(Value::as_str))
        .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|t| !t.is_empty())
        .map(|t| if t.chars().count() > 80 { format!("{}…", t.chars().take(79).collect::<String>().trim_end()) } else { t })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn registro_e_indice_ida_y_vuelta() {
        let d = std::env::temp_dir().join(format!("mic-panel-registro-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        assert!(leer(&d, "s").unwrap().is_empty());
        agregar(&d, "s", &[json!({"tipo":"hola"}), json!({"tipo":"texto","delta":"a\nb"})]).unwrap();
        agregar(&d, "s", &[json!({"tipo":"chau"}), json!({"tipo":"ui_mod","sitio":"banda"})]).unwrap();
        // Lo que dibujan los mods no se registra.
        agregar(&d, "s", &[json!({"tipo":"ui_mod","sitio":"panel"})]).unwrap();
        // Ni las pulsaciones de sus botones.
        agregar(&d, "s", &[json!({"tipo":"mods_pulsar_fin","pulsar":"p","ok":true})]).unwrap();
        // Una línea cortada no rompe la lectura.
        std::fs::OpenOptions::new().append(true).open(ruta_registro(&d, "s")).unwrap().write_all(b"{\"tipo\":").unwrap();
        let ev = leer(&d, "s").unwrap();
        assert_eq!(ev.len(), 3);
        assert_eq!(ev[1]["delta"], "a\nb");

        let mut i = leer_indice(&d);
        i.sesiones.insert("s".into(), Entrada { vault: "C:/V".into(), creada: 5, panel: true, ..Default::default() });
        guardar_indice(&d, &i).unwrap();
        assert_eq!(leer_indice(&d).sesiones["s"].creada, 5);
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn el_indice_vivo_lee_una_vez_y_escribe_solo_si_cambia() {
        let d = std::env::temp_dir().join(format!("mic-panel-indice-vivo-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let mut i = Indice::default();
        i.sesiones.insert("s".into(), Entrada { vault: "C:/V".into(), creada: 1, panel: true, ..Default::default() });
        guardar_indice(&d, &i).unwrap();

        let mut vivo = IndiceVivo::default();
        assert_eq!(vivo.leer(&d).sesiones["s"].creada, 1);
        // Ya está en memoria: no se vuelve a leer del disco.
        std::fs::remove_file(ruta_indice(&d)).unwrap();
        assert_eq!(vivo.leer(&d).sesiones["s"].creada, 1);
        // Un lote que no cambia nada no escribe.
        vivo.cambiar(&d, |_| false).unwrap();
        assert!(!ruta_indice(&d).exists());
        // Uno que cambia, sí (entero, con lo que había en memoria).
        vivo.cambiar(&d, |i| {
            i.sesiones.get_mut("s").unwrap().titulo_auto = Some("T".into());
            true
        })
        .unwrap();
        let en_disco = leer_indice(&d);
        assert_eq!(en_disco.sesiones["s"].titulo_auto.as_deref(), Some("T"));
        assert_eq!(en_disco.sesiones["s"].creada, 1);
        assert!(!d.join("indice.json.tmp").exists(), "escritura atómica: no queda el temporal");
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn titulo_automatico() {
        let msg = |t: &str| json!({"tipo":"mensaje_usuario","texto":t});
        assert_eq!(titulo_del_lote(&[msg("  Revisa  la\nbandeja ")], None).as_deref(), Some("Revisa la bandeja"));
        // Con título ya puesto, un mensaje no lo cambia; un evento `titulo`, sí.
        assert_eq!(titulo_del_lote(&[msg("otro")], Some("x")), None);
        assert_eq!(titulo_del_lote(&[json!({"tipo":"titulo","titulo":"Nuevo"})], Some("x")).as_deref(), Some("Nuevo"));
        assert_eq!(titulo_del_lote(&[json!({"tipo":"titulo","titulo":"x"})], Some("x")), None);
        // El encargo de un subagente no titula la sesión.
        assert_eq!(titulo_del_lote(&[json!({"tipo":"mensaje_usuario","texto":"enc","agente":"a"})], None), None);
        let largo = "a".repeat(100);
        assert_eq!(titulo_del_lote(&[msg(&largo)], None).unwrap().chars().count(), 80);
    }
}
