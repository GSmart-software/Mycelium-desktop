//! Lo que Claude Code guarda en `~/.claude/projects/` (`FUN-XL-06`): las
//! sesiones anteriores de un vault y las transcripciones de los subagentes.
//!
//! Solo lectura, y solo lo necesario: de una sesión se leen el principio y el
//! final del `.jsonl` (hay de cientos de MB), y de un subagente su
//! transcripción línea por línea, traducida a `EventoSesion`
//! (`lib/ia/sesion/protocolo.ts`).

use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

/// La carpeta de configuración de Claude Code: `CLAUDE_CONFIG_DIR` si está, si
/// no `~/.claude`.
pub fn dir_claude() -> Option<PathBuf> {
    if let Some(d) = std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()) {
        return Some(PathBuf::from(d));
    }
    home().map(|h| h.join(".claude"))
}

/// La carpeta del usuario, sin depender de un crate.
pub fn home() -> Option<PathBuf> {
    #[cfg(windows)]
    let var = std::env::var_os("USERPROFILE");
    #[cfg(not(windows))]
    let var = std::env::var_os("HOME");
    var.filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// El nombre de la carpeta de un proyecto: la ruta con cada carácter que no es
/// una letra o un dígito ASCII cambiado por `-`. Claude Code lo hace con un
/// `replace(/[^a-zA-Z0-9]/g, "-")` de JavaScript, o sea **por unidad UTF-16**:
/// `ó` da un guion; un emoji (dos unidades), dos. Comprobado contra las
/// carpetas reales de esta PC: `C:\Trabajo\GSmart\Mycelium` →
/// `C--Trabajo-GSmart-Mycelium`, «Educación» → `Educaci-n`.
pub fn carpeta_proyecto(ruta: &str) -> String {
    ruta.encode_utf16()
        .map(|u| match u {
            0x30..=0x39 | 0x41..=0x5A | 0x61..=0x7A => u as u8 as char,
            _ => '-',
        })
        .collect()
}

/// La carpeta de `~/.claude/projects/` de un vault, si existe. Prueba el
/// nombre exacto; si no, en Windows sin distinguir mayúsculas (la misma carpeta
/// escrita `c:` o `C:`; en Linux y macOS son carpetas distintas); y si el
/// nombre es muy largo (Claude Code recorta a 200 y agrega un hash), por prefijo.
pub fn dir_proyecto(vault: &str) -> Option<PathBuf> {
    let proyectos = dir_claude()?.join("projects");
    buscar_proyecto(&proyectos, vault)
}

pub fn buscar_proyecto(proyectos: &Path, vault: &str) -> Option<PathBuf> {
    let vault = vault.trim_end_matches(['/', '\\']);
    let nombre = carpeta_proyecto(vault);
    let exacta = proyectos.join(&nombre);
    if exacta.is_dir() {
        return Some(exacta);
    }
    let prefijo: String = nombre.chars().take(200).collect();
    std::fs::read_dir(proyectos)
        .ok()?
        .flatten()
        .filter(|e| e.path().is_dir())
        .map(|e| (e.file_name().to_string_lossy().to_string(), e.path()))
        .find(|(n, _)| {
            // `nombre` es ASCII, pero `n` viene del disco: se corta con `get`
            // (un corte en medio de un carácter da `None`, no un pánico).
            let igual = |a: &str, b: &str| if cfg!(windows) { a.eq_ignore_ascii_case(b) } else { a == b };
            igual(n, &nombre) || (nombre.len() > 200 && n.get(..200).is_some_and(|p| igual(p, &prefijo)))
        })
        .map(|(_, p)| p)
}

/// Un id de sesión válido (uuid): letras hexadecimales y guiones, 36 caracteres.
/// Nada de lo que llegue de la interfaz arma una ruta sin pasar por acá.
pub fn es_uuid(s: &str) -> bool {
    s.len() == 36
        && s.char_indices().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() })
}

