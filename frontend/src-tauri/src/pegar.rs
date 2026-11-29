//! Pegar una imagen o archivos del portapapeles con Ctrl+V (`FUN-S-48`), en la
//! consola integrada (escribe la ruta, como al soltar, `FUN-S-43`) y en el
//! compositor del panel de Claude (la agrega como adjunto).
//!
//! El texto se sigue pegando como siempre: esto solo entra cuando el
//! portapapeles **no** trae texto, y el frontend lo decide en el evento `paste`
//! (`lib/pegarPortapapeles.ts`).
//!
//! ## Archivos copiados en el Explorador
//!
//! [`portapapeles_archivos`] lee `CF_HDROP` directo del portapapeles de Windows:
//! la página no puede saber la ruta de un archivo copiado. Fuera de Windows no
//! hay nada que leer y devuelve una lista vacía.
//!
//! ## Una imagen (captura, Paint, el navegador)
//!
//! La imagen la lee la página del evento `paste` (WebView2 la entrega como un
//! PNG) y la manda acá con [`pegar_imagen`], por IPC binario. Sin duplicados
//! (decisión del usuario, 2026-11-29): Recortes de Windows ya guarda cada
//! captura en la carpeta de capturas de pantalla, así que primero se busca ahí
//! la **más reciente** (de los últimos [`VENTANA_RECIENTE`]) con **los mismos
//! píxeles** ([`captura_coincidente`]); si la hay, se usa ese archivo. Si no,
//! se guarda una copia en `<vault>/.mycelium/pegados/`, que se borra sola a los
//! [`DIAS_PEGADOS`] días ([`limpiar_pegados`], al abrir el vault y al pegar).
//!
//! La carpeta de capturas se ubica con `SHGetKnownFolderPath(FOLDERID_Screenshots)`,
//! que respeta OneDrive y el idioma. Fuera de Windows no existe igual: ahí
//! siempre se guarda la copia. La misma ruta se le pasa al mod del panel de
//! Claude (`MYCELIUM_PANEL_CAPTURAS`) para ofrecer «Permitir siempre» al leer
//! dentro de ella.
//!
//! Las funciones de la API de Windows se declaran a mano (`ffi`) en vez de
//! sumar las features `Win32_UI_Shell` y compañía al crate `windows`: son
//! cinco funciones, y esa feature compila un módulo enorme.

use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Lo más grande que se acepta pegar (los bytes de la imagen, comprimida).
pub const TOPE_BYTES: usize = 40 * 1024 * 1024;
/// Lo más grande que se decodifica para comparar (ancho × alto).
const TOPE_PIXELES: u64 = 80_000_000;
/// Qué tan reciente tiene que ser una captura para buscarla.
pub const VENTANA_RECIENTE: Duration = Duration::from_secs(180);
/// Cuántas capturas recientes se comparan como mucho.
const MAX_CANDIDATAS: usize = 5;
/// A los cuántos días se borra una copia pegada.
pub const DIAS_PEGADOS: u64 = 7;
/// Dónde se guardan las copias, relativo al vault.
pub const CARPETA_PEGADOS: [&str; 2] = [".mycelium", "pegados"];

/// Los formatos que se aceptan, por su firma: la extensión con que se guardan.
pub fn extension_de(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("png")
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("jpg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("gif")
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else {
        None
    }
}

/// Las extensiones que puede tener una copia pegada (las de [`extension_de`]).
const EXTENSIONES: [&str; 4] = ["png", "jpg", "gif", "webp"];

// ── Comparar píxeles ─────────────────────────────────────────────────────────

/// Un PNG listo para leer fila por fila, en color de 8 bits.
fn lector(bytes: &[u8]) -> Option<png::Reader<Cursor<&[u8]>>> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let lector = decoder.read_info().ok()?;
    let info = lector.info();
    if u64::from(info.width) * u64::from(info.height) > TOPE_PIXELES {
        return None;
    }
    Some(lector)
}

