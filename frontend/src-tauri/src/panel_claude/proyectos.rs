//! Lo que Claude Code guarda en `~/.claude/projects/` (`FUN-XL-06`): las
//! sesiones anteriores de un vault y las transcripciones de los subagentes.
//!
//! Solo lectura, y solo lo necesario: de una sesión se leen el principio y el
//! final del `.jsonl` (hay de cientos de MB), y de un subagente su
//! transcripción línea por línea, traducida a `EventoSesion`
//! (`lib/ia/sesion/protocolo.ts`).

use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::Deserialize;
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

/// La misma carpeta, escrita con otras barras o (en Windows) otras mayúsculas,
/// con el prefijo `\\?\` o a la manera de Git Bash (`/c/Users/…`).
#[cfg(test)]
fn misma_carpeta(a: &str, b: &str) -> bool {
    normalizar(a) == normalizar(b)
}

/// Una ruta escrita de una sola forma, para compararla: barras `/`, sin la
/// barra final ni el prefijo `\\?\`, y en Windows en minúsculas y con
/// `/c/Users/…` (Git Bash) pasado a `c:/Users/…`.
fn normalizar(s: &str) -> String {
    let s = s.strip_prefix(r"\\?\").unwrap_or(s).replace('\\', "/");
    let mut s = s.trim_end_matches('/').to_string();
    if cfg!(windows) {
        let b = s.as_bytes();
        if b.len() >= 2 && b[0] == b'/' && b[1].is_ascii_alphabetic() && (b.len() == 2 || b[2] == b'/') {
            s = format!("{}:{}", b[1] as char, &s[2..]);
        }
        s.to_lowercase()
    } else {
        s
    }
}

/// Si `cwd` es la carpeta `vault` o una carpeta dentro de ella (`DEF-237`).
/// Se compara por componentes: `C:\a b\x` no está dentro de `C:\a-b`, aunque
/// las dos compartan la carpeta de `~/.claude/projects/`.
fn dentro_de(cwd: &str, vault: &str) -> bool {
    let (c, v) = (normalizar(cwd), normalizar(vault));
    !v.is_empty() && (c == v || c.strip_prefix(&v).is_some_and(|r| r.starts_with('/')))
}

/// Hasta dónde se busca el primer `cwd` de una transcripción (`DEF-235`).
/// Casi siempre está en los primeros KB, pero Claude Code puede dejar antes
/// líneas largas —`file-history-snapshot` de 25 KB cada una, o un primer
/// mensaje con una imagen pegada, que lleva el `cwd` **después** del
/// contenido— y con un tope de 256 KB esas sesiones no aparecían nunca.
const LIMITE_CWD: usize = 8 * 1024 * 1024;

/// El primer `cwd` de una transcripción de Claude Code. Busca la clave en los
/// bytes y lee solo su texto, sin interpretar la línea entera: así sirve
/// aunque la línea sea enorme o quede cortada. Dentro de un texto JSON las
/// comillas van escapadas (`\"cwd\":`), así que `"cwd":` en crudo solo
/// aparece como clave.
pub fn cwd_de(ruta: &Path) -> Option<String> {
    let mut f = File::open(ruta).ok()?;
    let marca = b"\"cwd\":";
    let mut buf: Vec<u8> = Vec::new();
    let mut bloque = vec![0u8; CABEZA as usize];
    // Desde dónde buscar la marca: lo anterior ya se miró.
    let mut desde = 0usize;
    loop {
        let n = f.read(&mut bloque).ok()?;
        buf.extend_from_slice(&bloque[..n]);
        let ultimo = n == 0 || buf.len() >= LIMITE_CWD;
        loop {
            let Some(i) = buf[desde..].windows(marca.len()).position(|w| w == marca).map(|i| i + desde) else {
                // La marca puede haber quedado cortada al final del bloque.
                desde = buf.len().saturating_sub(marca.len() - 1).max(desde);
                break;
            };
            let mut j = i + marca.len();
            while buf.get(j).is_some_and(|b| b.is_ascii_whitespace()) {
                j += 1;
            }
            if j >= buf.len() {
                desde = i; // el valor sigue en el próximo bloque
                break;
            }
            if buf[j] != b'"' {
                desde = i + 1;
                continue;
            }
            match serde_json::Deserializer::from_slice(&buf[j..]).into_iter::<String>().next() {
                Some(Ok(cwd)) => return Some(cwd),
                Some(Err(e)) if e.is_eof() && !ultimo => {
                    desde = i; // el texto sigue en el próximo bloque
                    break;
                }
                _ => desde = i + 1,
            }
        }
        if ultimo {
            return None;
        }
    }
}

/// Hasta dónde se busca, desde el final, el último `cwd` de una transcripción.
/// La cola de una sesión puede ser una respuesta larga o el resultado de una
/// herramienta; 4 MB alcanzan sin leer transcripciones de cientos de MB.
const LIMITE_ULTIMO_CWD: u64 = 4 * 1024 * 1024;

/// El último `cwd` de una transcripción: el de la carpeta donde la sesión
/// siguió por última vez (`DEF-237`). Lee solo la cola del archivo.
pub fn ultimo_cwd_de(ruta: &Path) -> Option<String> {
    let mut f = File::open(ruta).ok()?;
    let largo = f.metadata().ok()?.len();
    let desde = largo.saturating_sub(LIMITE_ULTIMO_CWD);
    f.seek(SeekFrom::Start(desde)).ok()?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).ok()?;
    let marca = b"\"cwd\":";
    let mut hasta = buf.len();
    while let Some(i) = buf[..hasta].windows(marca.len()).rposition(|w| w == marca) {
        let mut j = i + marca.len();
        while buf.get(j).is_some_and(|b| b.is_ascii_whitespace()) {
            j += 1;
        }
        if buf.get(j) == Some(&b'"') {
            if let Some(Ok(cwd)) = serde_json::Deserializer::from_slice(&buf[j..]).into_iter::<String>().next() {
                return Some(cwd);
            }
        }
        hasta = i;
    }
    None
}