/// Un id de subagente válido: `a…` o `agent-a…`, solo letras, dígitos y guiones.
pub fn id_agente(s: &str) -> Option<&str> {
    let s = s.strip_prefix("agent-").unwrap_or(s);
    (!s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')).then_some(s)
}

// ── Fechas ──────────────────────────────────────────────────────────────────

/// Milisegundos desde la época de una fecha ISO 8601 en UTC
/// (`2026-10-22T01:24:49.987Z`), que es como escribe Claude Code. `None` si no
/// tiene esa forma.
pub fn iso_a_ms(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() < 19 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let num = |a: usize, z: usize| s.get(a..z)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (num(0, 4)?, num(5, 7)?, num(8, 10)?, num(11, 13)?, num(14, 16)?, num(17, 19)?);
    let mut ms = 0i64;
    let mut resto = &s[19..];
    if let Some(frac) = resto.strip_prefix('.') {
        let digitos: String = frac.chars().take_while(|c| c.is_ascii_digit()).collect();
        let tres: String = digitos.chars().chain("000".chars()).take(3).collect();
        ms = tres.parse().ok()?;
        resto = &frac[digitos.len()..];
    }
    let desfase = match resto {
        "" | "Z" | "z" => 0,
        r if r.len() == 6 && (r.starts_with('+') || r.starts_with('-')) => {
            let m = r[1..3].parse::<i64>().ok()? * 60 + r[4..6].parse::<i64>().ok()?;
            if r.starts_with('+') { m } else { -m }
        }
        _ => return None,
    };
    // Días desde la época (algoritmo de Howard Hinnant, «days_from_civil»).
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let dias = era * 146_097 + doe - 719_468;
    Some(((dias * 24 + h) * 60 + mi - desfase) * 60_000 + se * 1000 + ms)
}

pub fn ahora_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn ms_de(t: std::io::Result<std::time::SystemTime>) -> Option<i64> {
    t.ok()?.duration_since(std::time::UNIX_EPOCH).ok().map(|d| d.as_millis() as i64)
}

// ── Sesiones anteriores ─────────────────────────────────────────────────────

/// Cuánto se lee del principio y del final de una sesión.
const CABEZA: u64 = 256 * 1024;
const COLA: u64 = 64 * 1024;
/// Largo del título armado con el primer mensaje.
const LARGO_TITULO: usize = 80;

/// Una sesión de Claude Code encontrada en la carpeta del proyecto.
#[derive(Debug)]
pub struct Anterior {
    pub id: String,
    pub titulo: Option<String>,
    pub creada: i64,
    pub actualizada: i64,
}

/// La misma carpeta, escrita con otras barras o (en Windows) otras mayúsculas.
fn misma_carpeta(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        let s = s.replace('\\', "/");
        let s = s.trim_end_matches('/').to_string();
        if cfg!(windows) { s.to_lowercase() } else { s }
    };
    norm(a) == norm(b)
}

/// Si la transcripción `ruta` es de una sesión que corrió en `vault`: el
/// primer `cwd` que traen sus líneas (Claude Code lo escribe en cada mensaje).
///
/// Hace falta porque la carpeta del proyecto se nombra cambiando por `-` todo
/// lo que no es letra o dígito ASCII: dos carpetas cuyas rutas solo difieren en
/// esos caracteres (`Educación` y `Educaci-n`, `a b` y `a-b`) comparten la
/// carpeta de `~/.claude/projects/`. Sin `cwd` legible, no se da por suya.
pub fn es_del_vault(ruta: &Path, vault: &str) -> bool {
    let Ok(f) = File::open(ruta) else { return false };
    let mut cabeza = Vec::new();
    if f.take(CABEZA).read_to_end(&mut cabeza).is_err() {
        return false;
    }
    let marca = b"\"cwd\":";
    cabeza
        .split(|b| *b == b'\n')
        .filter(|l| l.windows(marca.len()).any(|w| w == marca))
        .find_map(|l| serde_json::from_slice::<Value>(l).ok()?.get("cwd")?.as_str().map(str::to_string))
        .is_some_and(|cwd| misma_carpeta(&cwd, vault))
}

/// Las sesiones (`<uuid>.jsonl`) de la carpeta de un proyecto que corrieron en
/// `vault` (ver [`es_del_vault`]).
pub fn sesiones_de(dir: &Path, vault: &str) -> Vec<Anterior> {
    let Ok(entradas) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out = Vec::new();
    for e in entradas.flatten() {
        let ruta = e.path();
        let Some(id) = ruta.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_suffix(".jsonl")) else {
            continue;
        };
        if !es_uuid(id) || !ruta.is_file() || !es_del_vault(&ruta, vault) {
            continue;
        }
        let meta = e.metadata().ok();
        let actualizada = meta.as_ref().and_then(|m| ms_de(m.modified())).unwrap_or(0);
        let creada = meta.as_ref().and_then(|m| ms_de(m.created())).unwrap_or(actualizada);
        let titulo = titulo_personalizado(&dir.join(id)).or_else(|| titulo_de(&ruta));
        out.push(Anterior { id: id.to_string(), titulo, creada, actualizada });
    }
    out
}

/// `<sesión>/custom-title.json` (`{"customTitle": "…"}`), si Claude Code lo dejó.
fn titulo_personalizado(dir_sesion: &Path) -> Option<String> {
    let texto = std::fs::read_to_string(dir_sesion.join("custom-title.json")).ok()?;
    let v: Value = serde_json::from_str(&texto).ok()?;
    limpio(v.get("customTitle")?.as_str()?)
}

fn limpio(s: &str) -> Option<String> {
    let t = s.split_whitespace().collect::<Vec<_>>().join(" ");
    (!t.is_empty()).then_some(t)
}

fn recortar(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut t: String = s.chars().take(max - 1).collect();
    t = t.trim_end().to_string();
    t.push('…');
    t
}