/// Una fila como RGB (sin alfa: el portapapeles lo pierde o lo inventa según
/// el programa, y lo que importa es lo que se ve).
fn a_rgb(fila: &[u8], color: png::ColorType, salida: &mut Vec<u8>) {
    salida.clear();
    match color {
        png::ColorType::Rgb => salida.extend_from_slice(fila),
        png::ColorType::Rgba => {
            for p in fila.chunks_exact(4) {
                salida.extend_from_slice(&p[..3]);
            }
        }
        png::ColorType::Grayscale => {
            for &g in fila {
                salida.extend_from_slice(&[g, g, g]);
            }
        }
        png::ColorType::GrayscaleAlpha => {
            for p in fila.chunks_exact(2) {
                salida.extend_from_slice(&[p[0], p[0], p[0]]);
            }
        }
        // Con `normalize_to_color8` la paleta ya viene expandida.
        png::ColorType::Indexed => salida.extend_from_slice(fila),
    }
}

/// Si dos PNG tienen los mismos píxeles: mismo ancho y alto, y el mismo color
/// en cada uno (sin mirar el alfa). Se comparan fila por fila, sin tener nunca
/// las dos imágenes enteras en memoria.
///
/// Un PNG entrelazado (Adam7) solo se compara con otro entrelazado: sus filas
/// salen por pasadas. Recortes y WebView2 no entrelazan.
pub fn mismos_pixeles(a: &[u8], b: &[u8]) -> bool {
    let (Some(mut la), Some(mut lb)) = (lector(a), lector(b)) else {
        return false;
    };
    let (ia, ib) = (la.info(), lb.info());
    if ia.width != ib.width || ia.height != ib.height || ia.interlaced != ib.interlaced {
        return false;
    }
    let (ca, _) = la.output_color_type();
    let (cb, _) = lb.output_color_type();
    let (mut ra, mut rb) = (Vec::new(), Vec::new());
    loop {
        let fa = match la.next_row() {
            Ok(f) => f.map(|f| {
                a_rgb(f.data(), ca, &mut ra);
            }),
            Err(_) => return false,
        };
        let fb = match lb.next_row() {
            Ok(f) => f.map(|f| {
                a_rgb(f.data(), cb, &mut rb);
            }),
            Err(_) => return false,
        };
        match (fa, fb) {
            (None, None) => return true,
            (Some(()), Some(())) if ra == rb => continue,
            _ => return false,
        }
    }
}

/// Si los bytes son un PNG que se puede leer entero (no se guarda basura).
pub fn png_valido(bytes: &[u8]) -> bool {
    let Some(mut l) = lector(bytes) else { return false };
    loop {
        match l.next_row() {
            Ok(Some(_)) => {}
            Ok(None) => return true,
            Err(_) => return false,
        }
    }
}

// ── La captura que coincide ──────────────────────────────────────────────────

/// La captura más reciente de `carpeta` con los mismos píxeles que `png`:
/// solo `.png`, modificadas en los últimos [`VENTANA_RECIENTE`] respecto de
/// `ahora`, de la más nueva a la más vieja y como mucho [`MAX_CANDIDATAS`].
/// No entra en subcarpetas.
pub fn captura_coincidente(png: &[u8], carpeta: &Path, ahora: SystemTime) -> Option<PathBuf> {
    let desde = ahora.checked_sub(VENTANA_RECIENTE)?;
    // Un reloj que se adelanta un poco no tiene que dejar afuera la última.
    let hasta = ahora + Duration::from_secs(60);
    let mut candidatas: Vec<(SystemTime, PathBuf)> = std::fs::read_dir(carpeta)
        .ok()?
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let ruta = e.path();
            let es_png = ruta.extension().and_then(|x| x.to_str()).is_some_and(|x| x.eq_ignore_ascii_case("png"));
            let meta = e.metadata().ok()?;
            if !es_png || !meta.is_file() || meta.len() > TOPE_BYTES as u64 {
                return None;
            }
            let cuando = meta.modified().ok()?;
            (cuando >= desde && cuando <= hasta).then_some((cuando, ruta))
        })
        .collect();
    candidatas.sort_by(|a, b| b.0.cmp(&a.0));
    candidatas
        .into_iter()
        .take(MAX_CANDIDATAS)
        .find(|(_, ruta)| std::fs::read(ruta).is_ok_and(|b| mismos_pixeles(png, &b)))
        .map(|(_, ruta)| ruta)
}

// ── Las copias en `.mycelium/pegados/` ───────────────────────────────────────

/// La carpeta de las copias pegadas de un vault.
pub fn carpeta_pegados(vault: &Path) -> PathBuf {
    CARPETA_PEGADOS.iter().fold(vault.to_path_buf(), |r, p| r.join(p))
}

