//! Lo que el panel guarda de sus sesiones (`FUN-XL-06`), en
//! `<datos de la app>/panel-claude/`:
//!
//! - `<uuid>.jsonl`: el **registro** de la sesión, un `EventoSesion` por línea,
//!   tal como llegó del mod. Con él la pestaña se redibuja al reabrirla o al
//!   reiniciar la app (`claude_registro`).
//! - `indice.json`: por sesión, su vault, cuándo se creó y el último nombre
//!   conocido (un recuerdo: el nombre es el de la sesión de Claude Code,
//!   `DEF-226`). Es lo que `claude_sesiones` mezcla con las de Claude Code.
//!
//! No hay vencimiento: lo guardado queda hasta que el usuario **borra la
//! sesión** (`claude_borrar_sesion`, «Borrar sesión» en el panel), que se
//! lleva el registro, la entrada del índice, el tablero y la transcripción de
//! Claude Code de esa sesión.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::Manager;

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entrada {
    pub vault: String,
    /// **Solo para migrar** (`DEF-226`): el nombre que el panel guardaba aparte
    /// al renombrar, antes de que renombrar renombrara la sesión de Claude Code.
    /// Se lleva a la sesión real (`claude_sesiones`) y se borra; ya no se escribe.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub titulo: Option<String>,
    /// El último nombre conocido de la sesión: el de Claude Code (de su
    /// transcripción) o, mientras Claude Code no tiene ninguno, el primer
    /// mensaje. Es un recuerdo, no un nombre propio: la transcripción manda
    /// (ver `titulo_efectivo` en `mod.rs`). El nombre del campo es el de antes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub titulo_auto: Option<String>,
    /// Si la sesión se lanzó desde el panel (tiene registro). Una sesión de
    /// Claude Code renombrada desde el panel tiene entrada pero no esto.
    #[serde(default)]
    pub panel: bool,
    pub creada: i64,
    /// Si el panel **retomó** una sesión que no había lanzado él (una anterior
    /// de Claude Code, sin registro): cuándo (ms). Lo de antes está solo en la
    /// transcripción de Claude Code, y `claude_registro` lo trae de ahí; lo de
    /// después, en el registro del panel. `DEF-215`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retomada: Option<i64>,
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

/// El título provisional que trae un lote para una sesión que **todavía no
/// tiene ninguno** (`actual` es `None`): el del evento `titulo` del mod, o si
/// no el primer mensaje de la persona, recortado. Con un título ya conocido no
/// cambia nada: el nombre de verdad es el de Claude Code y lo lee
/// `titulo_efectivo` (`DEF-226`; antes el `titulo` del mod con el primer
/// mensaje pisaba el renombre de una sesión retomada).
///
/// No toma como título el aviso del motor de que terminó una tarea en segundo
/// plano (`<task-notification>…`, `DEF-223`), que registros viejos guardaron
/// como mensaje del usuario, ni nada que empiece con una etiqueta.
pub fn titulo_del_lote(eventos: &[Value], actual: Option<&str>) -> Option<String> {
    if actual.is_some() {
        return None;
    }
    let tipo = |e: &Value, t: &str| e.get("tipo").and_then(Value::as_str) == Some(t);
    let limpio = |t: &str| Some(t.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|t| !t.is_empty() && !t.starts_with('<'));
    let del_mod = eventos
        .iter()
        .rev()
        .filter(|e| tipo(e, "titulo"))
        .find_map(|e| e.get("titulo").and_then(Value::as_str).and_then(limpio));
    if let Some(t) = del_mod {
        return Some(t.chars().take(200).collect());
    }
    eventos
        .iter()
        .filter(|e| tipo(e, "mensaje_usuario") && e.get("agente").is_none())
        .find_map(|e| e.get("texto").and_then(Value::as_str).and_then(limpio))
        .map(|t| if t.chars().count() > 80 { format!("{}…", t.chars().take(79).collect::<String>().trim_end()) } else { t })
}

// ── «Borrar sesión» ─────────────────────────────────────────────────────────

/// Borra un archivo común o una carpeta (sin seguir enlaces); lo que no existe no es un error.
fn borrar_ruta(ruta: &Path) -> Result<(), String> {
    let Ok(m) = std::fs::symlink_metadata(ruta) else { return Ok(()) };
    let r = if m.is_dir() { std::fs::remove_dir_all(ruta) } else { std::fs::remove_file(ruta) };
    match r {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("No se pudo borrar {}: {e}", ruta.display())),
    }
}

