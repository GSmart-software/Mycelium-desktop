//! Encontrar Claude Code y armar el comando con que se lanza (`FUN-XL-06`).

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::proyectos::{dir_claude, home};

/// Busca un ejecutable en el PATH, probando las extensiones dadas.
fn en_path(nombre: &str, extensiones: &[&str]) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path) {
        for ext in extensiones {
            let c = dir.join(format!("{nombre}{ext}"));
            if c.is_file() {
                return Some(c);
            }
        }
    }
    None
}

/// Dónde está `claude`. En orden: el binario nativo en el PATH, el del
/// instalador nativo (`~/.local/bin`), y el de npm global (`claude.cmd` en
/// Windows). En macOS una app no hereda el PATH de la shell, así que también
/// se prueban las rutas típicas de Homebrew y de `/usr/local`.
pub fn ubicar_claude() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let casa = home();
        let mut candidatos: Vec<Option<PathBuf>> = vec![
            en_path("claude", &[".exe"]),
            casa.as_ref().map(|h| h.join(r".local\bin\claude.exe")),
            casa.as_ref().map(|h| h.join(r".claude\local\claude.exe")),
            en_path("claude", &[".cmd"]),
        ];
        if let Some(appdata) = std::env::var_os("APPDATA") {
            candidatos.push(Some(PathBuf::from(appdata).join(r"npm\claude.cmd")));
        }
        candidatos.into_iter().flatten().find(|p| p.is_file())
    }
    #[cfg(not(windows))]
    {
        let casa = home();
        let candidatos: Vec<Option<PathBuf>> = vec![
            en_path("claude", &[""]),
            casa.as_ref().map(|h| h.join(".local/bin/claude")),
            casa.as_ref().map(|h| h.join(".claude/local/claude")),
            casa.as_ref().map(|h| h.join(".npm-global/bin/claude")),
            Some(PathBuf::from("/opt/homebrew/bin/claude")),
            Some(PathBuf::from("/usr/local/bin/claude")),
        ];
        candidatos.into_iter().flatten().find(|p| p.is_file())
    }
}

/// Cómo se ejecuta `claude` de verdad: el programa y los argumentos que van
/// antes de los nuestros.
///
/// Un `claude.cmd` de npm no se puede lanzar directo (CreateProcess no corre un
/// `.cmd`), y pasarlo por `cmd /c` rompe las comillas de una ruta con espacios
/// (la del mod, en `C:\Program Files\…`). Así que se va a lo que el `.cmd`
/// lanza: el binario del paquete si lo trae, o `node cli.js`. Solo si no se
/// encuentra nada de eso, `cmd /d /c`, como último recurso.
pub fn programa(claude: &Path) -> (PathBuf, Vec<String>) {
    let es_cmd = claude
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
    if !es_cmd {
        return (claude.to_path_buf(), Vec::new());
    }
    let dir = claude.parent().unwrap_or(Path::new("."));
    let paquete = dir.join("node_modules").join("@anthropic-ai").join("claude-code");
    for nativo in ["bin/claude.exe", "claude.exe"] {
        let n = paquete.join(nativo);
        if n.is_file() {
            return (n, Vec::new());
        }
    }
    let cli = paquete.join("cli.js");
    if cli.is_file() {
        let node = [dir.join("node.exe")]
            .into_iter()
            .find(|n| n.is_file())
            .or_else(|| en_path("node", &[".exe"]))
            .unwrap_or_else(|| PathBuf::from("node"));
        return (node, vec![cli.to_string_lossy().to_string()]);
    }
    (PathBuf::from("cmd.exe"), vec!["/d".into(), "/c".into(), claude.to_string_lossy().to_string()])
}

/// Los argumentos de Claude Code para una sesión del panel.
pub fn argumentos(id: &str, retomar: bool, ruta_mod: &Path, modelo: Option<&str>) -> Vec<String> {
    let mut a = vec![
        if retomar { "--resume".to_string() } else { "--session-id".to_string() },
        id.to_string(),
        "--plugin-dir".to_string(),
        sin_prefijo_largo(ruta_mod),
    ];
    if let Some(m) = modelo {
        a.push("--model".into());
        a.push(m.to_string());
    }
    a
}

/// El nombre con que se crea una sesión (`FUN-S-53`): en una línea, sin
/// caracteres de control y de hasta 200. `None` si queda vacío.
pub fn nombre_limpio(n: &str) -> Option<String> {
    let n: String = n.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let n = n.split_whitespace().collect::<Vec<_>>().join(" ");
    (!n.is_empty()).then(|| n.chars().take(200).collect())
}

/// El argumento con el nombre de la sesión. Va pegado con `=` para que un
/// nombre que empieza con `-` no se lea como otra opción. Si Claude Code se
/// lanza a través de `cmd.exe` (ver [`programa`]) no se pasa: `cmd`
/// interpretaría lo que trae.
pub fn argumento_nombre(programa: &Path, nombre: &str) -> Option<String> {
    let por_cmd = programa.file_name().is_some_and(|n| n.eq_ignore_ascii_case("cmd.exe"));
    (!por_cmd).then(|| format!("--name={nombre}"))
}