/// Si `sello` es una fecha y hora como la arma el frontend: `AAAA-MM-DD_HH-MM-SS`.
/// Es el nombre del archivo: solo dígitos y separadores fijos.
pub fn sello_valido(sello: &str) -> bool {
    let b = sello.as_bytes();
    b.len() == 19
        && b.iter().enumerate().all(|(i, c)| match i {
            4 | 7 | 13 | 16 => *c == b'-',
            10 => *c == b'_',
            _ => c.is_ascii_digit(),
        })
}

/// Guarda `bytes` como `<vault>/.mycelium/pegados/<sello>.<ext>` (o `<sello>-2`,
/// `-3`… si ya existe) y devuelve la ruta. Se escribe con `create_new`: nunca
/// pisa nada.
pub fn guardar_pegado(vault: &Path, bytes: &[u8], ext: &str, sello: &str) -> Result<PathBuf, String> {
    if !sello_valido(sello) || !EXTENSIONES.contains(&ext) {
        return Err("Nombre de archivo no válido para la imagen pegada.".into());
    }
    let carpeta = carpeta_pegados(vault);
    std::fs::create_dir_all(&carpeta).map_err(|e| format!("No se pudo crear {}: {e}", carpeta.display()))?;
    for n in 1..1000 {
        let nombre = if n == 1 { format!("{sello}.{ext}") } else { format!("{sello}-{n}.{ext}") };
        let ruta = carpeta.join(nombre);
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&ruta) {
            Ok(mut f) => {
                use std::io::Write;
                if let Err(e) = f.write_all(bytes) {
                    drop(f);
                    let _ = std::fs::remove_file(&ruta);
                    return Err(format!("No se pudo guardar la imagen pegada: {e}"));
                }
                return Ok(ruta);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("No se pudo guardar la imagen pegada: {e}")),
        }
    }
    Err("No se pudo guardar la imagen pegada: demasiadas con la misma hora.".into())
}

/// Borra las copias pegadas con más de [`DIAS_PEGADOS`] días. Solo archivos con
/// una extensión de imagen de [`EXTENSIONES`], directamente en la carpeta: lo
/// demás que alguien haya dejado ahí no se toca. Devuelve cuántos borró.
pub fn limpiar_pegados(vault: &Path, ahora: SystemTime) -> usize {
    let Some(limite) = ahora.checked_sub(Duration::from_secs(DIAS_PEGADOS * 24 * 60 * 60)) else {
        return 0;
    };
    let Ok(entradas) = std::fs::read_dir(carpeta_pegados(vault)) else { return 0 };
    let mut borrados = 0;
    for e in entradas.filter_map(|e| e.ok()) {
        let ruta = e.path();
        let ext_ok = ruta
            .extension()
            .and_then(|x| x.to_str())
            .is_some_and(|x| EXTENSIONES.iter().any(|v| v.eq_ignore_ascii_case(x)));
        let Ok(meta) = e.metadata() else { continue };
        if !ext_ok || !meta.is_file() {
            continue;
        }
        if meta.modified().is_ok_and(|m| m < limite) && std::fs::remove_file(&ruta).is_ok() {
            borrados += 1;
        }
    }
    borrados
}

/// Al abrir un vault: la limpieza de las copias viejas, en otro hilo.
pub fn al_abrir_vault(vault: &str) {
    let vault = PathBuf::from(vault);
    std::thread::spawn(move || {
        limpiar_pegados(&vault, SystemTime::now());
    });
}

// ── La carpeta de capturas y el portapapeles de Windows ──────────────────────

/// La carpeta de capturas de pantalla del usuario (la de Recortes), si existe.
#[cfg(windows)]
pub fn carpeta_capturas() -> Option<PathBuf> {
    ffi::carpeta_capturas().filter(|r| r.is_dir())
}

/// Fuera de Windows no hay una carpeta de capturas que buscar.
#[cfg(not(windows))]
pub fn carpeta_capturas() -> Option<PathBuf> {
    None
}

#[cfg(windows)]
mod ffi {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStringExt;
    use std::path::PathBuf;
    use windows::core::GUID;

    /// `FOLDERID_Screenshots`.
    const FOLDERID_SCREENSHOTS: GUID = GUID::from_u128(0xb7bede81_df94_4682_a7d8_57a52620b86f);
    /// `CF_HDROP`.
    const CF_HDROP: u32 = 15;