/// Las líneas completas de un trozo de archivo. Si el trozo no empieza al
/// principio del archivo, la primera línea (cortada) se descarta; la última,
/// si quedó cortada, también.
fn lineas_completas(bytes: &[u8], desde_el_principio: bool) -> Vec<&[u8]> {
    let mut partes: Vec<&[u8]> = bytes.split(|b| *b == b'\n').collect();
    // La última parte no termina en `\n`: cortada (o vacía).
    partes.pop();
    if !desde_el_principio && !partes.is_empty() {
        partes.remove(0);
    }
    partes
}

/// El título de una sesión según su `.jsonl`: el último `custom-title`, si no
/// el último `ai-title` o `summary` (en el final del archivo, y si no en el
/// principio), y si no el primer mensaje del usuario, recortado.
pub fn titulo_de(ruta: &Path) -> Option<String> {
    let mut f = File::open(ruta).ok()?;
    let largo = f.metadata().ok()?.len();
    let mut cabeza = Vec::new();
    (&mut f).take(CABEZA).read_to_end(&mut cabeza).ok()?;
    let cola = if largo > CABEZA {
        let desde = largo.saturating_sub(COLA).max(CABEZA);
        let mut c = Vec::new();
        f.seek(SeekFrom::Start(desde)).ok()?;
        f.take(COLA).read_to_end(&mut c).ok()?;
        Some((c, desde == CABEZA))
    } else {
        None
    };
    // Si el archivo entra en la cabeza, su última línea también es completa.
    let cabeza_lineas = if largo <= CABEZA {
        let mut l = lineas_completas(&cabeza, true);
        if !cabeza.ends_with(b"\n") {
            if let Some(ultima) = cabeza.rsplit(|b| *b == b'\n').next().filter(|u| !u.is_empty()) {
                l.push(ultima);
            }
        }
        l
    } else {
        lineas_completas(&cabeza, true)
    };
    let cola_lineas = cola.as_ref().map(|(c, pegada)| lineas_completas(c, *pegada)).unwrap_or_default();

    let buscar = |lineas: &[&[u8]], tipo: &str, campo: &str| -> Option<String> {
        let marca = format!("\"type\":\"{tipo}\"");
        lineas.iter().rev().find_map(|l| {
            // Se filtra por texto antes de parsear: la mayoría de las líneas no son títulos.
            if !l.windows(marca.len()).any(|w| w == marca.as_bytes()) {
                return None;
            }
            let v: Value = serde_json::from_slice(l).ok()?;
            limpio(v.get(campo)?.as_str()?)
        })
    };
    for (tipo, campo) in [("custom-title", "customTitle"), ("ai-title", "aiTitle"), ("summary", "summary")] {
        if let Some(t) = buscar(&cola_lineas, tipo, campo).or_else(|| buscar(&cabeza_lineas, tipo, campo)) {
            return Some(recortar(&t, 200));
        }
    }
    cabeza_lineas.iter().find_map(|l| {
        const MARCA: &[u8] = b"\"type\":\"user\"";
        if !l.windows(MARCA.len()).any(|w| w == MARCA) {
            return None;
        }
        let v: Value = serde_json::from_slice(l).ok()?;
        primer_texto_de_usuario(&v).map(|t| recortar(&t, LARGO_TITULO))
    })
}

/// El texto de una línea `user` escrita por una persona: no las de sistema
/// (`isMeta`), ni los resultados de herramientas, ni los comandos y
/// recordatorios que empiezan con una etiqueta (`<command-name>`, `<system-reminder>`).
fn primer_texto_de_usuario(v: &Value) -> Option<String> {
    if v.get("type")?.as_str()? != "user" || v.get("isMeta").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let texto = texto_de_contenido(v.get("message")?.get("content")?)?;
    let t = texto.trim();
    if t.starts_with('<') {
        return None;
    }
    limpio(t)
}

/// El texto de un `content` de la API: una cadena o una lista de bloques; solo
/// los bloques `text`. `None` si no hay texto (por ejemplo, solo `tool_result`).
fn texto_de_contenido(c: &Value) -> Option<String> {
    match c {
        Value::String(s) => Some(s.clone()),
        Value::Array(bloques) => {
            let textos: Vec<&str> = bloques
                .iter()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect();
            (!textos.is_empty()).then(|| textos.join("\n"))
        }
        _ => None,
    }
}

// ── Transcripción de un subagente ───────────────────────────────────────────

/// Tope de la salida de un paso y de la entrada que se reenvía.
const TOPE_SALIDA: usize = 4000;
const TOPE_ENTRADA: usize = 16 * 1024;
/// Tope de líneas de una diferencia.
const TOPE_DIFERENCIA: usize = 400;