/// Un nombre de modelo aceptable: corto y sin nada que una shell interprete
/// (`claude-opus-4-1`, `opus`, `sonnet[1m]`).
pub fn modelo_valido(m: &str) -> bool {
    !m.is_empty() && m.len() <= 80 && m.chars().all(|c| c.is_ascii_alphanumeric() || "-_.:[]/@".contains(c))
}

/// Sin el `\\?\` de las rutas largas de Windows, que Node no entiende.
pub fn sin_prefijo_largo(p: &Path) -> String {
    let s = p.to_string_lossy();
    s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or_else(|| s.to_string())
}

/// Corre un programa sin ventana, con plazo, y devuelve su salida estándar.
fn salida_con_plazo(programa: &Path, args: &[String], plazo: Duration) -> Option<String> {
    let mut cmd = std::process::Command::new(programa);
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: sin que parpadee una consola.
        cmd.creation_flags(0x0800_0000);
    }
    let mut hijo = cmd.spawn().ok()?;
    let inicio = Instant::now();
    loop {
        match hijo.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if inicio.elapsed() < plazo => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = hijo.kill();
                let _ = hijo.wait();
                return None;
            }
        }
    }
    let mut out = String::new();
    use std::io::Read;
    hijo.stdout.take()?.read_to_string(&mut out).ok()?;
    Some(out)
}

/// La versión de Claude Code (`claude --version`: «2.1.3 (Claude Code)» → «2.1.3»).
pub fn version(claude: &Path) -> Option<String> {
    let (prog, mut args) = programa(claude);
    args.push("--version".into());
    let out = salida_con_plazo(&prog, &args, Duration::from_secs(10))?;
    let linea = out.lines().map(str::trim).find(|l| !l.is_empty())?;
    Some(linea.split_whitespace().next().unwrap_or(linea).to_string())
}

/// Si hay una sesión iniciada en Claude Code, mirando **solo si existen** las
/// credenciales —nunca se lee ni se muestra el token—: el archivo
/// `.credentials.json` (Windows y Linux), o en `~/.claude.json` la cuenta
/// (`oauthAccount`, que en macOS acompaña al llavero) o una clave de API
/// guardada. Con `ANTHROPIC_API_KEY` en el entorno, también. `None` si no se
/// puede saber (sin carpeta del usuario).
pub fn sesion_iniciada() -> Option<bool> {
    if std::env::var_os("ANTHROPIC_API_KEY").is_some_and(|v| !v.is_empty()) {
        return Some(true);
    }
    let dir = dir_claude()?;
    if std::fs::metadata(dir.join(".credentials.json")).is_ok_and(|m| m.len() > 2) {
        return Some(true);
    }
    // `~/.claude.json` está al lado de `~/.claude`, salvo con CLAUDE_CONFIG_DIR.
    let config = if std::env::var_os("CLAUDE_CONFIG_DIR").is_some() {
        dir.join(".claude.json")
    } else {
        home()?.join(".claude.json")
    };
    let Ok(texto) = std::fs::read_to_string(&config) else { return Some(false) };
    credenciales_en_config(&texto)
}