    #[link(name = "shell32")]
    extern "system" {
        fn SHGetKnownFolderPath(rfid: *const GUID, flags: u32, token: *mut c_void, ruta: *mut *mut u16) -> i32;
        fn DragQueryFileW(hdrop: *mut c_void, indice: u32, buffer: *mut u16, largo: u32) -> u32;
    }
    #[link(name = "ole32")]
    extern "system" {
        fn CoTaskMemFree(pv: *mut c_void);
    }
    #[link(name = "user32")]
    extern "system" {
        fn OpenClipboard(hwnd: *mut c_void) -> i32;
        fn CloseClipboard() -> i32;
        fn IsClipboardFormatAvailable(formato: u32) -> i32;
        fn GetClipboardData(formato: u32) -> *mut c_void;
    }

    pub fn carpeta_capturas() -> Option<PathBuf> {
        let mut ruta: *mut u16 = std::ptr::null_mut();
        // SAFETY: parámetros válidos; la cadena que devuelve se libera con
        // `CoTaskMemFree` aunque la llamada falle (lo pide la documentación).
        let hr = unsafe { SHGetKnownFolderPath(&FOLDERID_SCREENSHOTS, 0, std::ptr::null_mut(), &mut ruta) };
        let resultado = if hr >= 0 && !ruta.is_null() {
            // SAFETY: `ruta` es una cadena UTF-16 terminada en cero.
            let largo = (0..).take_while(|&i| unsafe { *ruta.add(i) } != 0).count();
            let unidades = unsafe { std::slice::from_raw_parts(ruta, largo) };
            Some(PathBuf::from(std::ffi::OsString::from_wide(unidades)))
        } else {
            None
        };
        if !ruta.is_null() {
            unsafe { CoTaskMemFree(ruta.cast()) };
        }
        resultado
    }