/// La clase de un paso según la herramienta (`ClasePaso` de `protocolo.ts`).
pub fn clase_de(herramienta: &str) -> &'static str {
    match herramienta {
        "Read" | "NotebookRead" => "leer",
        "Grep" | "Glob" | "LS" | "ToolSearch" => "buscar",
        "Edit" | "MultiEdit" | "NotebookEdit" => "editar",
        "Write" => "escribir",
        "Bash" | "PowerShell" | "BashOutput" | "KillShell" | "Monitor" => "ejecutar",
        "WebFetch" | "WebSearch" => "web",
        "TodoWrite" | "TaskCreate" | "TaskUpdate" => "plan",
        "Task" | "Agent" => "agente",
        h if h.starts_with("mcp__") => "mcp",
        _ => "otro",
    }
}

/// Una ruta del vault, relativa y con `/`; si no es del vault, tal cual.
pub fn relativa(vault: &str, ruta: &str) -> String {
    let norm = |s: &str| s.replace('\\', "/");
    let r = norm(ruta);
    let v = norm(vault.trim_end_matches(['/', '\\']));
    if r.len() > v.len() + 1 && r.get(..v.len()).is_some_and(|p| p.eq_ignore_ascii_case(&v)) && r.as_bytes()[v.len()] == b'/' {
        return r[v.len() + 1..].to_string();
    }
    ruta.to_string()
}

/// Sobre qué actúa un paso, para el `objeto` del evento.
fn objeto_de(vault: &str, entrada: &Value) -> Option<String> {
    let s = |k: &str| entrada.get(k).and_then(Value::as_str);
    if let Some(r) = s("file_path").or_else(|| s("notebook_path")) {
        return Some(relativa(vault, r));
    }
    s("command")
        .or_else(|| s("pattern"))
        .or_else(|| s("url"))
        .or_else(|| s("query"))
        .or_else(|| s("description"))
        .or_else(|| s("path"))
        .map(|o| recortar(o, 300))
}

fn recortar_salida(s: &str) -> String {
    if s.len() <= TOPE_SALIDA {
        return s.to_string();
    }
    let mut corte = TOPE_SALIDA;
    while !s.is_char_boundary(corte) {
        corte -= 1;
    }
    format!("{}…", &s[..corte])
}

/// La salida de un `tool_result` como texto.
fn salida_de(contenido: Option<&Value>) -> String {
    match contenido {
        Some(Value::String(s)) => s.clone(),
        Some(c @ Value::Array(_)) => texto_de_contenido(c).unwrap_or_default(),
        _ => String::new(),
    }
}

/// La diferencia de una edición, a partir del `toolUseResult` que Claude Code
/// guarda junto al resultado: `structuredPatch` en `Edit`/`MultiEdit`, y el
/// contenido entero en un `Write` que crea el archivo.
fn diferencia_de(vault: &str, resultado: &Value) -> Option<Value> {
    let ruta = relativa(vault, resultado.get("filePath")?.as_str()?);
    let mut lineas = Vec::new();
    let (mut agregadas, mut quitadas) = (0u64, 0u64);
    if let Some(trozos) = resultado.get("structuredPatch").and_then(Value::as_array).filter(|t| !t.is_empty()) {
        for t in trozos {
            let mut viejo = t.get("oldStart").and_then(Value::as_u64).unwrap_or(1);
            let mut nuevo = t.get("newStart").and_then(Value::as_u64).unwrap_or(1);
            for l in t.get("lines").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
                let (tipo, texto) = l.split_at(l.chars().next().map(char::len_utf8).unwrap_or(0));
                let (tipo, numero) = match tipo {
                    "+" => {
                        agregadas += 1;
                        nuevo += 1;
                        ("+", nuevo - 1)
                    }
                    "-" => {
                        quitadas += 1;
                        viejo += 1;
                        ("-", viejo - 1)
                    }
                    _ => {
                        viejo += 1;
                        nuevo += 1;
                        (" ", nuevo - 1)
                    }
                };
                if lineas.len() < TOPE_DIFERENCIA {
                    lineas.push(json!({ "tipo": tipo, "texto": texto, "numero": numero }));
                }
            }
        }
    } else if resultado.get("type").and_then(Value::as_str) == Some("create") {
        let contenido = resultado.get("content")?.as_str()?;
        for (i, l) in contenido.lines().enumerate() {
            agregadas += 1;
            if lineas.len() < TOPE_DIFERENCIA {
                lineas.push(json!({ "tipo": "+", "texto": l, "numero": i + 1 }));
            }
        }
    } else {
        return None;
    }
    Some(json!({ "ruta": ruta, "lineas": lineas, "agregadas": agregadas, "quitadas": quitadas }))
}