/// Los archivos de una sesión: su registro en `dir` y, si Claude Code tiene
/// una carpeta para el vault (`proyecto`, de `proyectos::dir_proyecto`) y la
/// transcripción `<sesion>.jsonl` es de una sesión que corrió en `vault`
/// (`proyectos::es_del_vault`), esa transcripción y la carpeta `<sesion>/` de
/// sus subagentes. `sesion` tiene que ser un uuid (`proyectos::es_uuid`): arma rutas.
pub fn borrar_archivos(dir: &Path, proyecto: Option<&Path>, vault: &str, sesion: &str) -> Result<(), String> {
    if !super::proyectos::es_uuid(sesion) {
        return Err("El id de la sesión no es válido.".into());
    }
    borrar_ruta(&ruta_registro(dir, sesion))?;
    if let Some(p) = proyecto {
        let transcripcion = p.join(format!("{sesion}.jsonl"));
        if super::proyectos::es_del_vault(&transcripcion, vault) {
            borrar_ruta(&transcripcion)?;
            borrar_ruta(&p.join(sesion))?;
        }
    }
    Ok(())
}

// ── Sesiones que no se usaron (`FUN-S-53`) ──────────────────────────────────

/// Los eventos que dicen que en la sesión pasó algo: alguien escribió o Claude trabajó.
const DE_USO: [&str; 3] = ["mensaje_usuario", "turno_inicio", "paso_inicio"];

/// Si el registro de la sesión tiene algo de uso. Si no se puede leer, se da
/// por usada: de una duda no se borra nada.
fn registro_con_uso(dir: &Path, sesion: &str) -> bool {
    let f = match std::fs::File::open(ruta_registro(dir, sesion)) {
        Ok(f) => f,
        Err(e) => return e.kind() != std::io::ErrorKind::NotFound,
    };
    for linea in BufReader::new(f).lines() {
        let Ok(l) = linea else { return true };
        let Ok(e) = serde_json::from_str::<Value>(&l) else { continue };
        if e.get("tipo").and_then(Value::as_str).is_some_and(|t| DE_USO.contains(&t)) {
            return true;
        }
    }
    false
}

/// Si una sesión del panel se abrió y nunca se usó: Claude Code no la guardó
/// (no hay transcripción suya) y en su registro nadie escribió nada. Las dos
/// cosas: Claude Code borra las transcripciones viejas, y esas conversaciones
/// siguen en el registro.
pub fn sin_usar(dir: &Path, proyecto: Option<&Path>, vault: &str, sesion: &str, e: &Entrada) -> bool {
    e.panel
        && e.retomada.is_none()
        && super::proyectos::es_uuid(sesion)
        && !proyecto.is_some_and(|p| super::proyectos::es_del_vault(&p.join(format!("{sesion}.jsonl")), vault))
        && !registro_con_uso(dir, sesion)
}

/// Borra lo que Mycelium guardó de una sesión sin usar (ver [`sin_usar`]): el
/// registro y el tablero. De Claude Code no se toca nada. La entrada del
/// índice la quita quien llama.
pub fn descartar(dir: &Path, vault: &str, sesion: &str) -> Result<(), String> {
    borrar_ruta(&ruta_registro(dir, sesion))?;
    crate::tablero_claude::borrar_tablero_en(dir, vault, sesion)
}

/// Cuánto se espera a que el proceso de una sesión viva termine antes de borrar.
const ESPERA_FIN: std::time::Duration = std::time::Duration::from_secs(5);