    /// Las rutas de `CF_HDROP` (archivos copiados en el Explorador). El
    /// portapapeles puede estar tomado un instante por otro programa: se
    /// reintenta unas veces.
    pub fn archivos_del_portapapeles() -> Vec<String> {
        let mut abierto = false;
        for _ in 0..10 {
            // SAFETY: sin ventana dueña; se cierra abajo.
            if unsafe { OpenClipboard(std::ptr::null_mut()) } != 0 {
                abierto = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        if !abierto {
            return Vec::new();
        }
        let mut rutas = Vec::new();
        // SAFETY: el portapapeles está abierto; el `HDROP` es suyo y solo se lee.
        unsafe {
            if IsClipboardFormatAvailable(CF_HDROP) != 0 {
                let hdrop = GetClipboardData(CF_HDROP);
                if !hdrop.is_null() {
                    let cantidad = DragQueryFileW(hdrop, u32::MAX, std::ptr::null_mut(), 0);
                    for i in 0..cantidad.min(1000) {
                        let largo = DragQueryFileW(hdrop, i, std::ptr::null_mut(), 0);
                        if largo == 0 {
                            continue;
                        }
                        let mut buf = vec![0u16; largo as usize + 1];
                        let n = DragQueryFileW(hdrop, i, buf.as_mut_ptr(), buf.len() as u32);
                        if n > 0 {
                            rutas.push(String::from_utf16_lossy(&buf[..n as usize]));
                        }
                    }
                }
            }
            CloseClipboard();
        }
        rutas
    }
}

// ── Comandos ─────────────────────────────────────────────────────────────────

/// Las rutas de los archivos copiados en el Explorador (`CF_HDROP`), o una
/// lista vacía si el portapapeles no tiene archivos (o fuera de Windows).
#[tauri::command(async)]
pub fn portapapeles_archivos() -> Vec<String> {
    #[cfg(windows)]
    {
        ffi::archivos_del_portapapeles()
    }
    #[cfg(not(windows))]
    {
        Vec::new()
    }
}

/// La ruta de la imagen pegada: la captura de la carpeta de capturas con los
/// mismos píxeles, si la hay, o una copia nueva en `.mycelium/pegados/`. El
/// cuerpo de la llamada son los bytes de la imagen (IPC binario) y el
/// encabezado `x-sello`, la fecha y hora local con que se nombra la copia
/// (`AAAA-MM-DD_HH-MM-SS`). El vault es el de la ventana: el frontend no elige
/// dónde se escribe.
#[tauri::command(async)]
pub fn pegar_imagen(ventana: tauri::Window, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Se esperaban los bytes de la imagen en el cuerpo de la llamada.".into());
    };
    let sello = request
        .headers()
        .get("x-sello")
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let vault = crate::ventanas::vault_de_ventana(&ventana).ok_or("Esta ventana no tiene ningún vault abierto.")?;
    resolver_imagen(Path::new(&vault), bytes, &sello, carpeta_capturas().as_deref(), SystemTime::now())
        .map(|r| r.to_string_lossy().into_owned())
}

/// Lo de [`pegar_imagen`], sin Tauri, para los tests.
pub fn resolver_imagen(
    vault: &Path,
    bytes: &[u8],
    sello: &str,
    capturas: Option<&Path>,
    ahora: SystemTime,
) -> Result<PathBuf, String> {
    if bytes.is_empty() {
        return Err("El portapapeles no trae una imagen.".into());
    }
    if bytes.len() > TOPE_BYTES {
        return Err(format!("La imagen es demasiado grande para pegarla (más de {} MB).", TOPE_BYTES / (1024 * 1024)));
    }
    let ext = extension_de(bytes).ok_or("El portapapeles trae una imagen en un formato que no se puede pegar.")?;
    if ext == "png" {
        if !png_valido(bytes) {
            return Err("No se pudo leer la imagen del portapapeles.".into());
        }
        if let Some(captura) = capturas.and_then(|c| captura_coincidente(bytes, c, ahora)) {
            limpiar_pegados(vault, ahora);
            return Ok(captura);
        }
    }
    let ruta = guardar_pegado(vault, bytes, ext, sello)?;
    limpiar_pegados(vault, ahora);
    Ok(ruta)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Una carpeta temporal propia de cada test, que se borra al terminar.
    struct Temporal(PathBuf);
    impl Temporal {
        fn nueva(nombre: &str) -> Self {
            let r = std::env::temp_dir().join(format!("mycelium-pegar-{nombre}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&r);
            std::fs::create_dir_all(&r).unwrap();
            Temporal(r)
        }
    }
    impl Drop for Temporal {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Un PNG de `ancho`×`alto` con el color que da `pixel(x, y)`.
    fn png_de(ancho: u32, alto: u32, color: png::ColorType, pixel: impl Fn(u32, u32) -> [u8; 4]) -> Vec<u8> {
        let mut salida = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut salida, ancho, alto);
            enc.set_color(color);
            enc.set_depth(png::BitDepth::Eight);
            let mut w = enc.write_header().unwrap();
            let mut datos = Vec::new();
            for y in 0..alto {
                for x in 0..ancho {
                    let p = pixel(x, y);
                    match color {
                        png::ColorType::Rgba => datos.extend_from_slice(&p),
                        png::ColorType::Rgb => datos.extend_from_slice(&p[..3]),
                        _ => unreachable!(),
                    }
                }
            }
            w.write_image_data(&datos).unwrap();
        }
        salida
    }

    fn degradado(x: u32, y: u32) -> [u8; 4] {
        [(x * 7) as u8, (y * 13) as u8, ((x + y) * 3) as u8, 255]
    }

    fn fijar_fecha(ruta: &Path, cuando: SystemTime) {
        let f = std::fs::OpenOptions::new().write(true).open(ruta).unwrap();
        f.set_modified(cuando).unwrap();
    }

    #[test]
    fn mismos_pixeles_compara_color_y_tamano_sin_mirar_el_alfa() {
        let a = png_de(40, 30, png::ColorType::Rgba, degradado);
        // El mismo contenido guardado como RGB (sin alfa) es la misma imagen.
        let b = png_de(40, 30, png::ColorType::Rgb, degradado);
        // Y con el alfa cambiado también: el portapapeles lo inventa.
        let c = png_de(40, 30, png::ColorType::Rgba, |x, y| {
            let mut p = degradado(x, y);
            p[3] = 0;
            p
        });
        assert!(mismos_pixeles(&a, &a));
        assert!(mismos_pixeles(&a, &b));
        assert!(mismos_pixeles(&a, &c));
        // Un solo píxel distinto ya no.
        let d = png_de(40, 30, png::ColorType::Rgba, |x, y| if (x, y) == (39, 29) { [0, 0, 1, 255] } else { degradado(x, y) });
        assert!(!mismos_pixeles(&a, &d));
        // Otro tamaño tampoco, aunque el comienzo coincida.
        assert!(!mismos_pixeles(&a, &png_de(40, 31, png::ColorType::Rgba, degradado)));
        assert!(!mismos_pixeles(&a, &png_de(41, 30, png::ColorType::Rgba, degradado)));
        // Lo que no es un PNG, nunca.
        assert!(!mismos_pixeles(&a, b"no es un png"));
        assert!(!mismos_pixeles(&a[..a.len() / 2], &a));
    }

    #[test]
    fn png_valido_y_formatos() {
        let a = png_de(4, 4, png::ColorType::Rgba, degradado);
        assert!(png_valido(&a));
        assert!(!png_valido(&a[..a.len() - 20]));
        assert_eq!(extension_de(&a), Some("png"));
        assert_eq!(extension_de(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("jpg"));
        assert_eq!(extension_de(b"GIF89a..."), Some("gif"));
        assert_eq!(extension_de(b"RIFF\0\0\0\0WEBPVP8 "), Some("webp"));
        assert_eq!(extension_de(b"<svg></svg>"), None);
        assert_eq!(extension_de(b""), None);
    }

    #[test]
    fn sello_solo_fecha_y_hora() {
        assert!(sello_valido("2026-11-29_14-03-22"));
        for malo in ["2026-11-29 14-03-22", "2026-11-29_14-03-2", "../../x", "2026-11-29_14-03-22.png", "aaaa-bb-cc_dd-ee-ff", ""] {
            assert!(!sello_valido(malo), "{malo}");
        }
    }

    #[test]
    fn captura_coincidente_toma_la_reciente_con_los_mismos_pixeles() {
        let t = Temporal::nueva("captura");
        let ahora = SystemTime::now();
        let pegada = png_de(30, 20, png::ColorType::Rgba, degradado);
        // Recortes guarda RGB; la del portapapeles llega como RGBA.
        let igual = png_de(30, 20, png::ColorType::Rgb, degradado);
        let otra = png_de(30, 20, png::ColorType::Rgb, |x, y| degradado(y, x));

        // Una distinta, la más nueva: no sirve aunque sea la última.
        std::fs::write(t.0.join("Captura 3.png"), &otra).unwrap();
        fijar_fecha(&t.0.join("Captura 3.png"), ahora - Duration::from_secs(5));
        // La igual, un poco antes: es esta.
        std::fs::write(t.0.join("Captura 2.png"), &igual).unwrap();
        fijar_fecha(&t.0.join("Captura 2.png"), ahora - Duration::from_secs(20));
        assert_eq!(captura_coincidente(&pegada, &t.0, ahora), Some(t.0.join("Captura 2.png")));

        // Si la igual es vieja (fuera de la ventana), no se usa.
        fijar_fecha(&t.0.join("Captura 2.png"), ahora - VENTANA_RECIENTE - Duration::from_secs(1));
        assert_eq!(captura_coincidente(&pegada, &t.0, ahora), None);

        // Otra extensión o una subcarpeta no cuentan.
        std::fs::write(t.0.join("igual.jpg"), &igual).unwrap();
        std::fs::create_dir_all(t.0.join("sub")).unwrap();
        std::fs::write(t.0.join("sub").join("igual.png"), &igual).unwrap();
        assert_eq!(captura_coincidente(&pegada, &t.0, ahora), None);

        // Con dos iguales recientes, la más nueva (la extensión, sin importar mayúsculas).
        std::fs::write(t.0.join("A.PNG"), &igual).unwrap();
        fijar_fecha(&t.0.join("A.PNG"), ahora - Duration::from_secs(30));
        std::fs::write(t.0.join("B.png"), &igual).unwrap();
        fijar_fecha(&t.0.join("B.png"), ahora - Duration::from_secs(10));
        assert_eq!(captura_coincidente(&pegada, &t.0, ahora), Some(t.0.join("B.png")));

        // Una carpeta que no existe: nada.
        assert_eq!(captura_coincidente(&pegada, &t.0.join("no-existe"), ahora), None);
    }

    #[test]
    fn resolver_usa_la_captura_o_guarda_una_copia() {
        let t = Temporal::nueva("resolver");
        let vault = t.0.join("vault");
        let capturas = t.0.join("capturas");
        std::fs::create_dir_all(&vault).unwrap();
        std::fs::create_dir_all(&capturas).unwrap();
        let ahora = SystemTime::now();
        let imagen = png_de(10, 10, png::ColorType::Rgba, degradado);
        std::fs::write(capturas.join("Captura.png"), png_de(10, 10, png::ColorType::Rgb, degradado)).unwrap();

        // Coincide: la captura, y no se guarda nada.
        let r = resolver_imagen(&vault, &imagen, "2026-11-29_14-03-22", Some(&capturas), ahora).unwrap();
        assert_eq!(r, capturas.join("Captura.png"));
        assert!(!carpeta_pegados(&vault).exists());

        // Sin carpeta de capturas (fuera de Windows): la copia, con su sello.
        let r = resolver_imagen(&vault, &imagen, "2026-11-29_14-03-22", None, ahora).unwrap();
        assert_eq!(r, carpeta_pegados(&vault).join("2026-11-29_14-03-22.png"));
        assert_eq!(std::fs::read(&r).unwrap(), imagen);
        // El mismo segundo otra vez: no pisa, numera.
        let r2 = resolver_imagen(&vault, &imagen, "2026-11-29_14-03-22", None, ahora).unwrap();
        assert_eq!(r2, carpeta_pegados(&vault).join("2026-11-29_14-03-22-2.png"));

        // Un JPEG no se compara: se guarda con su extensión.
        let jpg = [0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 3];
        let r = resolver_imagen(&vault, &jpg, "2026-11-29_14-03-23", Some(&capturas), ahora).unwrap();
        assert_eq!(r.extension().unwrap(), "jpg");

        // Lo que no es una imagen, un PNG roto, un sello que escapa o lo vacío: error.
        assert!(resolver_imagen(&vault, b"hola", "2026-11-29_14-03-24", None, ahora).is_err());
        assert!(resolver_imagen(&vault, &imagen[..imagen.len() - 20], "2026-11-29_14-03-24", None, ahora).is_err());
        assert!(resolver_imagen(&vault, &imagen, "../../fuera", None, ahora).is_err());
        assert!(resolver_imagen(&vault, b"", "2026-11-29_14-03-24", None, ahora).is_err());
    }

    #[test]
    fn limpiar_pegados_borra_solo_las_imagenes_de_mas_de_siete_dias() {
        let t = Temporal::nueva("limpiar");
        let carpeta = carpeta_pegados(&t.0);
        std::fs::create_dir_all(&carpeta).unwrap();
        let ahora = SystemTime::now();
        let viejo = ahora - Duration::from_secs(DIAS_PEGADOS * 24 * 60 * 60 + 60);
        let nuevo = ahora - Duration::from_secs(DIAS_PEGADOS * 24 * 60 * 60 - 60);
        for (nombre, cuando) in [("vieja.png", viejo), ("VIEJA2.JPG", viejo), ("nueva.png", nuevo), ("notas.txt", viejo)] {
            std::fs::write(carpeta.join(nombre), b"x").unwrap();
            fijar_fecha(&carpeta.join(nombre), cuando);
        }
        std::fs::create_dir_all(carpeta.join("sub.png")).unwrap();
        assert_eq!(limpiar_pegados(&t.0, ahora), 2);
        assert!(!carpeta.join("vieja.png").exists());
        assert!(!carpeta.join("VIEJA2.JPG").exists());
        assert!(carpeta.join("nueva.png").exists());
        assert!(carpeta.join("notas.txt").exists(), "lo que no es una imagen no se toca");
        assert!(carpeta.join("sub.png").is_dir());
        // Sin carpeta, nada que hacer.
        assert_eq!(limpiar_pegados(&t.0.join("otro"), ahora), 0);
    }

    #[cfg(windows)]
    #[test]
    fn la_carpeta_de_capturas_se_resuelve_sin_fallar() {
        // Puede no existir en la máquina que corre los tests: solo que no falle
        // y que, si la da, sea absoluta.
        if let Some(c) = carpeta_capturas() {
            assert!(c.is_absolute());
        }
        // Y leer el portapapeles tampoco falla, tenga lo que tenga.
        let _ = portapapeles_archivos();
    }
}