/// Traduce la transcripción de un subagente (`agent-<id>.jsonl`) a eventos del
/// protocolo, todos con `agente` puesto y en un solo turno (`agente-<id>`):
/// el encargo como `mensaje_usuario`, el texto de la IA como `texto` (un
/// bloque por bloque de texto, ya cerrado), cada herramienta como
/// `paso_inicio`/`paso_fin`, y `turno_fin` si el agente terminó.
pub fn traducir_agente<L: BufRead>(lector: L, vault: &str, sesion: &str, agente: &str, terminado: bool) -> Vec<Value> {
    let turno = format!("agente-{agente}");
    let mut eventos = Vec::new();
    let mut abierto = false;
    let mut ultimo_ts = 0i64;
    let ev = |tipo: &str, ts: i64, mut campos: Map<String, Value>| -> Value {
        campos.insert("tipo".into(), json!(tipo));
        campos.insert("sesion".into(), json!(sesion));
        campos.insert("ts".into(), json!(ts));
        campos.insert("agente".into(), json!(agente));
        Value::Object(campos)
    };
    let obj = |v: Value| -> Map<String, Value> {
        match v {
            Value::Object(m) => m,
            _ => Map::new(),
        }
    };
    for linea in lector.lines() {
        let Ok(linea) = linea else { break };
        let Ok(v) = serde_json::from_str::<Value>(&linea) else { continue };
        let tipo = v.get("type").and_then(Value::as_str).unwrap_or("");
        if tipo != "user" && tipo != "assistant" {
            continue;
        }
        let ts = v.get("timestamp").and_then(Value::as_str).and_then(iso_a_ms).unwrap_or(ultimo_ts);
        ultimo_ts = ts;
        let Some(contenido) = v.get("message").and_then(|m| m.get("content")) else { continue };
        if tipo == "user" {
            if v.get("isMeta").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            // Resultados de herramientas.
            if let Value::Array(bloques) = contenido {
                for b in bloques.iter().filter(|b| b.get("type").and_then(Value::as_str) == Some("tool_result")) {
                    let Some(paso) = b.get("tool_use_id").and_then(Value::as_str) else { continue };
                    let error = b.get("is_error").and_then(Value::as_bool) == Some(true);
                    let salida = salida_de(b.get("content"));
                    let mut campos = obj(json!({ "turno": turno, "paso": paso, "ok": !error }));
                    if !salida.is_empty() {
                        campos.insert("salida".into(), json!(recortar_salida(&salida)));
                    }
                    if error && salida.contains("doesn't want to proceed") {
                        campos.insert("negado".into(), json!(true));
                    }
                    if let Some(d) = v.get("toolUseResult").and_then(|r| diferencia_de(vault, r)) {
                        campos.insert("diferencia".into(), d);
                    }
                    eventos.push(ev("paso_fin", ts, campos));
                }
            }
            // El encargo (o un mensaje posterior al agente).
            if let Some(texto) = texto_de_contenido(contenido).filter(|t| !t.trim().starts_with('<') && !t.trim().is_empty()) {
                eventos.push(ev("mensaje_usuario", ts, obj(json!({ "turno": turno, "texto": texto }))));
                if !abierto {
                    eventos.push(ev("turno_inicio", ts, obj(json!({ "turno": turno }))));
                    abierto = true;
                }
            }
            continue;
        }
        // assistant: un bloque de contenido por línea (o varios).
        let id_mensaje = v.get("message").and_then(|m| m.get("id")).and_then(Value::as_str).unwrap_or("m");
        let uuid = v.get("uuid").and_then(Value::as_str).unwrap_or("");
        let Value::Array(bloques) = contenido else { continue };
        if !abierto {
            eventos.push(ev("turno_inicio", ts, obj(json!({ "turno": turno }))));
            abierto = true;
        }
        for (i, b) in bloques.iter().enumerate() {
            match b.get("type").and_then(Value::as_str) {
                Some("text") => {
                    let texto = b.get("text").and_then(Value::as_str).unwrap_or("");
                    if texto.trim().is_empty() {
                        continue;
                    }
                    let bloque = format!("{id_mensaje}-{uuid}-{i}");
                    eventos.push(ev("texto", ts, obj(json!({ "turno": turno, "bloque": bloque, "delta": texto, "fin": true }))));
                }
                Some("tool_use") => {
                    let Some(paso) = b.get("id").and_then(Value::as_str) else { continue };
                    let herramienta = b.get("name").and_then(Value::as_str).unwrap_or("?");
                    let entrada = b.get("input").cloned().unwrap_or(Value::Null);
                    let mut campos = obj(json!({
                        "turno": turno, "paso": paso, "herramienta": herramienta, "clase": clase_de(herramienta),
                    }));
                    if let Some(o) = objeto_de(vault, &entrada) {
                        campos.insert("objeto".into(), json!(o));
                    }
                    if serde_json::to_string(&entrada).map(|s| s.len() <= TOPE_ENTRADA).unwrap_or(false) {
                        campos.insert("entrada".into(), entrada);
                    }
                    eventos.push(ev("paso_inicio", ts, campos));
                }
                _ => {}
            }
        }
    }
    if terminado && abierto {
        eventos.push(ev("turno_fin", ultimo_ts, obj(json!({ "turno": turno, "motivo": "terminado" }))));
    }
    eventos
}