/// «Borrar sesión»: termina la sesión si está viva y borra todo lo que Mycelium
/// y Claude Code guardan de ella (el registro, su entrada del índice, su
/// tablero y la transcripción de Claude Code con sus subagentes). Solo una
/// sesión del vault de esta ventana. Sin vuelta atrás: ya no se puede retomar.
#[tauri::command]
pub async fn claude_borrar_sesion(
    ventana: tauri::Window,
    state: tauri::State<'_, super::PanelState>,
    vault: String,
    sesion: String,
) -> Result<(), String> {
    if !super::proyectos::es_uuid(&sesion) {
        return Err("El id de la sesión no es válido.".into());
    }
    let vault = crate::ventanas::base_de_ventana(&ventana, &vault)?;
    let dir = super::dir_datos(ventana.app_handle())?;
    let de = super::bloquear(&state.0.indice).leer(&dir).sesiones.get(&sesion).map(|e| e.vault.clone());
    if de.is_some_and(|v| !mycelium_vault::rutas::misma_ruta(&v, &vault)) {
        return Err("Esa sesión es de otro vault.".into());
    }
    if super::bloquear(&state.0.vivas).contains_key(&sesion) {
        super::con_permiso(&state, ventana.label(), &sesion, |v| {
            if let Some(a) = &v.arbol {
                a.matar();
            }
            v.killer.kill().map_err(|e| format!("No se pudo terminar la sesión: {e}"))
        })?;
        if let Some(c) = super::canal_de(&state) {
            c.quitar(&sesion);
        }
    }
    let estado = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Que Claude Code deje de escribir su transcripción antes de borrarla.
        let hasta = std::time::Instant::now() + ESPERA_FIN;
        while super::bloquear(&estado.0.vivas).contains_key(&sesion) && std::time::Instant::now() < hasta {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let proyecto = super::proyectos::dir_proyecto(&vault);
        borrar_archivos(&dir, proyecto.as_deref(), &vault, &sesion)?;
        crate::tablero_claude::borrar_tablero_en(&dir, &vault, &sesion)?;
        super::bloquear(&estado.0.indice).cambiar(&dir, |indice| indice.sesiones.remove(&sesion).is_some())
    })
    .await
    .map_err(|e| e.to_string())?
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
        // Con título ya conocido, nada lo cambia: ni un mensaje ni el `titulo`
        // del mod con el primer mensaje de una sesión retomada (`DEF-226`).
        assert_eq!(titulo_del_lote(&[msg("otro")], Some("x")), None);
        assert_eq!(titulo_del_lote(&[json!({"tipo":"titulo","titulo":"Nuevo"})], Some("Renombrada")), None);
        // Sin título, el del mod gana al mensaje; uno vacío (una pista) no cuenta.
        assert_eq!(titulo_del_lote(&[msg("m"), json!({"tipo":"titulo","titulo":"Del mod"})], None).as_deref(), Some("Del mod"));
        assert_eq!(titulo_del_lote(&[json!({"tipo":"titulo","titulo":""}), msg("m")], None).as_deref(), Some("m"));
        // El aviso de una tarea en segundo plano de un registro viejo no titula (`DEF-223`).
        let aviso = msg("<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n</task-notification>");
        assert_eq!(titulo_del_lote(&[aviso.clone()], None), None);
        assert_eq!(titulo_del_lote(&[aviso, msg("Lo que escribo")], None).as_deref(), Some("Lo que escribo"));
        // El encargo de un subagente no titula la sesión.
        assert_eq!(titulo_del_lote(&[json!({"tipo":"mensaje_usuario","texto":"enc","agente":"a"})], None), None);
        let largo = "a".repeat(100);
        assert_eq!(titulo_del_lote(&[msg(&largo)], None).unwrap().chars().count(), 80);
    }
    #[test]
    fn una_sesion_sin_usar_se_reconoce_y_se_descarta() {
        let base = std::env::temp_dir().join(format!("mic-panel-sin-usar-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (d, p) = (base.join("datos"), base.join("proyecto"));
        std::fs::create_dir_all(&p).unwrap();
        let vault = base.join("V").to_string_lossy().to_string();
        let s = "86a374ba-7ad8-4841-98c8-827c90671dac";
        let e = Entrada { vault: vault.clone(), panel: true, creada: 1, ..Default::default() };
        // Sin registro, o con uno que solo saluda.
        assert!(sin_usar(&d, Some(&p), &vault, s, &e));
        agregar(&d, s, &[json!({"tipo":"hola"}), json!({"tipo":"consumo"}), json!({"tipo":"chau"})]).unwrap();
        assert!(sin_usar(&d, Some(&p), &vault, s, &e) && sin_usar(&d, None, &vault, s, &e));
        // Retomada, o que el panel no lanzó: no.
        assert!(!sin_usar(&d, Some(&p), &vault, s, &Entrada { retomada: Some(1), ..e.clone() }));
        assert!(!sin_usar(&d, Some(&p), &vault, s, &Entrada { panel: false, ..e.clone() }));
        // Claude Code la guardó: no.
        let t = p.join(format!("{s}.jsonl"));
        std::fs::write(&t, format!("{{\"cwd\":{}}}\n", json!(vault))).unwrap();
        assert!(!sin_usar(&d, Some(&p), &vault, s, &e));
        // Solo el nombre, sin ningún mensaje: es como si no estuviera.
        std::fs::write(&t, "{\"type\":\"custom-title\",\"customTitle\":\"X\"}\n").unwrap();
        assert!(sin_usar(&d, Some(&p), &vault, s, &e));
        descartar(&d, &vault, s).unwrap();
        assert!(!ruta_registro(&d, s).exists() && t.exists(), "de Claude Code no se toca nada");
        // Con conversación, aunque Claude Code ya haya borrado la suya: no.
        agregar(&d, s, &[json!({"tipo":"hola"}), json!({"tipo":"mensaje_usuario","texto":"a"})]).unwrap();
        assert!(!sin_usar(&d, Some(&p), &vault, s, &e));
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn borrar_una_sesion_se_lleva_su_registro_y_su_transcripcion() {
        let base = std::env::temp_dir().join(format!("mic-panel-borrar-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let (d, p) = (base.join("datos"), base.join("proyecto"));
        let s = "86a374ba-7ad8-4841-98c8-827c90671dac";
        let otra = "11111111-2222-3333-4444-555555555555";
        agregar(&d, s, &[json!({"tipo":"hola"})]).unwrap();
        agregar(&d, otra, &[json!({"tipo":"hola"})]).unwrap();
        std::fs::create_dir_all(p.join(s).join("subagents")).unwrap();
        std::fs::write(p.join(s).join("subagents/agent-a1.jsonl"), "{}").unwrap();
        std::fs::write(p.join(format!("{s}.jsonl")), "{\"cwd\":\"C:/V\"}\n").unwrap();
        std::fs::write(p.join(format!("{otra}.jsonl")), "{\"cwd\":\"C:/V\"}\n").unwrap();
        // De otra carpeta que comparte el nombre del proyecto: no se toca.
        borrar_archivos(&d, Some(&p), "C:/V-", s).unwrap();
        assert!(p.join(format!("{s}.jsonl")).exists() && p.join(s).exists());

        borrar_archivos(&d, Some(&p), "C:/V", s).unwrap();
        assert!(!ruta_registro(&d, s).exists());
        assert!(!p.join(format!("{s}.jsonl")).exists());
        assert!(!p.join(s).exists());
        // Lo de otra sesión queda.
        assert!(ruta_registro(&d, otra).exists());
        assert!(p.join(format!("{otra}.jsonl")).exists());
        // Sin nada que borrar, o sin carpeta de Claude Code, no falla.
        borrar_archivos(&d, Some(&p), "C:/V", s).unwrap();
        borrar_archivos(&d, None, "C:/V", s).unwrap();
        // Un id que no es uuid no arma rutas.
        for malo in ["..", "../x", "a", "86a374ba-7ad8-4841-98c8-827c90671da/"] {
            assert!(borrar_archivos(&d, Some(&p), "C:/V", malo).is_err(), "{malo}");
        }
        assert!(p.exists() && d.exists());
        let _ = std::fs::remove_dir_all(base);
    }
}