/// Si `~/.claude.json` tiene una cuenta o una clave de API, sin quedarse con
/// sus valores: se leen como [`IgnoredAny`](serde::de::IgnoredAny), que solo
/// dice si estaban (y no eran `null`). `None` si el archivo no es JSON.
fn credenciales_en_config(texto: &str) -> Option<bool> {
    #[derive(serde::Deserialize)]
    struct Presencia {
        #[serde(rename = "oauthAccount", default)]
        cuenta: Option<serde::de::IgnoredAny>,
        #[serde(rename = "primaryApiKey", default)]
        clave: Option<serde::de::IgnoredAny>,
    }
    let p: Presencia = serde_json::from_str(texto).ok()?;
    Some(p.cuenta.is_some() || p.clave.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn argumentos_de_una_sesion() {
        let m = Path::new(r"\\?\C:\Program Files\Mycelium\recursos\mod-claude");
        let a = argumentos("11111111-2222-3333-4444-555555555555", false, m, Some("opus"));
        assert_eq!(
            a,
            [
                "--session-id",
                "11111111-2222-3333-4444-555555555555",
                "--plugin-dir",
                r"C:\Program Files\Mycelium\recursos\mod-claude",
                "--model",
                "opus"
            ]
        );
        let a = argumentos("x", true, Path::new("/m"), None);
        assert_eq!(a, ["--resume", "x", "--plugin-dir", "/m"]);
    }

    #[test]
    fn el_nombre_de_una_sesion_nueva() {
        assert_eq!(nombre_limpio("  Spec \n del\tcalendario\u{7} ").as_deref(), Some("Spec del calendario"));
        assert_eq!(nombre_limpio(" \u{1b} "), None);
        assert_eq!(nombre_limpio(&"á".repeat(300)).unwrap().chars().count(), 200);
        assert_eq!(argumento_nombre(Path::new("/x/claude.exe"), "-p hola").as_deref(), Some("--name=-p hola"));
        assert_eq!(argumento_nombre(Path::new("cmd.exe"), "a & b"), None);
    }

    #[test]
    fn credenciales_sin_leer_sus_valores() {
        assert_eq!(credenciales_en_config(r#"{"primaryApiKey":"sk-x","otra":1}"#), Some(true));
        assert_eq!(credenciales_en_config(r#"{"oauthAccount":{"emailAddress":"a@b"}}"#), Some(true));
        assert_eq!(credenciales_en_config(r#"{"oauthAccount":null,"primaryApiKey":null}"#), Some(false));
        assert_eq!(credenciales_en_config(r#"{"numStartups":3}"#), Some(false));
        assert_eq!(credenciales_en_config("no es json"), None);
    }

    #[test]
    fn modelos() {
        assert!(modelo_valido("claude-opus-4-1"));
        assert!(modelo_valido("sonnet[1m]"));
        assert!(!modelo_valido(""));
        assert!(!modelo_valido("opus & calc"));
        assert!(!modelo_valido("a\"b"));
    }

    #[test]
    fn un_cmd_de_npm_se_lanza_por_lo_que_envuelve() {
        let d = std::env::temp_dir().join(format!("mic-panel-npm-{}", std::process::id()));
        let paquete = d.join("node_modules").join("@anthropic-ai").join("claude-code");
        std::fs::create_dir_all(&paquete).unwrap();
        let cmd = d.join("claude.cmd");
        std::fs::write(&cmd, "@echo off").unwrap();
        // Sin nada adentro: cmd /d /c.
        assert_eq!(programa(&cmd).0, PathBuf::from("cmd.exe"));
        // Con cli.js: node cli.js.
        std::fs::write(paquete.join("cli.js"), "").unwrap();
        let (p, a) = programa(&cmd);
        assert!(p.to_string_lossy().to_lowercase().contains("node"));
        assert_eq!(a, [paquete.join("cli.js").to_string_lossy().to_string()]);
        // Con el binario del paquete: directo.
        std::fs::create_dir_all(paquete.join("bin")).unwrap();
        std::fs::write(paquete.join("bin").join("claude.exe"), "").unwrap();
        assert_eq!(programa(&cmd), (paquete.join("bin").join("claude.exe"), vec![]));
        // Un .exe: tal cual.
        assert_eq!(programa(Path::new("C:/x/claude.exe")), (PathBuf::from("C:/x/claude.exe"), vec![]));
        let _ = std::fs::remove_dir_all(d);
    }
}

/// El `PATH` para la sesión de Claude Code, con `node` alcanzable.
///
/// Los hooks del usuario (los de `~/.claude` y los del vault) suelen ser scripts
/// de Node (`#!/usr/bin/env node`). Con un gestor de versiones como **fnm**,
/// `node` solo está en el PATH de cada consola, porque lo agrega el perfil de la
/// shell; Claude Code lanzado directo por Mycelium no pasa por ese perfil y cada
/// hook fallaba con «/usr/bin/env: 'node': No such file or directory». Se parte
/// del PATH de Mycelium y, si ahí no hay `node`, se le agrega la primera carpeta
/// conocida que lo tenga: la versión por defecto de fnm, el enlace de
/// nvm-windows, Volta o la instalación oficial.
pub fn path_con_node() -> Option<std::ffi::OsString> {
    let actual = std::env::var_os("PATH").unwrap_or_default();
    let ext: &[&str] = if cfg!(windows) { &[".exe", ".cmd"] } else { &[""] };
    let tiene_node = |dir: &Path| ext.iter().any(|e| dir.join(format!("node{e}")).is_file());
    if std::env::split_paths(&actual).any(|d| tiene_node(&d)) {
        return Some(actual);
    }
    let var = |n: &str| std::env::var_os(n).map(PathBuf::from);
    let mut candidatos: Vec<PathBuf> = Vec::new();
    if let Some(fnm) = var("FNM_DIR") {
        candidatos.push(fnm.join("aliases").join("default"));
        candidatos.push(fnm.join("aliases").join("default").join("bin"));
    }
    if cfg!(windows) {
        if let Some(a) = var("APPDATA") {
            candidatos.push(a.join("fnm").join("aliases").join("default"));
        }
        if let Some(n) = var("NVM_SYMLINK") {
            candidatos.push(n);
        }
        if let Some(p) = var("ProgramFiles") {
            candidatos.push(p.join("nodejs"));
        }
        if let Some(l) = var("LOCALAPPDATA") {
            candidatos.push(l.join("Volta").join("bin"));
        }
    } else if let Some(h) = home() {
        candidatos.push(h.join(".local/share/fnm/aliases/default/bin"));
        candidatos.push(h.join(".volta/bin"));
        candidatos.push(PathBuf::from("/opt/homebrew/bin"));
        candidatos.push(PathBuf::from("/usr/local/bin"));
    }
    if let Some(h) = home() {
        candidatos.push(h.join(".volta").join("bin"));
    }
    let Some(dir) = candidatos.into_iter().find(|d| tiene_node(d)) else {
        return Some(actual);
    };
    let mut dirs = vec![dir];
    dirs.extend(std::env::split_paths(&actual));
    std::env::join_paths(dirs).ok().or(Some(actual))
}