/// Lee y traduce `agent-<id>.jsonl` de la sesión. Si existe el `.meta.json`
/// de al lado, de ahí sale si terminó.
pub fn leer_agente(dir_proyecto: &Path, vault: &str, sesion: &str, agente: &str) -> Result<Vec<Value>, String> {
    let dir = dir_proyecto.join(sesion).join("subagents");
    let ruta = dir.join(format!("agent-{agente}.jsonl"));
    if !es_del_vault(&ruta, vault) {
        return Err(format!("No se encontró la transcripción del subagente {agente}."));
    }
    let f = File::open(&ruta).map_err(|_| format!("No se encontró la transcripción del subagente {agente}."))?;
    let terminado = std::fs::read_to_string(dir.join(format!("agent-{agente}.meta.json")))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|m| m.get("finished").and_then(Value::as_bool))
        .unwrap_or(false);
    Ok(traducir_agente(BufReader::new(f), vault, sesion, agente, terminado))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn carpeta_del_proyecto_como_claude_code() {
        assert_eq!(carpeta_proyecto(r"C:\Trabajo\GSmart\Mycelium"), "C--Trabajo-GSmart-Mycelium");
        assert_eq!(carpeta_proyecto(r"c:\Trabajo\GSmart\Micelio"), "c--Trabajo-GSmart-Micelio");
        assert_eq!(
            carpeta_proyecto(r"C:\Users\ana\Desktop\Cursos, y Educación"),
            "C--Users-ana-Desktop-Cursos--y-Educaci-n"
        );
        assert_eq!(carpeta_proyecto("/home/x/mis notas"), "-home-x-mis-notas");
        // Un emoji son dos unidades UTF-16: dos guiones.
        assert_eq!(carpeta_proyecto("a😀b"), "a--b");
    }

    /// La regla, contra las carpetas reales de esta PC (si las hay).
    #[test]
    fn carpeta_real_de_esta_pc() {
        let Some(dir) = dir_claude().map(|d| d.join("projects")) else { return };
        if dir.join("C--Trabajo-GSmart-Mycelium").is_dir() {
            assert_eq!(buscar_proyecto(&dir, r"C:\Trabajo\GSmart\Mycelium").unwrap(), dir.join("C--Trabajo-GSmart-Mycelium"));
            // Sin distinguir mayúsculas (en Windows) y con barra al final.
            assert!(!cfg!(windows) || buscar_proyecto(&dir, "c:/trabajo/gsmart/mycelium/").is_some());
        }
    }

    #[test]
    fn ids_que_arman_rutas() {
        assert!(es_uuid("86a374ba-7ad8-4841-98c8-827c90671dac"));
        assert!(!es_uuid("86a374ba-7ad8-4841-98c8-827c90671da"));
        assert!(!es_uuid("../../../../../../windows/system32/x"));
        assert!(!es_uuid("86a374ba/7ad8-4841-98c8-827c90671dac"));
        assert_eq!(id_agente("agent-a102300a03a3e3fbf"), Some("a102300a03a3e3fbf"));
        assert_eq!(id_agente("a1"), Some("a1"));
        assert_eq!(id_agente("../x"), None);
        assert_eq!(id_agente(""), None);
    }

    #[test]
    fn fechas_iso() {
        assert_eq!(iso_a_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(iso_a_ms("1970-01-01T00:00:01.5Z"), Some(1500));
        assert_eq!(iso_a_ms("2026-10-22T01:24:49.987Z"), Some(1_792_632_289_987));
        assert_eq!(iso_a_ms("2000-02-29T12:00:00.000Z"), Some(951_825_600_000));
        assert_eq!(iso_a_ms("2000-02-29T12:00:00+01:00"), Some(951_822_000_000));
        assert_eq!(iso_a_ms("ayer"), None);
    }

    #[test]
    fn rutas_relativas_al_vault() {
        assert_eq!(relativa(r"C:\V", r"C:\V\notas\a.md"), "notas/a.md");
        assert_eq!(relativa("C:/V/", r"c:\v\a.md"), "a.md");
        assert_eq!(relativa(r"C:\V", r"C:\Otra\a.md"), r"C:\Otra\a.md");
        assert_eq!(relativa(r"C:\V", r"C:\Vecino\a.md"), r"C:\Vecino\a.md");
        // Un corte que cae en medio de un carácter no entra en pánico.
        assert_eq!(relativa("C:/Vó", "C:/éV/a.md"), "C:/éV/a.md");
    }

    fn temporal(nombre: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mic-panel-{nombre}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn titulo_de_una_sesion() {
        let d = temporal("titulos");
        let id = "11111111-2222-3333-4444-555555555555";
        let ruta = d.join(format!("{id}.jsonl"));
        // Sin título: el primer mensaje de una persona (no el meta ni el comando).
        std::fs::write(
            &ruta,
            concat!(
                r#"{"type":"user","isMeta":true,"cwd":"C:\\V","message":{"role":"user","content":"meta"}}"#, "\n",
                r#"{"type":"user","message":{"role":"user","content":"<command-name>/clear</command-name>"}}"#, "\n",
                r#"{"type":"user","message":{"role":"user","content":[{"type":"text","text":"  Revisa   la bandeja  "}]}}"#, "\n",
            ),
        )
        .unwrap();
        assert_eq!(titulo_de(&ruta).as_deref(), Some("Revisa la bandeja"));
        // Con ai-title y después custom-title: gana el personalizado.
        let mut t = std::fs::read_to_string(&ruta).unwrap();
        t.push_str(r#"{"type":"ai-title","aiTitle":"Título IA"}"#);
        t.push('\n');
        std::fs::write(&ruta, &t).unwrap();
        assert_eq!(titulo_de(&ruta).as_deref(), Some("Título IA"));
        t.push_str(r#"{"type":"custom-title","customTitle":"Mío"}"#);
        std::fs::write(&ruta, &t).unwrap();
        assert_eq!(titulo_de(&ruta).as_deref(), Some("Mío"), "la última línea sin salto también cuenta");
        // Archivo grande: el título está al final, después de la cabeza.
        let mut grande = String::new();
        grande.push_str(r#"{"type":"user","cwd":"C:\\V","message":{"role":"user","content":"primero"}}"#);
        grande.push('\n');
        let relleno = format!("{{\"type\":\"assistant\",\"x\":\"{}\"}}\n", "z".repeat(1000));
        while grande.len() < (CABEZA + COLA * 2) as usize {
            grande.push_str(&relleno);
        }
        grande.push_str(r#"{"type":"ai-title","aiTitle":"Al final"}"#);
        grande.push('\n');
        std::fs::write(&ruta, &grande).unwrap();
        assert_eq!(titulo_de(&ruta).as_deref(), Some("Al final"));
        // `custom-title.json` de la carpeta de la sesión manda.
        std::fs::create_dir_all(d.join(id)).unwrap();
        std::fs::write(d.join(id).join("custom-title.json"), r#"{"customTitle":"De la carpeta"}"#).unwrap();
        let s = sesiones_de(&d, "C:/V/");
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].titulo.as_deref(), Some("De la carpeta"));
        // La de otra carpeta que comparte el nombre del proyecto no se lista.
        assert!(sesiones_de(&d, r"C:\V-").is_empty());
        assert!(sesiones_de(&d, r"C:\W").is_empty());
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn una_transcripcion_es_del_vault_por_su_cwd() {
        let d = temporal("cwd");
        let r = d.join("s.jsonl");
        std::fs::write(&r, "{\"type\":\"summary\"}\n{\"type\":\"user\",\"cwd\":\"C:\\\\Notas\\\\Educación\"}\n").unwrap();
        assert!(es_del_vault(&r, r"C:\Notas\Educación"));
        assert!(es_del_vault(&r, "C:/Notas/Educación/"));
        assert!(!es_del_vault(&r, r"C:\Notas\Educaci-n"), "misma carpeta de proyecto, otra ruta");
        std::fs::write(&r, "{\"type\":\"summary\"}\n").unwrap();
        assert!(!es_del_vault(&r, r"C:\Notas\Educación"), "sin cwd no se da por suya");
        assert!(!es_del_vault(&d.join("no-existe.jsonl"), r"C:\Notas"));
        let _ = std::fs::remove_dir_all(d);
    }

    /// Una transcripción con la forma real de `agent-*.jsonl` (recortada).
    #[test]
    fn traduce_la_transcripcion_de_un_agente() {
        let jsonl = concat!(
            r#"{"type":"user","isSidechain":true,"agentId":"a1","timestamp":"2026-11-28T14:22:14.000Z","message":{"role":"user","content":"Busca antecedentes de DEF-189"}}"#, "\n",
            r#"{"type":"attachment","agentId":"a1","timestamp":"2026-11-28T14:22:14.100Z"}"#, "\n",
            r#"{"type":"user","isMeta":true,"timestamp":"2026-11-28T14:22:14.200Z","message":{"role":"user","content":"<system-reminder>x</system-reminder>"}}"#, "\n",
            r#"{"type":"assistant","uuid":"u1","timestamp":"2026-11-28T14:22:15.000Z","message":{"id":"msg_1","content":[{"type":"thinking","thinking":""}]}}"#, "\n",
            r#"{"type":"assistant","uuid":"u2","timestamp":"2026-11-28T14:22:16.000Z","message":{"id":"msg_1","content":[{"type":"tool_use","id":"toolu_1","name":"Read","input":{"file_path":"C:\\V\\docs\\Bugs.md"}}]}}"#, "\n",
            r#"{"type":"user","timestamp":"2026-11-28T14:22:17.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"1\tcontenido"}]},"toolUseResult":{"type":"text"}}"#, "\n",
            r#"{"type":"assistant","uuid":"u3","timestamp":"2026-11-28T14:22:18.000Z","message":{"id":"msg_2","content":[{"type":"tool_use","id":"toolu_2","name":"Edit","input":{"file_path":"C:\\V\\a.md","old_string":"x","new_string":"y"}}]}}"#, "\n",
            r#"{"type":"user","timestamp":"2026-11-28T14:22:19.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_2","content":"ok"}]},"toolUseResult":{"filePath":"C:\\V\\a.md","structuredPatch":[{"oldStart":3,"oldLines":2,"newStart":3,"newLines":2,"lines":[" a","-x","+y"]}]}}"#, "\n",
            r#"{"type":"assistant","uuid":"u4","timestamp":"2026-11-28T14:22:20.000Z","message":{"id":"msg_2","content":[{"type":"tool_use","id":"toolu_3","name":"Bash","input":{"command":"rm -rf /"}}]}}"#, "\n",
            r#"{"type":"user","timestamp":"2026-11-28T14:22:21.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_3","is_error":true,"content":[{"type":"text","text":"The user doesn't want to proceed with this tool use."}]}]}}"#, "\n",
            r#"{"type":"assistant","uuid":"u5","timestamp":"2026-11-28T14:22:22.000Z","message":{"id":"msg_3","content":[{"type":"text","text":"DEF-150 se parece."}]}}"#, "\n",
            "esto no es JSON\n",
        );
        let ev = traducir_agente(jsonl.as_bytes(), r"C:\V", "ses", "a1", true);
        let tipos: Vec<&str> = ev.iter().map(|e| e["tipo"].as_str().unwrap()).collect();
        assert_eq!(
            tipos,
            ["mensaje_usuario", "turno_inicio", "paso_inicio", "paso_fin", "paso_inicio", "paso_fin", "paso_inicio", "paso_fin", "texto", "turno_fin"]
        );
        assert!(ev.iter().all(|e| e["agente"] == "a1" && e["sesion"] == "ses" && e["turno"] == "agente-a1"));
        assert_eq!(ev[0]["texto"], "Busca antecedentes de DEF-189");
        assert_eq!(ev[0]["ts"], iso_a_ms("2026-11-28T14:22:14.000Z").unwrap());
        assert_eq!(ev[2]["clase"], "leer");
        assert_eq!(ev[2]["objeto"], "docs/Bugs.md");
        assert_eq!(ev[3]["ok"], true);
        assert_eq!(ev[3]["salida"], "1\tcontenido");
        assert_eq!(ev[4]["clase"], "editar");
        let d = &ev[5]["diferencia"];
        assert_eq!(d["ruta"], "a.md");
        assert_eq!((d["agregadas"].as_u64(), d["quitadas"].as_u64()), (Some(1), Some(1)));
        assert_eq!(d["lineas"][1]["tipo"], "-");
        assert_eq!(d["lineas"][1]["numero"], 4);
        assert_eq!(d["lineas"][2]["tipo"], "+");
        assert_eq!(d["lineas"][2]["numero"], 4);
        assert_eq!(ev[6]["clase"], "ejecutar");
        assert_eq!(ev[6]["objeto"], "rm -rf /");
        assert_eq!(ev[7]["ok"], false);
        assert_eq!(ev[7]["negado"], true);
        assert_eq!(ev[8]["delta"], "DEF-150 se parece.");
        assert_eq!(ev[8]["fin"], true);
        // Sin terminar, no hay turno_fin.
        let ev = traducir_agente(jsonl.as_bytes(), r"C:\V", "ses", "a1", false);
        assert_ne!(ev.last().unwrap()["tipo"], "turno_fin");
    }

    /// Las transcripciones reales de esta PC se traducen sin entrar en pánico
    /// y con un evento por herramienta.
    #[test]
    fn transcripciones_reales_de_esta_pc() {
        let Some(dir) = dir_proyecto(r"C:\Trabajo\GSmart\Mycelium") else { return };
        let Ok(sesiones) = std::fs::read_dir(&dir) else { return };
        let mut probadas = 0;
        for s in sesiones.flatten().filter(|s| s.path().join("subagents").is_dir()).take(2) {
            let sesion = s.file_name().to_string_lossy().to_string();
            for a in std::fs::read_dir(s.path().join("subagents")).unwrap().flatten().take(3) {
                let nombre = a.file_name().to_string_lossy().to_string();
                let Some(id) = nombre.strip_prefix("agent-").and_then(|n| n.strip_suffix(".jsonl")) else { continue };
                let Ok(ev) = leer_agente(&dir, r"C:\Trabajo\GSmart\Mycelium", &sesion, id) else { continue };
                let inicios = ev.iter().filter(|e| e["tipo"] == "paso_inicio").count();
                let fines = ev.iter().filter(|e| e["tipo"] == "paso_fin").count();
                assert!(fines <= inicios + 1, "{nombre}: {inicios} inicios, {fines} fines");
                assert_eq!(ev.first().map(|e| e["tipo"].clone()), Some(json!("mensaje_usuario")), "{nombre}");
                probadas += 1;
            }
        }
        eprintln!("transcripciones reales probadas: {probadas}");
    }
}