/// Si la transcripción `ruta` es de una sesión de `vault`: su primer **o** su
/// último `cwd` (Claude Code lo escribe en cada mensaje) es el vault o una
/// carpeta dentro de él.
///
/// El `cwd` hace falta porque la carpeta del proyecto se nombra cambiando por
/// `-` todo lo que no es letra o dígito ASCII: dos carpetas cuyas rutas solo
/// difieren en esos caracteres (`Educación` y `Educaci-n`, `a b` y `a-b`)
/// comparten la carpeta de `~/.claude/projects/`. Sin `cwd` legible, no se da
/// por suya.
///
/// No alcanza con que el primero sea idéntico (`DEF-237`): una sesión puede
/// empezar en otra carpeta y retomarse en el vault (Claude Code la guarda en
/// la carpeta del vault con las líneas viejas, del `cwd` viejo), o empezar ya
/// en una subcarpeta.
pub fn es_del_vault(ruta: &Path, vault: &str) -> bool {
    cwd_de(ruta).is_some_and(|cwd| dentro_de(&cwd, vault)) || ultimo_cwd_de(ruta).is_some_and(|cwd| dentro_de(&cwd, vault))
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
        let titulo = titulo_de_sesion(dir, id);
        out.push(Anterior { id: id.to_string(), titulo, creada, actualizada });
    }
    out
}

/// El nombre de una sesión de la carpeta del proyecto `dir`, **como lo ve
/// Claude Code** en `/resume` (`DEF-226`): el `custom-title` del final de su
/// `.jsonl`; si no, el de `<sesión>/custom-title.json`; si no, el resto de
/// [`titulo_de`] (el `custom-title` del principio, `ai-title`, `summary`, el
/// primer mensaje). Es el orden de Claude Code 2.1.332
/// (`customTitleFromTail ?? sidecar ?? customTitle`, y después `aiTitle`).
pub fn titulo_de_sesion(dir: &Path, id: &str) -> Option<String> {
    titulo_con_sidecar(&dir.join(format!("{id}.jsonl")), || titulo_personalizado(&dir.join(id)))
}

/// `<sesión>/custom-title.json` (`{"customTitle": "…", "by": …, "at": …}`), si Claude Code lo dejó.
fn titulo_personalizado(dir_sesion: &Path) -> Option<String> {
    let texto = std::fs::read_to_string(dir_sesion.join("custom-title.json")).ok()?;
    let v: Value = serde_json::from_str(&texto).ok()?;
    limpio(v.get("customTitle")?.as_str()?)
}

/// Renombra una sesión de Claude Code **que no está corriendo**, escribiendo
/// lo mismo que escribe Claude Code al renombrarla (`saveCustomTitle` de
/// 2.1.332, observado en las transcripciones y en el binario): una línea
/// `{"type":"custom-title","customTitle":…,"sessionId":…}` al final del
/// `.jsonl` y el *sidecar* `<sesión>/custom-title.json` con
/// `{"customTitle":…,"by":"user","at":<ISO>}`. Con la sesión viva no sirve:
/// Claude Code vuelve a escribir el título que tiene en memoria (el panel la
/// renombra con `/rename`, orden `renombrar` del adaptador). `DEF-226`.
pub fn renombrar_transcripcion(dir: &Path, id: &str, titulo: &str) -> Result<(), String> {
    use std::io::Write;
    if !es_uuid(id) {
        return Err("El id de la sesión no es válido.".into());
    }
    let ruta = dir.join(format!("{id}.jsonl"));
    if !ruta.is_file() {
        return Err("Claude Code todavía no guardó esta sesión: no hay nada que renombrar.".into());
    }
    let linea = json!({ "type": "custom-title", "customTitle": titulo, "sessionId": id }).to_string();
    // Si la última línea quedó sin salto (un corte), la nueva va en la suya.
    let termina_en_salto = {
        let mut f = File::open(&ruta).map_err(|e| format!("No se pudo leer la sesión de Claude Code: {e}"))?;
        let largo = f.metadata().map(|m| m.len()).unwrap_or(0);
        let mut ultimo = [0u8; 1];
        largo == 0 || (f.seek(SeekFrom::Start(largo - 1)).is_ok() && f.read_exact(&mut ultimo).is_ok() && ultimo[0] == b'\n')
    };
    let texto = format!("{}{linea}\n", if termina_en_salto { "" } else { "\n" });
    std::fs::OpenOptions::new()
        .append(true)
        .open(&ruta)
        .and_then(|mut f| f.write_all(texto.as_bytes()))
        .map_err(|e| format!("No se pudo renombrar la sesión de Claude Code: {e}"))?;
    let carpeta = dir.join(id);
    let sidecar = json!({ "customTitle": titulo, "by": "user", "at": ms_a_iso(ahora_ms()) }).to_string();
    std::fs::create_dir_all(&carpeta)
        .and_then(|_| std::fs::write(carpeta.join("custom-title.json"), sidecar))
        .map_err(|e| format!("No se pudo renombrar la sesión de Claude Code: {e}"))
}

/// Una fecha ISO 8601 en UTC con milisegundos (`2026-11-30T14:33:00.123Z`), el
/// inverso de [`iso_a_ms`] (algoritmo «civil_from_days» de Howard Hinnant).
pub fn ms_a_iso(ms: i64) -> String {
    let (dias, resto) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let z = dias + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    let (h, mi, s, milis) = (resto / 3_600_000, resto / 60_000 % 60, resto / 1000 % 60, resto % 1000);
    format!("{y:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{milis:03}Z")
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
#[cfg(test)]
pub fn titulo_de(ruta: &Path) -> Option<String> {
    titulo_con_sidecar(ruta, || None)
}

/// [`titulo_de`], con el *sidecar* (`custom-title.json`) entre el
/// `custom-title` del final y el del principio, como Claude Code.
fn titulo_con_sidecar(ruta: &Path, sidecar: impl FnOnce() -> Option<String>) -> Option<String> {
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
    // Si el archivo entra en la cabeza, su final es la cabeza misma (para el
    // orden del `custom-title` del final frente al sidecar).
    let cola_lineas = match &cola {
        Some((c, pegada)) => lineas_completas(c, *pegada),
        None => cabeza_lineas.clone(),
    };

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
    let personalizado = buscar(&cola_lineas, "custom-title", "customTitle")
        .or_else(sidecar)
        .or_else(|| buscar(&cabeza_lineas, "custom-title", "customTitle"));
    if let Some(t) = personalizado {
        return Some(recortar(&t, 200));
    }
    for (tipo, campo) in [("ai-title", "aiTitle"), ("summary", "summary")] {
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

/// Tope de la entrada que se reenvía (entera, o nada).
const TOPE_ENTRADA: usize = 16 * 1024;
/// Tope de líneas de una diferencia.
const TOPE_DIFERENCIA: usize = 400;

/// La tabla de herramientas que comparte con el mod (`recursos/mod-claude/hooks/herramientas.js`):
/// la clase, las claves del objeto y los topes. Así un paso se ve igual en vivo
/// (lo traduce el mod) que en una sesión anterior o en la vista de un subagente
/// (lo traduce esto). Lo que sigue a `export default` es JSON estricto.
const TABLA_HERRAMIENTAS: &str = include_str!("../../recursos/mod-claude/hooks/herramientas.js");

#[derive(Deserialize)]
struct Tabla {
    topes: Topes,
    herramientas: HashMap<String, Herramienta>,
}

#[derive(Deserialize)]
struct Topes {
    /// Tope de la salida de un paso, en unidades UTF-16 (como `String.length`).
    salida: usize,
}

#[derive(Deserialize)]
struct Herramienta {
    clase: String,
    #[serde(default)]
    objeto: Vec<String>,
    #[serde(default)]
    ruta: bool,
}

fn tabla() -> &'static Tabla {
    static TABLA: OnceLock<Tabla> = OnceLock::new();
    TABLA.get_or_init(|| {
        let json = TABLA_HERRAMIENTAS
            .rsplit_once("export default")
            .map(|(_, json)| json.trim().trim_end_matches(';'))
            .expect("herramientas.js sin `export default`");
        serde_json::from_str(json).expect("herramientas.js: lo que sigue a `export default` no es JSON estricto")
    })
}

/// La clase de un paso según la herramienta (`ClasePaso` de `protocolo.ts`).
pub fn clase_de(herramienta: &str) -> &'static str {
    if herramienta.starts_with("mcp__") {
        return "mcp";
    }
    tabla().herramientas.get(herramienta).map_or("otro", |h| h.clase.as_str())
}

/// Una ruta del vault, relativa y con `/` («.» si es el vault); si no es del vault, tal cual.
pub fn relativa(vault: &str, ruta: &str) -> String {
    let norm = |s: &str| s.replace('\\', "/");
    let r = norm(ruta);
    let v = norm(vault.trim_end_matches(['/', '\\']));
    if v.is_empty() {
        return ruta.to_string();
    }
    if r.eq_ignore_ascii_case(&v) {
        return ".".to_string();
    }
    if r.len() > v.len() + 1 && r.get(..v.len()).is_some_and(|p| p.eq_ignore_ascii_case(&v)) && r.as_bytes()[v.len()] == b'/' {
        return r[v.len() + 1..].to_string();
    }
    ruta.to_string()
}

/// Sobre qué actúa un paso, para el `objeto` del evento: las claves que dice la
/// tabla, en orden; de un MCP, «servidor · herramienta» (como `objetoPaso` de `pasos.js`).
fn objeto_de(vault: &str, herramienta: &str, entrada: &Value) -> Option<String> {
    if let Some(resto) = herramienta.strip_prefix("mcp__") {
        return Some(resto.split("__").collect::<Vec<_>>().join(" · "));
    }
    let h = tabla().herramientas.get(herramienta)?;
    let valor = h.objeto.iter().find_map(|k| entrada.get(k).and_then(Value::as_str).filter(|v| !v.is_empty()))?;
    Some(if h.ruta { relativa(vault, valor) } else { valor.to_string() })
}

/// La salida de un paso, recortada como en `salidaRecortada` de `pasos.js`.
fn recortar_salida(s: &str) -> String {
    let tope = tabla().topes.salida;
    let total: usize = s.encode_utf16().count();
    if total <= tope {
        return s.to_string();
    }
    let mut unidades = 0;
    let mut corte = 0;
    for (i, c) in s.char_indices() {
        if unidades + c.len_utf16() > tope {
            break;
        }
        unidades += c.len_utf16();
        corte = i + c.len_utf8();
    }
    format!("{}\n… [{} caracteres más]", &s[..corte], total - unidades)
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
    let lineas = lector.lines().map_while(Result::ok);
    traducir(lineas, vault, sesion, Some(agente), terminado)
}

/// Traduce la conversación de una sesión de Claude Code (`<sesion>.jsonl`, o
/// el trozo que se leyó) a eventos del protocolo, como la dibuja el panel:
/// cada mensaje de una persona abre un turno (`cc-<uuid>`) que se cierra con
/// el siguiente (o al final, con `turno_fin`); el texto de la IA como `texto`
/// y cada herramienta como `paso_inicio`/`paso_fin`, como en
/// [`traducir_agente`]. Lo que viene antes del primer mensaje de una persona
/// (el final de un turno que quedó fuera del trozo) se salta. `DEF-215`.
pub fn traducir_sesion<I: IntoIterator<Item = String>>(lineas: I, vault: &str, sesion: &str) -> Vec<Value> {
    traducir(lineas.into_iter(), vault, sesion, None, true)
}

/// Lo común de [`traducir_agente`] (`agente` puesto: un solo turno y todos los
/// eventos con `agente`) y [`traducir_sesion`] (sin `agente`: un turno por
/// mensaje de una persona).
fn traducir<I: Iterator<Item = String>>(lineas: I, vault: &str, sesion: &str, agente: Option<&str>, terminado: bool) -> Vec<Value> {
    let mut turno = agente.map(|a| format!("agente-{a}")).unwrap_or_default();
    let mut eventos = Vec::new();
    let mut abierto = false;
    let mut ultimo_ts = 0i64;
    let mut cuenta = 0usize;
    let ev = |tipo: &str, ts: i64, mut campos: Map<String, Value>| -> Value {
        campos.insert("tipo".into(), json!(tipo));
        campos.insert("sesion".into(), json!(sesion));
        campos.insert("ts".into(), json!(ts));
        if let Some(a) = agente {
            campos.insert("agente".into(), json!(a));
        }
        Value::Object(campos)
    };
    let obj = |v: Value| -> Map<String, Value> {
        match v {
            Value::Object(m) => m,
            _ => Map::new(),
        }
    };
    for linea in lineas {
        let Ok(v) = serde_json::from_str::<Value>(&linea) else { continue };
        let tipo = v.get("type").and_then(Value::as_str).unwrap_or("");
        if tipo != "user" && tipo != "assistant" {
            continue;
        }
        let marcada = |k: &str| v.get(k).and_then(Value::as_bool) == Some(true);
        // En la sesión: ni lo de los subagentes (si viniera mezclado) ni el
        // resumen que Claude Code se escribe al compactar.
        if agente.is_none() && (marcada("isSidechain") || marcada("isCompactSummary")) {
            continue;
        }
        let ts = v.get("timestamp").and_then(Value::as_str).and_then(iso_a_ms).unwrap_or(ultimo_ts);
        let Some(contenido) = v.get("message").and_then(|m| m.get("content")) else { continue };
        if tipo == "user" {
            if marcada("isMeta") {
                continue;
            }
            let texto = texto_de_contenido(contenido).filter(|t| !t.trim().starts_with('<') && !t.trim().is_empty());
            // En la sesión, lo de antes del primer mensaje de una persona se salta.
            if agente.is_none() && !abierto && texto.is_none() {
                continue;
            }
            // El turno anterior terminó con lo último que hizo, no con este mensaje.
            let fin_anterior = ultimo_ts;
            let resultados = matches!(contenido, Value::Array(b) if b.iter().any(|b| b.get("type").and_then(Value::as_str) == Some("tool_result")));
            if texto.is_some() || resultados {
                ultimo_ts = ts;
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
            let Some(texto) = texto else { continue };
            if agente.is_none() {
                // La persona interrumpió: el turno se cierra así; no es un mensaje.
                if texto.trim().starts_with("[Request interrupted") {
                    if abierto {
                        eventos.push(ev("turno_fin", ts, obj(json!({ "turno": turno, "motivo": "interrumpido" }))));
                        abierto = false;
                    }
                    continue;
                }
                // Un mensaje de una persona: cierra el turno anterior y abre otro.
                if abierto {
                    eventos.push(ev("turno_fin", fin_anterior, obj(json!({ "turno": turno, "motivo": "terminado" }))));
                    abierto = false;
                }
                cuenta += 1;
                turno = match v.get("uuid").and_then(Value::as_str) {
                    Some(u) => format!("cc-{u}"),
                    None => format!("cc-{cuenta}"),
                };
            }
            // El encargo (o un mensaje posterior al agente).
            eventos.push(ev("mensaje_usuario", ts, obj(json!({ "turno": turno, "texto": texto }))));
            if !abierto {
                eventos.push(ev("turno_inicio", ts, obj(json!({ "turno": turno }))));
                abierto = true;
            }
            continue;
        }
        // assistant: un bloque de contenido por línea (o varios). En la
        // sesión, sin un turno abierto es el final de uno que quedó fuera.
        if agente.is_none() && !abierto {
            continue;
        }
        ultimo_ts = ts;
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
                    if let Some(o) = objeto_de(vault, herramienta, &entrada) {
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

// ── La conversación de una sesión anterior (`DEF-215`) ──────────────────────

/// Cuánto se lee, como mucho, de una transcripción (desde el final hacia
/// atrás): hay de cientos de MB, casi todo copias de las peticiones a la API.
const TOPE_LECTURA: u64 = 64 * 1024 * 1024;
/// Cuántos mensajes de una persona (turnos) se traen, como mucho.
const TOPE_TURNOS: usize = 60;
/// Cuánto de conversación (líneas `user`/`assistant`) se junta, como mucho.
const TOPE_CONVERSACION: usize = 12 * 1024 * 1024;
/// De a cuánto se lee hacia atrás.
const TROZO: u64 = 4 * 1024 * 1024;

/// La fecha (ms) de la primera línea con `"timestamp"` desde el byte `desde`
/// (la línea cortada del principio no cuenta si `desde > 0`), mirando hasta 1 MB.
fn fecha_desde(f: &mut File, desde: u64) -> Option<i64> {
    const MARCA: &[u8] = b"\"timestamp\":\"";
    f.seek(SeekFrom::Start(desde)).ok()?;
    let mut buf = Vec::new();
    f.take(1024 * 1024).read_to_end(&mut buf).ok()?;
    let inicio = if desde == 0 { 0 } else { buf.iter().position(|b| *b == b'\n')? + 1 };
    let resto = &buf[inicio..];
    let i = resto.windows(MARCA.len()).position(|w| w == MARCA)? + MARCA.len();
    let fin = resto[i..].iter().position(|b| *b == b'"')?;
    iso_a_ms(std::str::from_utf8(&resto[i..i + fin]).ok()?)
}

/// El byte donde empieza lo escrito **desde** `hasta` (ms), buscándolo por
/// bisección sobre las fechas de las líneas (Claude Code las escribe en orden).
/// Aproximado al MB: lo que se cuela del otro lado lo filtra [`leer_sesion`].
fn corte_por_fecha(f: &mut File, largo: u64, hasta: i64) -> u64 {
    let (mut lo, mut hi) = (0u64, largo);
    while hi - lo > 1024 * 1024 {
        let medio = lo + (hi - lo) / 2;
        match fecha_desde(f, medio) {
            Some(t) if t < hasta => lo = medio,
            _ => hi = medio,
        }
    }
    // Hasta el final del MB siguiente: [`leer_sesion`] descarta lo posterior.
    (hi + 1024 * 1024).min(largo)
}

/// La fecha de la primera línea de la transcripción que tenga una.
pub fn primera_fecha(ruta: &Path) -> Option<i64> {
    fecha_desde(&mut File::open(ruta).ok()?, 0)
}

/// Si una línea es de la conversación (`user` o `assistant`), mirando el texto
/// antes de parsear: la mayoría son otras cosas, y grandes.
fn es_de_conversacion(l: &[u8]) -> bool {
    const U: &[u8] = b"\"type\":\"user\"";
    const A: &[u8] = b"\"type\":\"assistant\"";
    l.windows(U.len()).any(|w| w == U) || l.windows(A.len()).any(|w| w == A)
}

/// Si una línea de la conversación es un mensaje de una persona (para contar turnos).
fn es_mensaje_de_persona(v: &Value) -> bool {
    primer_texto_de_usuario(v).is_some() && v.get("isSidechain").and_then(Value::as_bool) != Some(true)
}

/// La conversación de una sesión de Claude Code traducida a eventos del panel
/// ([`traducir_sesion`]). Solo lo escrito **antes** de `hasta` (ms) si se da:
/// lo de después lo tiene el registro del panel, que la retomó.
///
/// Acotado: se lee desde el final hacia atrás, de a 4 MB, quedándose solo con
/// las líneas de la conversación, hasta juntar [`TOPE_TURNOS`] mensajes de una
/// persona, [`TOPE_CONVERSACION`] bytes de conversación o [`TOPE_LECTURA`]
/// bytes leídos. Lo más viejo queda fuera (sigue en Claude Code). Devuelve los
/// eventos y si quedó algo fuera.
pub fn leer_sesion(ruta: &Path, vault: &str, sesion: &str, hasta: Option<i64>) -> Result<(Vec<Value>, bool), String> {
    let mut f = File::open(ruta).map_err(|_| "No se encontró la conversación de esa sesión en Claude Code.".to_string())?;
    let largo = f.metadata().map(|m| m.len()).unwrap_or(0);
    let fin = match hasta {
        Some(h) => corte_por_fecha(&mut f, largo, h),
        None => largo,
    };
    // Las líneas de la conversación, de la última a la primera.
    let mut lineas: Vec<Vec<u8>> = Vec::new();
    let (mut personas, mut juntado, mut leido) = (0usize, 0usize, 0u64);
    let mut pos = fin;
    // Lo que quedó de la izquierda del trozo anterior (el final de una línea).
    let mut resto: Vec<u8> = Vec::new();
    let mut recortada = false;
    'leer: while pos > 0 {
        if leido >= TOPE_LECTURA || personas >= TOPE_TURNOS || juntado >= TOPE_CONVERSACION {
            recortada = true;
            break;
        }
        let desde = pos.saturating_sub(TROZO);
        let mut trozo = vec![0u8; (pos - desde) as usize];
        f.seek(SeekFrom::Start(desde)).map_err(|e| e.to_string())?;
        f.read_exact(&mut trozo).map_err(|e| e.to_string())?;
        leido += pos - desde;
        pos = desde;
        trozo.extend_from_slice(&resto);
        // La primera parte puede estar cortada (sigue en el trozo de la izquierda).
        let mut partes = trozo.split(|b| *b == b'\n');
        let primera = partes.next().unwrap_or_default().to_vec();
        let completas: Vec<&[u8]> = partes.collect();
        for l in completas.into_iter().rev() {
            if !es_de_conversacion(l) {
                continue;
            }
            let Ok(v) = serde_json::from_slice::<Value>(l) else { continue };
            if hasta.is_some_and(|h| v.get("timestamp").and_then(Value::as_str).and_then(iso_a_ms).is_some_and(|t| t >= h)) {
                continue;
            }
            juntado += l.len();
            lineas.push(l.to_vec());
            if es_mensaje_de_persona(&v) {
                personas += 1;
                if personas >= TOPE_TURNOS {
                    recortada = true;
                    break 'leer;
                }
            }
        }
        resto = primera;
    }
    // La primera línea del archivo (o la del corte) también cuenta.
    if pos == 0 && !recortada && !resto.is_empty() && es_de_conversacion(&resto) {
        if let Ok(v) = serde_json::from_slice::<Value>(&resto) {
            if !hasta.is_some_and(|h| v.get("timestamp").and_then(Value::as_str).and_then(iso_a_ms).is_some_and(|t| t >= h)) {
                lineas.push(resto);
            }
        }
    }
    let texto = lineas.into_iter().rev().filter_map(|l| String::from_utf8(l).ok());
    Ok((traducir_sesion(texto, vault, sesion), recortada))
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
        // El vault mismo es «.», como en el mod.
        assert_eq!(relativa(r"C:\V\", r"C:\V"), ".");
    }

    /// Los mismos casos que `prueba/test-herramientas.mjs` del mod: un paso se ve
    /// igual en vivo y desde una transcripción.
    #[test]
    fn traductor_igual_que_el_mod() {
        let casos: Value = serde_json::from_str(include_str!("../../recursos/mod-claude/prueba/casos-herramientas.json")).unwrap();
        let vault = casos["vault"].as_str().unwrap();
        for c in casos["casos"].as_array().unwrap() {
            let h = c["herramienta"].as_str().unwrap();
            assert_eq!(clase_de(h), c["clase"].as_str().unwrap(), "{h}");
            assert_eq!(objeto_de(vault, h, &c["entrada"]).as_deref(), c["objeto"].as_str(), "{h}");
        }
    }

    #[test]
    fn salida_recortada_como_en_el_mod() {
        let tope = tabla().topes.salida;
        assert_eq!(tope, 8 * 1024);
        assert_eq!(recortar_salida("corto"), "corto");
        let largo = "x".repeat(tope + 5);
        assert_eq!(recortar_salida(&largo), format!("{}\n… [5 caracteres más]", "x".repeat(tope)));
        // Se cuenta en UTF-16, como `String.length`: «ó» vale 1 y un emoji, 2.
        let con_acento = "ó".repeat(tope + 1);
        assert_eq!(recortar_salida(&con_acento), format!("{}\n… [1 caracteres más]", "ó".repeat(tope)));
        let con_emoji = format!("{}😀", "x".repeat(tope - 1));
        assert_eq!(recortar_salida(&con_emoji), format!("{}\n… [2 caracteres más]", "x".repeat(tope - 1)));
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
    fn renombrar_una_sesion_parada_escribe_lo_mismo_que_claude_code() {
        let d = temporal("renombrar");
        let id = "11111111-2222-3333-4444-555555555555";
        let ruta = d.join(format!("{id}.jsonl"));
        // Sin transcripción no hay sesión de Claude Code que renombrar.
        assert!(renombrar_transcripcion(&d, id, "X").is_err());
        assert!(renombrar_transcripcion(&d, "../x", "X").is_err());
        // Una sesión con su título de IA y un sidecar viejo (de un `/rename` anterior).
        std::fs::write(&ruta, concat!(
            r#"{"type":"user","cwd":"C:\\V","message":{"role":"user","content":"hola"}}"#, "\n",
            r#"{"type":"ai-title","aiTitle":"Automático","sessionId":"11111111-2222-3333-4444-555555555555"}"#,
        ))
        .unwrap();
        std::fs::create_dir_all(d.join(id)).unwrap();
        std::fs::write(d.join(id).join("custom-title.json"), r#"{"customTitle":"Viejo"}"#).unwrap();
        assert_eq!(titulo_de_sesion(&d, id).as_deref(), Some("Viejo"), "el sidecar gana al ai-title");
        renombrar_transcripcion(&d, id, "Nombre nuevo").unwrap();
        assert_eq!(titulo_de_sesion(&d, id).as_deref(), Some("Nombre nuevo"));
        let texto = std::fs::read_to_string(&ruta).unwrap();
        // La línea cortada no se pega con la nueva: cada una, en la suya.
        let ultima = texto.lines().last().unwrap();
        let v: Value = serde_json::from_str(ultima).unwrap();
        assert_eq!(v, json!({ "type": "custom-title", "customTitle": "Nombre nuevo", "sessionId": id }));
        assert!(texto.ends_with('\n'));
        assert!(texto.lines().all(|l| serde_json::from_str::<Value>(l).is_ok()));
        let sidecar: Value = serde_json::from_str(&std::fs::read_to_string(d.join(id).join("custom-title.json")).unwrap()).unwrap();
        assert_eq!((sidecar["customTitle"].as_str(), sidecar["by"].as_str()), (Some("Nombre nuevo"), Some("user")));
        assert!(iso_a_ms(sidecar["at"].as_str().unwrap()).is_some());
        // Un `custom-title` al final de la transcripción manda sobre el sidecar
        // (un `/rename` de una versión que no lo escribe).
        std::fs::write(d.join(id).join("custom-title.json"), r#"{"customTitle":"Sidecar"}"#).unwrap();
        assert_eq!(titulo_de_sesion(&d, id).as_deref(), Some("Nombre nuevo"));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn fecha_iso_ida_y_vuelta() {
        for iso in ["1970-01-01T00:00:00.000Z", "2026-11-30T14:33:09.123Z", "2024-02-29T23:59:59.999Z", "2000-03-01T00:00:00.001Z"] {
            assert_eq!(ms_a_iso(iso_a_ms(iso).unwrap()), iso);
        }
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

    /// `DEF-237`: tres sesiones reales de un vault que no aparecían. Una empezó
    /// en otra carpeta y se retomó en el vault; las otras dos empiezan en una
    /// subcarpeta.
    #[test]
    fn una_sesion_retomada_o_en_una_subcarpeta_es_del_vault() {
        let d = temporal("cwd-def-237");
        let r = d.join("s.jsonl");
        let linea = |cwd: &str| format!("{{\"type\":\"user\",\"cwd\":{}}}\n", serde_json::to_string(cwd).unwrap());
        let vault = r"C:\Users\ana\Documents\ASDD-Modular";

        // Empezó en `ASDD` y siguió en el vault (y en sus subcarpetas, con Git Bash).
        let mut t = linea(r"C:\Users\ana\Documents\ASDD").repeat(3);
        t.push_str(&linea(r"C:\Users\ana\Documents\ASDD\rearquitectura"));
        t.push_str(&linea(vault));
        t.push_str(&linea("/c/Users/ana/Documents/ASDD-Modular/cli"));
        std::fs::write(&r, &t).unwrap();
        assert_eq!(cwd_de(&r).as_deref(), Some(r"C:\Users\ana\Documents\ASDD"));
        assert_eq!(ultimo_cwd_de(&r).as_deref(), Some("/c/Users/ana/Documents/ASDD-Modular/cli"));
        assert!(!cfg!(windows) || es_del_vault(&r, vault), "retomada en el vault");
        assert!(!es_del_vault(&r, r"C:\Users\ana\Documents\Otro"));

        // Empieza en una subcarpeta del vault.
        std::fs::write(&r, linea(r"C:\Users\ana\Documents\ASDD-Modular\project-structure-modular\documentation\decisions")).unwrap();
        assert!(es_del_vault(&r, vault));
        assert!(es_del_vault(&r, r"C:\Users\ana\Documents\ASDD-Modular\"));

        // El último `cwd` se encuentra aunque la cola tenga líneas largas sin `cwd`.
        let mut t = linea(r"C:\Otra");
        t.push_str(&linea(vault));
        t.push_str(&format!("{{\"type\":\"assistant\",\"x\":\"{}\"}}\n", "a".repeat(300_000)));
        std::fs::write(&r, &t).unwrap();
        assert!(es_del_vault(&r, vault));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn dentro_de_compara_por_componentes() {
        assert!(dentro_de(r"C:\Notas\Educación", r"C:\Notas\Educación"));
        assert!(dentro_de(r"C:\Notas\Educación\sub\x", r"C:\Notas\Educación"));
        assert!(!dentro_de(r"C:\Notas\Educación", r"C:\Notas\Educaci-n"), "comparten carpeta de proyecto");
        assert!(!dentro_de(r"C:\a b\x", r"C:\a-b"));
        assert!(!dentro_de(r"C:\Notas\EducaciónVieja", r"C:\Notas\Educación"), "prefijo sin separador");
        assert!(!dentro_de(r"C:\Users\ana\Documents\ASDD", r"C:\Users\ana\Documents\ASDD-Modular"));
        assert!(!dentro_de(r"C:\Notas", ""));
        assert!(!cfg!(windows) || dentro_de("/c/Notas/Educación/sub", r"C:\Notas\Educación"));
    }

    /// `DEF-235`: una sesión de la terminal cuyo primer `cwd` queda lejos del
    /// principio no aparecía en la lista. La forma es la de una transcripción
    /// real de esta PC (recortada): metadatos, trece `file-history-snapshot`
    /// de ~26 KB y recién ahí la primera línea con `cwd`, a 325 KB.
    #[test]
    fn el_cwd_se_encuentra_aunque_este_lejos_del_principio() {
        let d = temporal("cwd-lejos");
        let vault = r"C:\Users\ana\AppData\Local\Temp\claude\C--x\scratchpad\vault-prueba-2.6.0";
        let cwd = serde_json::to_string(vault).unwrap();
        let foto = format!("{{\"type\":\"file-history-snapshot\",\"snapshot\":{{\"x\":\"{}\"}}}}\n", "a".repeat(26_000));
        let r = d.join("s.jsonl");

        // Metadatos y fotos de archivos antes del primer `cwd`.
        let mut t = String::from("{\"type\":\"custom-title\",\"customTitle\":\"x\"}\n{\"type\":\"mode\",\"mode\":\"normal\"}\n");
        for _ in 0..13 {
            t.push_str(&foto);
        }
        t.push_str(&format!("{{\"type\":\"system\",\"cwd\":{cwd}}}\n"));
        assert!(t.len() > CABEZA as usize);
        std::fs::write(&r, &t).unwrap();
        assert_eq!(cwd_de(&r).as_deref(), Some(vault));
        assert!(es_del_vault(&r, vault));

        // El primer mensaje con una imagen pegada: el `cwd` va después del contenido.
        let imagen = "QUJD".repeat(300_000);
        std::fs::write(
            &r,
            format!("{{\"type\":\"user\",\"message\":{{\"role\":\"user\",\"content\":[{{\"type\":\"image\",\"source\":{{\"data\":\"{imagen}\"}}}}]}},\"cwd\":{cwd}}}\n"),
        )
        .unwrap();
        assert!(es_del_vault(&r, vault));

        // La marca y el valor partidos en el borde de un bloque de lectura.
        for corte in [3usize, 6, 9, 20] {
            let relleno = (CABEZA as usize) - corte;
            std::fs::write(&r, format!("{}\n{{\"cwd\":{cwd}}}\n", "x".repeat(relleno - 1))).unwrap();
            assert!(es_del_vault(&r, vault), "corte {corte}");
        }

        // Un `cwd` escapado dentro de un texto no cuenta; el de verdad, sí.
        std::fs::write(&r, format!("{{\"type\":\"user\",\"message\":\"{{\\\"cwd\\\":\\\"C:\\\\\\\\Otro\\\"}}\",\"cwd\":{cwd}}}\n")).unwrap();
        assert_eq!(cwd_de(&r).as_deref(), Some(vault));

        // A la manera de Git Bash (Windows).
        assert!(!cfg!(windows) || misma_carpeta("/c/Users/ana/v", r"C:\Users\ana\v"));
        assert!(misma_carpeta(r"\\?\C:\Users\ana\v", r"C:\Users\ana\v"));
        let _ = std::fs::remove_dir_all(d);
    }

    /// `DEF-235`, de punta a punta: la carpeta de proyecto de un vault con
    /// puntos y guiones (`vault-prueba-2.6.0` → `vault-prueba-2-6-0`) se
    /// encuentra y su sesión de la terminal se lista, con el `cwd` lejos.
    #[test]
    fn una_sesion_de_la_terminal_de_un_vault_con_puntos_se_lista() {
        let base = temporal("lista-puntos");
        let vault = base.join("scratchpad").join("vault-prueba-2.6.0");
        let vault_s = vault.to_string_lossy().to_string();
        let proyectos = base.join("projects");
        let carpeta = proyectos.join(carpeta_proyecto(&vault_s));
        assert!(carpeta.to_string_lossy().ends_with("scratchpad-vault-prueba-2-6-0"));
        std::fs::create_dir_all(&carpeta).unwrap();
        let id = "7d2468d4-7b2a-44ef-9c5d-05907b97f197";
        let mut t = String::new();
        for _ in 0..13 {
            t.push_str(&format!("{{\"type\":\"file-history-snapshot\",\"snapshot\":{{\"x\":\"{}\"}}}}\n", "a".repeat(26_000)));
        }
        t.push_str(&format!(
            "{{\"type\":\"user\",\"message\":{{\"role\":\"user\",\"content\":\"hola desde la terminal\"}},\"cwd\":{},\"timestamp\":\"2026-12-02T03:50:36.899Z\"}}\n",
            serde_json::to_string(&vault_s).unwrap()
        ));
        std::fs::write(carpeta.join(format!("{id}.jsonl")), t).unwrap();

        let dir = buscar_proyecto(&proyectos, &format!("{vault_s}/")).expect("la carpeta del proyecto");
        let s = sesiones_de(&dir, &vault_s);
        assert_eq!(s.len(), 1, "{s:?}");
        assert_eq!(s[0].id, id);
        let _ = std::fs::remove_dir_all(base);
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

    fn linea_usuario(uuid: &str, ts: &str, texto: &str) -> String {
        json!({"type":"user","uuid":uuid,"cwd":"C:\\V","timestamp":ts,"message":{"role":"user","content":texto}}).to_string()
    }
    fn linea_ia(uuid: &str, ts: &str, texto: &str) -> String {
        json!({"type":"assistant","uuid":uuid,"timestamp":ts,"message":{"id":format!("msg_{uuid}"),"content":[{"type":"text","text":texto}]}}).to_string()
    }

    /// `DEF-215`: la conversación de una sesión de la terminal, como la dibuja el panel.
    #[test]
    fn traduce_la_conversacion_de_una_sesion() {
        let lineas = vec![
            // El final de un turno que quedó fuera del trozo leído: se salta.
            linea_ia("u0", "2026-11-29T10:00:00.000Z", "resto de antes"),
            r#"{"type":"user","timestamp":"2026-11-29T10:00:00.500Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_0","content":"x"}]}}"#.to_string(),
            linea_usuario("u1", "2026-11-29T10:00:01.000Z", "Lee a.md"),
            r#"{"type":"assistant","uuid":"u2","timestamp":"2026-11-29T10:00:02.000Z","message":{"id":"msg_2","content":[{"type":"tool_use","id":"toolu_1","name":"Read","input":{"file_path":"C:\\V\\a.md"}}]}}"#.to_string(),
            r#"{"type":"user","timestamp":"2026-11-29T10:00:03.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_1","content":"azul"}]}}"#.to_string(),
            linea_ia("u3", "2026-11-29T10:00:04.000Z", "Es azul."),
            r#"{"type":"user","isCompactSummary":true,"timestamp":"2026-11-29T10:00:05.000Z","message":{"role":"user","content":"This session is being continued"}}"#.to_string(),
            r#"{"type":"user","isSidechain":true,"timestamp":"2026-11-29T10:00:05.000Z","message":{"role":"user","content":"encargo de un agente"}}"#.to_string(),
            r#"{"type":"user","timestamp":"2026-11-29T10:00:05.500Z","message":{"role":"user","content":"<command-name>/model</command-name>"}}"#.to_string(),
            linea_usuario("u4", "2026-11-29T10:00:06.000Z", "Otra cosa"),
            linea_ia("u5", "2026-11-29T10:00:07.000Z", "Empiezo…"),
            linea_usuario("u6", "2026-11-29T10:00:08.000Z", "[Request interrupted by user]"),
            linea_usuario("u7", "2026-11-29T10:00:09.000Z", "Última"),
            linea_ia("u8", "2026-11-29T10:00:10.000Z", "Listo."),
        ];
        let ev = traducir_sesion(lineas, r"C:\V", "ses");
        let tipos: Vec<&str> = ev.iter().map(|e| e["tipo"].as_str().unwrap()).collect();
        assert_eq!(
            tipos,
            [
                "mensaje_usuario", "turno_inicio", "paso_inicio", "paso_fin", "texto", "turno_fin",
                "mensaje_usuario", "turno_inicio", "texto", "turno_fin",
                "mensaje_usuario", "turno_inicio", "texto", "turno_fin",
            ]
        );
        assert!(ev.iter().all(|e| e["sesion"] == "ses" && e.get("agente").is_none()));
        assert_eq!(ev[0]["texto"], "Lee a.md");
        assert_eq!(ev[0]["turno"], "cc-u1");
        assert_eq!(ev[2]["objeto"], "a.md");
        assert_eq!(ev[3]["salida"], "azul");
        assert_eq!(ev[4]["delta"], "Es azul.");
        assert_eq!((ev[5]["turno"].as_str(), ev[5]["motivo"].as_str()), (Some("cc-u1"), Some("terminado")));
        // Cierra con lo último del turno, no con el mensaje siguiente.
        assert_eq!(ev[5]["ts"], iso_a_ms("2026-11-29T10:00:04.000Z").unwrap());
        assert_eq!(ev[6]["texto"], "Otra cosa");
        assert_eq!(ev[9]["motivo"], "interrumpido");
        assert_eq!(ev[10]["turno"], "cc-u7");
        assert_eq!(ev[13]["ts"], iso_a_ms("2026-11-29T10:00:10.000Z").unwrap());
    }

    /// `DEF-215`: se lee desde el final, acotado, y solo lo anterior a `hasta`.
    #[test]
    fn lee_la_conversacion_de_una_sesion_acotada() {
        let d = temporal("leer-sesion");
        let ruta = d.join("s.jsonl");
        let mut t = String::new();
        // Relleno grande entre turnos (como las copias de las peticiones a la API),
        // para que la lectura cruce varios trozos.
        let relleno = format!("{{\"type\":\"api-request-blob\",\"x\":\"{}\"}}\n", "z".repeat(400 * 1024));
        for i in 0..40 {
            let ts = |s: u32| format!("2026-11-29T10:{:02}:{:02}.000Z", i, s);
            t.push_str(&linea_usuario(&format!("p{i}"), &ts(0), &format!("pregunta {i}")));
            t.push('\n');
            t.push_str(&relleno);
            t.push_str(&linea_ia(&format!("r{i}"), &ts(1), &format!("respuesta {i}")));
            t.push('\n');
        }
        std::fs::write(&ruta, &t).unwrap();
        assert!(t.len() as u64 > 3 * TROZO);
        assert_eq!(primera_fecha(&ruta), iso_a_ms("2026-11-29T10:00:00.000Z"));

        // Toda: los 40 turnos, en orden.
        let (ev, recortada) = leer_sesion(&ruta, r"C:\V", "s", None).unwrap();
        let mensajes: Vec<&str> = ev.iter().filter(|e| e["tipo"] == "mensaje_usuario").map(|e| e["texto"].as_str().unwrap()).collect();
        assert_eq!(mensajes.len(), 40);
        assert_eq!((mensajes[0], mensajes[39]), ("pregunta 0", "pregunta 39"));
        assert!(!recortada);
        assert_eq!(ev.iter().filter(|e| e["tipo"] == "texto").count(), 40);

        // Solo lo de antes de que el panel la retomara (las 10:25).
        let hasta = iso_a_ms("2026-11-29T10:25:00.000Z");
        let (ev, _) = leer_sesion(&ruta, r"C:\V", "s", hasta).unwrap();
        let mensajes: Vec<&str> = ev.iter().filter(|e| e["tipo"] == "mensaje_usuario").map(|e| e["texto"].as_str().unwrap()).collect();
        assert_eq!(mensajes.len(), 25, "{mensajes:?}");
        assert_eq!(mensajes.last(), Some(&"pregunta 24"));
        assert_eq!(ev.last().unwrap()["tipo"], "turno_fin");

        // Con más turnos que el tope: los últimos, enteros.
        let mut largo = String::new();
        for i in 0..(TOPE_TURNOS + 5) {
            largo.push_str(&linea_usuario(&format!("q{i}"), "2026-11-29T11:00:00.000Z", &format!("q {i}")));
            largo.push('\n');
            largo.push_str(&linea_ia(&format!("a{i}"), "2026-11-29T11:00:01.000Z", &format!("a {i}")));
            largo.push('\n');
        }
        std::fs::write(&ruta, &largo).unwrap();
        let (ev, recortada) = leer_sesion(&ruta, r"C:\V", "s", None).unwrap();
        let mensajes: Vec<&str> = ev.iter().filter(|e| e["tipo"] == "mensaje_usuario").map(|e| e["texto"].as_str().unwrap()).collect();
        assert!(recortada);
        assert_eq!(mensajes.len(), TOPE_TURNOS);
        assert_eq!(mensajes.last().copied(), Some(format!("q {}", TOPE_TURNOS + 4)).as_deref());
        assert_eq!(ev[0]["tipo"], "mensaje_usuario", "empieza con un turno entero");

        // Una sola línea, sin salto final.
        std::fs::write(&ruta, linea_usuario("u", "2026-11-29T12:00:00.000Z", "sola")).unwrap();
        let (ev, _) = leer_sesion(&ruta, r"C:\V", "s", None).unwrap();
        assert_eq!(ev[0]["texto"], "sola");
        let _ = std::fs::remove_dir_all(d);
    }

    /// Prueba a mano: `MIC_SESION=<ruta .jsonl> MIC_VAULT=<vault> cargo test --lib
    /// sesion_a_mano -- --ignored --nocapture` imprime lo que vería el panel.
    #[test]
    #[ignore]
    fn sesion_a_mano() {
        let (Ok(ruta), Ok(vault)) = (std::env::var("MIC_SESION"), std::env::var("MIC_VAULT")) else { return };
        let ruta = PathBuf::from(ruta);
        assert!(es_del_vault(&ruta, &vault), "la transcripción no es del vault");
        let (ev, _) = leer_sesion(&ruta, &vault, "s", None).unwrap();
        for e in ev {
            eprintln!("{e}");
        }
    }

    /// La transcripción real más grande de esta PC se lee acotada (y rápido).
    #[test]
    fn la_conversacion_de_una_sesion_real_grande() {
        let Some(dir) = dir_proyecto(r"C:\Trabajo\GSmart\Mycelium") else { return };
        let Some(mayor) = std::fs::read_dir(&dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().ends_with(".jsonl"))
            .max_by_key(|e| e.metadata().map(|m| m.len()).unwrap_or(0))
        else {
            return;
        };
        let inicio = std::time::Instant::now();
        let (ev, recortada) = leer_sesion(&mayor.path(), r"C:\Trabajo\GSmart\Mycelium", "s", None).unwrap();
        let tamano: usize = ev.iter().map(|e| e.to_string().len()).sum();
        eprintln!(
            "{} ({} MB): {} eventos, {} KB, recortada {recortada}, {:?}",
            mayor.file_name().to_string_lossy(),
            mayor.metadata().unwrap().len() / 1024 / 1024,
            ev.len(),
            tamano / 1024,
            inicio.elapsed()
        );
        assert!(ev.iter().filter(|e| e["tipo"] == "mensaje_usuario").count() <= TOPE_TURNOS);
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
