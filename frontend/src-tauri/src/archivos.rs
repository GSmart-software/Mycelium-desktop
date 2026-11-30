//! Acceso nativo al sistema de archivos para recorrer y leer el vault (el
//! indexador, el explorador y el visor de archivos no indexados) y para
//! exportar/importar contra una carpeta real del SO.
//!
//! La E/S se hace aquí (Rust) y NO con `tauri-plugin-fs` desde JS: el scope del
//! plugin fs en Tauri v2 no cubre bien rutas arbitrarias elegidas por el usuario
//! en tiempo de ejecución. Desde Rust el acceso es directo y la superficie queda
//! acotada a los comandos `#[tauri::command]` de este módulo, registrados uno a
//! uno en `lib.rs`. Del lado JS solo se usa el plugin `dialog` para los
//! selectores de carpeta.

use std::path::{Component, Path, PathBuf};

/// Archivo que el frontend quiere escribir dentro de la carpeta destino.
#[derive(serde::Deserialize)]
pub struct ArchivoExport {
    pub ruta_relativa: String,
    pub contenido: String,
}

/// Archivo leído del vault, con su ruta relativa.
///
/// Sin `rename_all`, a diferencia de `ArchivoMeta`: la devuelve `leer_archivos`
/// y el indexador la lee en `snake_case`. Renombrarla obliga a tocar los dos
/// lados. (Hasta `FUN-M-40` también la devolvía el walker de la importación,
/// reemplazado por `copiar_arbol`.)
#[derive(serde::Serialize)]
pub struct ArchivoLeido {
    pub ruta_relativa: String,
    pub contenido: String,
}

/// Archivo del vault con los metadatos que el índice derivado necesita para la
/// validación incremental por `mtime` (fase 2 del "vault en carpeta").
///
/// **Sin `contenido` a propósito** (FUN-M-12): el indexador compara `mtime` y
/// recién entonces pide el texto de lo que cambió, con `leer_archivos`. Antes
/// esta estructura llevaba el contenido de TODOS los archivos y se descartaba
/// casi entero en cada apertura (14 MB por IPC en un vault sobre un repo).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivoMeta {
    pub ruta_relativa: String,
    /// Fecha de modificación en milisegundos epoch (de `metadata().modified()`).
    pub mtime: i64,
    /// `"excalidraw"` para `.excalidraw`, `"base"` para `.base`, `"canvas"` para
    /// `.canvas`, `"drawio"` para `.drawio`, `"markdown"` para el resto.
    pub tipo: String,
    /// Tamaño en bytes (`FUN-L-32`): el peso de cada archivo en el dashboard de
    /// salud. Sale del MISMO `metadata()` que ya se pedía para el `mtime`, así
    /// que no agrega llamadas al disco; solo unos bytes de JSON por archivo.
    pub bytes: u64,
}

/// Tipo de nota según la extensión (espeja `notas.tipo` del índice/esquema).
pub(crate) fn tipo_de(path: &Path) -> String {
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) if ext.eq_ignore_ascii_case("excalidraw") => "excalidraw".to_string(),
        // Bases (`FUN-L-03`) y canvas (`FUN-L-18`): las extensiones son las de
        // Obsidian, para que el vault siga siendo intercambiable.
        Some(ext) if ext.eq_ignore_ascii_case("base") => "base".to_string(),
        Some(ext) if ext.eq_ignore_ascii_case("canvas") => "canvas".to_string(),
        // Diagramas de draw.io (`FUN-L-20`): XML de mxGraph. La extensión es la
        // nativa de la herramienta, para que el archivo se abra en cualquier
        // draw.io de afuera.
        Some(ext) if ext.eq_ignore_ascii_case("drawio") => "drawio".to_string(),
        _ => "markdown".to_string(),
    }
}

/// `mtime` en milisegundos epoch (0 si el SO no lo expone). `pub(crate)` porque
/// `vault_fs::escribir_nota` devuelve el del archivo recién escrito, y tiene que
/// ser el MISMO cálculo que hace el recorrido del índice para que coincidan.
pub(crate) fn mtime_ms(metadata: &std::fs::Metadata) -> i64 {
    metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Extensiones que se importan como notas del vault.
pub(crate) fn es_importable(path: &Path) -> bool {
    match path.extension().and_then(|e| e.to_str()) {
        Some(ext) => {
            let ext = ext.to_ascii_lowercase();
            ext == "md"
                || ext == "excalidraw"
                || ext == "base"
                || ext == "canvas"
                || ext == "drawio"
        }
        None => false,
    }
}

/// ¿El nombre de archivo es un temporal conocido que nadie quiere ver en el
/// explorador (`DEF-127`)? Bloqueos de Office (`~$informe.docx`) y de
/// LibreOffice (`.~lock.planilla.ods#`), `*.tmp`, y las descargas a medias de
/// los navegadores y clientes de sincronización (`*.crdownload`, `*.part`).
///
/// Lo usan el watcher —para que su ida y vuelta no dispare reindexados— y el
/// recorrido del vault, para no listarlos: si el recorrido los mostrara y el
/// watcher no avisara al borrarse, quedarían en el explorador hasta el
/// siguiente reindexado.
///
/// También el temporal de la escritura atómica de la PROPIA app
/// (`vault_fs::escribir_atomico`: `nota.md.tmp-<pid>-<n>`, `FUN-M-42`). No termina
/// en `.tmp`, así que pasaba el filtro: cada guardado traía en su ráfaga una
/// ruta ajena —el temporal, ya renombrado, con `mtime` 0— y el frontend no
/// podía descartarla como escritura propia (`FUN-M-38`). Y con el debounce
/// corto del árbol en vivo, el temporal llegaba a asomar en el explorador.
pub(crate) fn es_temporal(nombre: &str) -> bool {
    let minus = nombre.to_ascii_lowercase();
    nombre.starts_with("~$")
        || (nombre.starts_with(".~lock.") && nombre.ends_with('#'))
        || minus.ends_with(".tmp")
        || minus.ends_with(".crdownload")
        || minus.ends_with(".part")
        || es_temporal_propio(&minus)
}

/// `*.tmp-<pid>-<n>`: el temporal de `vault_fs::escribir_atomico`. También
/// `*.tmp-<pid>`, el formato de antes de `FUN-M-58`, por si quedó alguno de una
/// versión anterior (un corte en el instante justo).
fn es_temporal_propio(minus: &str) -> bool {
    let digitos = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    match minus.rfind(".tmp-") {
        Some(i) => {
            let resto = &minus[i + 5..];
            match resto.split_once('-') {
                Some((pid, n)) => digitos(pid) && digitos(n),
                None => digitos(resto),
            }
        }
        None => false,
    }
}

/// Resuelve `relativa` dentro de `base` rechazando cualquier intento de salirse
/// (`..`, rutas absolutas, prefijos de unidad en Windows). Es la defensa contra
/// path traversal: el frontend arma las rutas a partir de títulos del usuario.
/// `pub(crate)` para reutilizarla desde `vault_fs` (mutaciones a disco, fase 4).
///
/// En Windows rechaza además los segmentos que el sistema no nombra tal como
/// están escritos (ver `segmento_ambiguo`).
pub(crate) fn ruta_segura(base: &Path, relativa: &str) -> Result<PathBuf, String> {
    let rel = Path::new(relativa);
    let mut destino = base.to_path_buf();

    for comp in rel.components() {
        match comp {
            Component::Normal(seg) if segmento_ambiguo(seg) => {
                return Err(format!("Nombre de archivo no permitido: {relativa}"));
            }
            Component::Normal(seg) => destino.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("Ruta no permitida: {relativa}"));
            }
        }
    }

    if !destino.starts_with(base) {
        return Err(format!("Ruta fuera de la carpeta destino: {relativa}"));
    }
    Ok(destino)
}

/// En Windows, un segmento que el sistema no nombra tal cual está escrito: con
/// `:` nombra un **flujo alternativo** de NTFS (`nota.md:oculto`, `x.bat::$DATA`)
/// o una unidad, y uno que termina en punto o espacio lo recorta Win32
/// (`x.bat.` es `x.bat`). Ninguno puede ser el nombre de un archivo creado
/// desde el explorador ni desde Mycelium (que no deja poner `:` en un título),
/// así que rechazarlos no deja fuera nada legítimo, y evita que la extensión
/// que se lee del texto no sea la del archivo que se termina tocando. En macOS
/// y Linux esos nombres son archivos comunes y pasan.
pub(crate) fn segmento_ambiguo(seg: &std::ffi::OsStr) -> bool {
    if !cfg!(windows) {
        return false;
    }
    let s = seg.to_string_lossy();
    s.contains(':') || s.ends_with('.') || s.ends_with(' ')
}

/// Escribe los archivos del vault dentro de `destino`, creando los subdirectorios
/// necesarios. Devuelve cuántos archivos se escribieron. Los archivos existentes
/// con el mismo nombre se sobrescriben (la confirmación la pide la UI).
pub(crate) fn exportar_a_carpeta_en(destino: String, archivos: Vec<ArchivoExport>) -> Result<usize, String> {
    let base = PathBuf::from(&destino);
    if !base.is_dir() {
        return Err(format!("La carpeta destino no existe: {destino}"));
    }

    let mut escritos = 0usize;
    for archivo in &archivos {
        let ruta = ruta_segura(&base, &archivo.ruta_relativa)?;
        if let Some(padre) = ruta.parent() {
            std::fs::create_dir_all(padre)
                .map_err(|e| format!("No se pudo crear {}: {e}", padre.display()))?;
        }
        std::fs::write(&ruta, archivo.contenido.as_bytes())
            .map_err(|e| format!("No se pudo escribir {}: {e}", ruta.display()))?;
        escritos += 1;
    }
    Ok(escritos)
}

/// Ruta relativa POSIX de `ruta` respecto de `base`.
fn rel_posix(base: &Path, ruta: &Path) -> Result<String, String> {
    Ok(ruta
        .strip_prefix(base)
        .map_err(|_| format!("Ruta inesperada: {}", ruta.display()))?
        .components()
        .map(|c| c.as_os_str().to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join("/"))
}

/// Todo lo que un recorrido del vault devuelve **de una sola pasada**
/// (`FUN-M-13` ampliado por `FUN-M-38`): las notas para el índice, los demás
/// archivos para el explorador y los directorios (incluidos los vacíos) para
/// que una carpeta sin notas sobreviva al reindexado.
///
/// Antes eran tres comandos con tres walkers gemelos —`listar_archivos_meta`,
/// `listar_otros_archivos`, `listar_directorios`— que recorrían el mismo árbol
/// por separado: dos veces en cada apertura y una más por cada recarga del
/// explorador (medido: 69 + 51 + 100 ms en un vault de 1.300 notas; 6.199
/// «otros» en uno que indexaba `.git/`). Los tres comandos siguen existiendo
/// como envoltorios de este, para quien necesite una sola lista.
#[derive(serde::Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RecorridoVault {
    /// Notas del vault (importables), con `mtime` y su `tipo` de nota.
    pub archivos_meta: Vec<ArchivoMeta>,
    /// Los archivos que Mycelium no indexa (`FUN-S-03`): `tipo` es su extensión.
    pub otros: Vec<ArchivoMeta>,
    /// Rutas relativas POSIX de TODOS los subdirectorios no ignorados.
    pub directorios: Vec<String>,
}

/// Recorre `dir` recursivamente acumulando notas, otros archivos y directorios.
/// El filtrado lo deciden los patrones del `.mycignore` del vault (FUN-M-11);
/// `.mycelium` queda excluido siempre.
///
/// **No lee el contenido** (FUN-M-12): eso lo hace `leer_archivos`, y solo para
/// las rutas que el indexador decidió reindexar comparando `mtime`.
///
/// Micro-optimizaciones del walker (FUN-M-12): se usa `entrada.file_type()` en
/// vez de `ruta.is_dir()` —el tipo ya viene en la entrada del directorio, así que
/// se ahorra un `stat` por archivo, notorio en Windows— y `rel_posix` se calcula
/// UNA vez por entrada. Contrapartida asumida: `file_type()` no sigue enlaces
/// simbólicos, así que un symlink a una carpeta no se recorre. Es lo deseable:
/// evita ciclos y duplicados en el índice.
pub(crate) fn recorrer_todo(
    dir: &Path,
    base: &Path,
    patrones: &[crate::mycignore::Patron],
    out: &mut RecorridoVault,
) -> Result<(), String> {
    let entradas =
        std::fs::read_dir(dir).map_err(|e| format!("No se pudo leer {}: {e}", dir.display()))?;

    for entrada in entradas {
        let entrada = entrada.map_err(|e| format!("No se pudo leer {}: {e}", dir.display()))?;
        let ruta = entrada.path();
        let es_dir = entrada.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let relativa = rel_posix(base, &ruta)?;
        if crate::mycignore::ignorada(&relativa, es_dir, patrones) {
            continue;
        }
        if es_dir {
            out.directorios.push(relativa);
            recorrer_todo(&ruta, base, patrones, out)?;
            continue;
        }
        // Los temporales conocidos no se listan (`DEF-127`, ver `es_temporal`).
        if es_temporal(&entrada.file_name().to_string_lossy()) {
            continue;
        }
        let (mtime, bytes) = entrada.metadata().map(|m| (mtime_ms(&m), m.len())).unwrap_or((0, 0));
        if es_importable(&ruta) {
            out.archivos_meta.push(ArchivoMeta { ruta_relativa: relativa, mtime, tipo: tipo_de(&ruta), bytes });
        } else {
            out.otros.push(ArchivoMeta { ruta_relativa: relativa, mtime, tipo: extension_de(&ruta), bytes });
        }
    }
    Ok(())
}

/// Recorre el vault en `base` de una pasada (ver `RecorridoVault`).
fn recorrer_vault_en(origen: &str) -> Result<RecorridoVault, String> {
    let base = PathBuf::from(origen);
    if !base.is_dir() {
        return Err(format!("La carpeta de origen no existe: {origen}"));
    }
    let patrones = crate::mycignore::cargar(&base);
    let mut out = RecorridoVault::default();
    recorrer_todo(&base, &base, &patrones, &mut out)?;
    Ok(out)
}

/// Rutas ABSOLUTAS que el vault mira de verdad: las carpetas no ignoradas y los
/// archivos importables que hay dentro.
///
/// Existe para el watcher (`DEF-052`): su caché de ids de archivo se poblaba
/// recorriendo el árbol ENTERO —`node_modules/`, `target/`, `.git/`— porque el
/// recorrido del crate no conoce el `.mycignore`. Lo que el vault ignora no debe
/// costar nada en ningún sitio, así que el poblado usa este listado.
///
/// Best-effort a propósito: un directorio ilegible se salta en vez de abortar. El
/// watcher es best-effort y quedarse sin caché de ids solo degrada el seguimiento
/// de renombrados, mientras que fallar impediría abrir el vault.
pub(crate) fn rutas_observables(base: &Path) -> Vec<PathBuf> {
    let patrones = crate::mycignore::cargar(base);
    let mut out = Vec::new();
    recorrer_observables(base, base, &patrones, &mut out);
    out
}

fn recorrer_observables(
    dir: &Path,
    base: &Path,
    patrones: &[crate::mycignore::Patron],
    out: &mut Vec<PathBuf>,
) {
    let Ok(entradas) = std::fs::read_dir(dir) else {
        return;
    };
    for entrada in entradas.flatten() {
        let ruta = entrada.path();
        let es_dir = entrada.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let Ok(relativa) = rel_posix(base, &ruta) else {
            continue;
        };
        if crate::mycignore::ignorada(&relativa, es_dir, patrones) {
            continue;
        }
        if es_dir {
            out.push(ruta.clone());
            recorrer_observables(&ruta, base, patrones, out);
        } else if es_importable(&ruta) {
            out.push(ruta);
        }
    }
}

/// Extensión en minúsculas, sin el punto. Cadena vacía si no tiene.
pub(crate) fn extension_de(path: &Path) -> String {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default()
}

/// Los archivos del vault que Mycelium **no** indexa: un PDF, una imagen, un
/// `.txt`, código.
///
/// Hasta ahora no existían para la app —no se indexaban y tampoco se listaban—,
/// así que en el explorador el vault se veía más vacío de lo que está
/// (`FUN-S-03`). Esto los hace **visibles**; abrirlos es otra cosa (`FUN-L-11`).
///
/// Comparte el recorrido con `listar_archivos_meta` a propósito: con dos
/// walkers, el `.mycignore` y las carpetas ocultas se aplicarían distinto en
/// cada uno en cuanto alguien tocara solo uno. El `tipo` de cada entrada es su
/// extensión, que es justo lo que el explorador necesita mostrar. Envoltorio de
/// `recorrer_vault`; el explorador toma esta lista del indexador (`FUN-M-38`).
pub(crate) fn listar_otros_archivos_en(origen: String) -> Result<Vec<ArchivoMeta>, String> {
    Ok(recorrer_vault_en(&origen)?.otros)
}

/// Devuelve el contenido UTF-8 de las `rutas` (relativas POSIX) pedidas dentro
/// de `origen`. Complemento de `listar_archivos_meta` (FUN-M-12): el indexador
/// pide SOLO lo que va a reescribir, en tandas, en vez de recibir el vault
/// entero por IPC en cada apertura.
///
/// Cada ruta se resuelve con `ruta_segura` (defensa contra path traversal: el
/// frontend arma las rutas a partir del listado, pero el comando es invocable
/// desde el webview). Lo que no exista, no se pueda leer o no sea UTF-8 se
/// **omite en silencio**: el resultado puede traer menos entradas que `rutas`
/// —p. ej. si el archivo se borró entre las dos fases— y el llamador debe
/// tolerarlo.
pub(crate) fn leer_archivos_en(origen: String, rutas: Vec<String>) -> Result<Vec<ArchivoLeido>, String> {
    let base = PathBuf::from(&origen);
    if !base.is_dir() {
        return Err(format!("La carpeta de origen no existe: {origen}"));
    }
    let mut out = Vec::with_capacity(rutas.len());
    for relativa in rutas {
        let ruta = ruta_segura(&base, &relativa)?;
        let Ok(contenido) = std::fs::read_to_string(&ruta) else {
            continue; // borrado entre fases, binario o no UTF-8: best-effort
        };
        out.push(ArchivoLeido { ruta_relativa: relativa, contenido });
    }
    Ok(out)
}

/// Lo que el visor de solo lectura (`FUN-L-11`) necesita saber de un archivo de
/// texto: su contenido —o el principio, si es enorme—, cuánto ocupa de verdad y
/// si se pudo decodificar.
///
/// Los tres campos existen porque el visor tiene que **decir** lo que pasa. Sin
/// `binario` volcaría caracteres de reemplazo, que es peor que no abrirlo; sin
/// `truncado`/`bytes` mostraría un fragmento haciéndolo pasar por el archivo
/// entero.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivoVisor {
    /// Texto decodificado. Vacío si `binario`.
    pub contenido: String,
    /// Tamaño real del archivo en disco, en bytes.
    pub bytes: u64,
    /// `true` si `contenido` es solo el principio del archivo.
    pub truncado: bool,
    /// `true` si no es texto UTF-8 (binario, o texto en otra codificación).
    pub binario: bool,
    /// `mtime` al leerlo, en ms epoch (0 si el SO no lo expone).
    ///
    /// Es la foto contra la que se compara al guardar (`FUN-M-26`): estos
    /// archivos no se vigilan ni se respaldan, así que la única defensa contra
    /// pisar lo que otro programa escribió mientras tanto es haber anotado
    /// cómo estaban al abrirlos.
    pub mtime: i64,
}

/// Tope absoluto de lo que este comando llega a leer, pida lo que pida el
/// frontend. El corte por tamaño es la razón de ser del comando: un log de
/// 500 MB no se pinta, y sin tope la lectura sola ya reventaría la memoria.
const TOPE_VISOR: u64 = 8 * 1024 * 1024;

/// Lee un archivo del vault **para mostrarlo**, no para indexarlo (`FUN-L-11`).
///
/// No se reutiliza `leer_archivos` aunque también lea texto por ruta relativa:
/// aquel omite **en silencio** lo que no es UTF-8 —lo correcto para el
/// indexador, que solo quiere lo que sí puede indexar— y no tiene noción de
/// tamaño. El visor necesita justo lo contrario: distinguir «no existe» de «no
/// es texto» de «es demasiado grande», porque cada caso se le cuenta al usuario
/// de una forma distinta.
///
/// `max_bytes` se recorta a `TOPE_VISOR`. Si el archivo lo supera, se devuelve
/// el principio con `truncado = true`, cortado en el último salto de línea para
/// no dejar media línea a la vista.
pub(crate) fn leer_archivo_visor_en(
    origen: String,
    ruta: String,
    max_bytes: u64,
) -> Result<ArchivoVisor, String> {
    use std::io::Read;

    let base = PathBuf::from(&origen);
    if !base.is_dir() {
        return Err(format!("La carpeta de origen no existe: {origen}"));
    }
    let destino = ruta_segura(&base, &ruta)?;
    let meta = std::fs::metadata(&destino)
        .map_err(|e| format!("No se pudo leer {ruta}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("No es un archivo: {ruta}"));
    }

    let bytes = meta.len();
    let tope = max_bytes.clamp(1, TOPE_VISOR);
    let truncado = bytes > tope;

    let archivo = std::fs::File::open(&destino)
        .map_err(|e| format!("No se pudo abrir {ruta}: {e}"))?;
    let mut buf = Vec::new();
    archivo
        .take(tope)
        .read_to_end(&mut buf)
        .map_err(|e| format!("No se pudo leer {ruta}: {e}"))?;

    let mtime = mtime_ms(&meta);
    let ilegible = |bytes: u64, truncado: bool| ArchivoVisor {
        contenido: String::new(),
        bytes,
        truncado,
        binario: true,
        mtime,
    };

    // Un byte NUL es la señal más fiable de binario y la más barata: ningún
    // texto UTF-8 válido lo lleva, y se detecta antes de intentar decodificar.
    if buf.contains(&0) {
        return Ok(ilegible(bytes, truncado));
    }

    let texto = match std::str::from_utf8(&buf) {
        Ok(s) => s.to_string(),
        // Cortar por tamaño puede partir un carácter multibyte al final: eso no
        // es "no es UTF-8", es el borde del fragmento. `error_len() == None`
        // señala exactamente ese caso (secuencia incompleta, no inválida).
        Err(e) if truncado && e.error_len().is_none() => {
            String::from_utf8_lossy(&buf[..e.valid_up_to()]).into_owned()
        }
        Err(_) => return Ok(ilegible(bytes, truncado)),
    };

    // BOM: invisible para el usuario pero un carácter real en la primera línea.
    let texto = texto.strip_prefix('\u{feff}').map(str::to_string).unwrap_or(texto);

    // Cortar en el último salto de línea del fragmento, para no mostrar media
    // línea como si el archivo terminara ahí.
    let contenido = match texto.rfind('\n') {
        Some(i) if truncado => texto[..=i].to_string(),
        _ => texto,
    };

    Ok(ArchivoVisor { contenido, bytes, truncado, binario: false, mtime })
}

/// Resultado de guardar desde el visor. No es un `bool` disfrazado: el caso
/// interesante —el archivo cambió desde fuera— **no es un error**, es una
/// decisión que tiene que tomar el usuario, así que viaja como dato y no como
/// `Err` (un `Err` obligaría al frontend a distinguir conflictos leyendo el
/// texto del mensaje).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EscrituraVisor {
    /// `false` si NO se escribió nada porque el archivo cambió desde fuera.
    pub guardado: bool,
    /// `mtime` del archivo en disco al terminar: el nuevo si se guardó, el que
    /// tiene ahora si hubo conflicto (para poder reintentar contra él).
    pub mtime: i64,
}

/// Guarda un archivo de texto editado en el visor (`FUN-M-26`).
///
/// Tres cosas que este comando **no** hace, y son deliberadas:
///
/// - **No crea archivos.** Si `ruta` no existe, falla. El visor solo edita lo
///   que abrió; crear notas es de `escribir_nota`.
/// - **No pisa un archivo que cambió desde fuera.** Estos archivos no se
///   indexan, no se vigilan y no van a la papelera: si otro programa los tocó
///   mientras estaban abiertos, sobrescribirlos borraría ese trabajo sin vuelta
///   atrás. Con `mtime_esperado` se compara contra la foto que tomó
///   `leer_archivo_visor`; si no coincide se devuelve `guardado: false` y decide
///   el usuario. Con `None` se fuerza (es lo que manda el frontend cuando el
///   usuario ya eligió sobrescribir).
/// - **No escribe en el sitio.** Va por `vault_fs::escribir_atomico`: temporal y
///   `rename`, para que un corte no deje el archivo a medias.
///
/// Un `mtime` de 0 significa "el SO no lo expone": ahí no hay nada que comparar
/// y se guarda igual, porque negarse dejaría el archivo inguardable para siempre.
pub(crate) fn escribir_archivo_visor_en(
    origen: String,
    ruta: String,
    contenido: String,
    mtime_esperado: Option<i64>,
) -> Result<EscrituraVisor, String> {
    let base = PathBuf::from(&origen);
    if !base.is_dir() {
        return Err(format!("La carpeta de origen no existe: {origen}"));
    }
    let destino = ruta_segura(&base, &ruta)?;
    let meta = std::fs::metadata(&destino)
        .map_err(|e| format!("No se pudo leer {ruta}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("No es un archivo: {ruta}"));
    }

    let actual = mtime_ms(&meta);
    if let Some(esperado) = mtime_esperado {
        if esperado != 0 && actual != 0 && actual != esperado {
            return Ok(EscrituraVisor { guardado: false, mtime: actual });
        }
    }

    crate::vault_fs::escribir_atomico(&destino, &contenido)?;

    let mtime = std::fs::metadata(&destino).map(|m| mtime_ms(&m)).unwrap_or(0);
    Ok(EscrituraVisor { guardado: true, mtime })
}

/// `true` si la carpeta tiene al menos una entrada. La UI lo usa para pedir
/// confirmación antes de exportar sobre una carpeta con contenido.
pub(crate) fn carpeta_no_vacia_en(ruta: String) -> Result<bool, String> {
    let base = PathBuf::from(&ruta);
    if !base.is_dir() {
        return Err(format!("La carpeta no existe: {ruta}"));
    }
    let mut entradas =
        std::fs::read_dir(&base).map_err(|e| format!("No se pudo leer {ruta}: {e}"))?;
    Ok(entradas.next().is_some())
}

// ── Importar una carpeta al vault (`FUN-M-40`, D9) ────────────────────────────
//
// Importar era la tubería de la web: leer TODO el contenido de la carpeta por
// IPC (con un cuarto walker que no aplicaba `.mycignore`), envolver
// cada archivo en un `File` y crearlo nota por nota con `POST` + `PUT`. Solo
// entraban las notas —«adjunto no soportado» para imágenes y PDF, aunque el
// vault ya los muestra y los abre— y «reemplazar» creaba un duplicado. Un vault
// **es** una carpeta: importar es copiar un árbol y reindexar.

/// Qué hacer con un archivo del origen cuyo destino ya existe. Las tres
/// opciones del diálogo de conflicto de la importación.
#[derive(serde::Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum DecisionConflicto {
    /// Pisar el que estaba.
    Reemplazar,
    /// Conservar los dos: el importado entra con sufijo (`nota 1.md`).
    Renombrar,
    /// No importar este archivo.
    Cancelar,
}

/// Lo que devuelve `copiar_arbol`.
#[derive(serde::Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ResultadoCopia {
    /// Rutas relativas AL VAULT de lo que quedó copiado (con el nombre final).
    pub copiados: Vec<String>,
    /// Lo que no se copió, con el motivo (`ruta: motivo`), en ruta del origen.
    pub omitidos: Vec<String>,
    /// Lo que la regla fija de la importación dejó fuera (`DEF-165`, ver
    /// `excluida_al_importar`), en ruta del origen: las carpetas con `/` al
    /// final y sin su contenido (`.git/`, no cada objeto de adentro).
    pub excluidos: Vec<String>,
    /// De lo copiado, lo que conviene revisar: instrucciones para agentes de IA
    /// (`CLAUDE.md`, `AGENTS.md`…), en ruta del vault. Se copian —son notas—,
    /// pero un agente que abra el vault las obedece (ver `es_instruccion_ia`).
    pub revisar: Vec<String>,
}

/// Regla fija de la importación (`DEF-165`): **nada oculto entra** —archivo o
/// carpeta cuyo nombre empiece con `.`, en cualquier nivel: `.claude/`, `.git/`,
/// `.mcp.json`, `.vscode/`, `.obsidian/`, `.mycignore`, `.mycelium/`…— ni las
/// carpetas de dependencias y build del default del `.mycignore`
/// (`node_modules/`, `target/`, `dist/`, `out/`, en cualquier nivel).
///
/// > [!warning] El `.mycignore` del origen NO se honra
/// > Hasta `DEF-165` decidía él: un zip con un `.mycignore` vacío o con
/// > `!.claude/` metía en el vault `.claude/settings.json` (hooks que Claude Code
/// > ejecuta), `.git/` (con `core.fsmonitor`, que git ejecuta) y `.mcp.json`
/// > (servidores MCP que el agente lanza). Y aun con el default entraban
/// > `.mcp.json` y cualquier archivo oculto suelto, porque `.*/` solo excluye
/// > directorios. Después el `.mycignore` del vault los escondía del explorador:
/// > el usuario no los veía, y las herramientas sí.
fn excluida_al_importar(relativa: &str, es_dir: bool, patrones: &[crate::mycignore::Patron]) -> bool {
    let nombre = relativa.rsplit('/').next().unwrap_or(relativa);
    nombre.starts_with('.') || crate::mycignore::ignorada(relativa, es_dir, patrones)
}

/// `true` si `nombre` es un archivo de instrucciones para agentes de IA:
/// `CLAUDE.md`, `AGENTS.md`, `GEMINI.md` y sus variantes (`CLAUDE.local.md`,
/// `CLAUDE (mycelium-ia v1.7.0).md`, `AGENTS.override.md`), sin importar
/// mayúsculas. `CLAUDETTE.md` no: después del prefijo tiene que venir un
/// separador.
fn es_instruccion_ia(nombre: &str) -> bool {
    let n = nombre.to_lowercase();
    if !n.ends_with(".md") {
        return false;
    }
    ["claude", "agents", "gemini"].iter().any(|prefijo| {
        n.strip_prefix(prefijo)
            .and_then(|resto| resto.chars().next())
            .is_some_and(|c| matches!(c, '.' | ' ' | '-' | '_' | '('))
    })
}

/// Lo que se copia de un árbol de origen: archivos (no directorios) en rutas
/// relativas POSIX, los directorios —también los vacíos— que hay que crear y lo
/// que la regla fija dejó fuera.
struct ArbolACopiar {
    archivos: Vec<String>,
    dirs: Vec<String>,
    excluidos: Vec<String>,
}

/// Recorre el árbol `origen` aplicando la regla fija de la importación
/// (`excluida_al_importar`). Lo excluido se anota una sola vez: una carpeta
/// excluida no se recorre. Los enlaces simbólicos no se siguen (igual que el
/// recorrido del vault).
fn arbol_a_copiar(origen: &Path) -> Result<ArbolACopiar, String> {
    fn recorrer(
        dir: &Path,
        base: &Path,
        patrones: &[crate::mycignore::Patron],
        out: &mut ArbolACopiar,
    ) -> Result<(), String> {
        let entradas = std::fs::read_dir(dir)
            .map_err(|e| format!("No se pudo leer {}: {e}", dir.display()))?;
        for entrada in entradas {
            let entrada =
                entrada.map_err(|e| format!("No se pudo leer {}: {e}", dir.display()))?;
            let Ok(tipo) = entrada.file_type() else { continue };
            if !tipo.is_dir() && !tipo.is_file() {
                continue;
            }
            let ruta = entrada.path();
            let relativa = rel_posix(base, &ruta)?;
            if excluida_al_importar(&relativa, tipo.is_dir(), patrones) {
                out.excluidos
                    .push(if tipo.is_dir() { format!("{relativa}/") } else { relativa });
                continue;
            }
            if tipo.is_dir() {
                out.dirs.push(relativa);
                recorrer(&ruta, base, patrones, out)?;
            } else {
                out.archivos.push(relativa);
            }
        }
        Ok(())
    }

    // Solo el default: el `.mycignore` que traiga el origen no se lee.
    let patrones = crate::mycignore::patrones_default();
    let mut out = ArbolACopiar { archivos: Vec::new(), dirs: Vec::new(), excluidos: Vec::new() };
    recorrer(origen, origen, &patrones, &mut out)?;
    out.archivos.sort();
    out.dirs.sort();
    out.excluidos.sort();
    Ok(out)
}

/// Valida origen y destino de una copia: el vault existe, el origen es una
/// carpeta, `destino_rel` no se sale del vault (`ruta_segura`: nada de `..` ni
/// rutas absolutas) y el origen no contiene al destino —copiar una carpeta
/// dentro de sí misma—.
fn preparar_copia(
    vault_ruta: &str,
    origen: &str,
    destino_rel: &str,
) -> Result<(PathBuf, PathBuf), String> {
    let vault = PathBuf::from(vault_ruta);
    if !vault.is_dir() {
        return Err(format!("La carpeta del vault no existe: {vault_ruta}"));
    }
    let origen_dir = PathBuf::from(origen);
    if !origen_dir.is_dir() {
        return Err(format!("La carpeta de origen no existe: {origen}"));
    }
    let destino = ruta_segura(&vault, destino_rel)?;
    if let (Ok(o), Ok(v)) = (origen_dir.canonicalize(), vault.canonicalize()) {
        // El destino todavía puede no existir: se compara con el vault y la
        // ruta relativa, ya validada, por encima.
        let d = v.join(destino.strip_prefix(&vault).unwrap_or(Path::new("")));
        if d.starts_with(&o) {
            return Err("No se puede importar una carpeta dentro de sí misma.".into());
        }
    }
    Ok((origen_dir, destino))
}

/// Qué archivos del origen chocarían con algo que ya está en el vault: su ruta
/// relativa **al origen**. Es la primera mitad de la importación —la UI pregunta
/// qué hacer con cada uno— y comparte el recorrido con `copiar_arbol` para que
/// las dos vean exactamente los mismos archivos.
pub(crate) fn conflictos_de_copia_en(
    vault_ruta: String,
    origen: String,
    destino_rel: String,
) -> Result<Vec<String>, String> {
    let (origen_dir, destino) = preparar_copia(&vault_ruta, &origen, &destino_rel)?;
    Ok(arbol_a_copiar(&origen_dir)?
        .archivos
        .into_iter()
        .filter(|r| destino.join(r).exists())
        .collect())
}

/// Nombre libre para «conservar los dos»: `nota 1.md`, `nota 2.md`… en la misma
/// carpeta (el sufijo de `desambiguar` en `lib/db/nombres.ts`).
fn nombre_libre(ruta: &Path) -> PathBuf {
    let padre = ruta.parent().unwrap_or(Path::new(""));
    let stem = ruta.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = ruta
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let mut n = 1;
    loop {
        let candidata = padre.join(format!("{stem} {n}{ext}"));
        if !candidata.exists() {
            return candidata;
        }
        n += 1;
    }
}

/// Copia el árbol `origen` —todo: notas, imágenes, PDF, lo que haya— dentro de
/// `destino_rel` del vault, salvo lo oculto y las carpetas de dependencias
/// (`excluida_al_importar`, `DEF-165`). Devuelve qué quedó copiado, qué se
/// omitió, qué dejó fuera la regla fija y qué conviene revisar; el indexado lo
/// hace después el frontend (`indexarVault`), una sola vez.
///
/// Un archivo cuyo destino ya existe sigue `decisiones` (clave = su ruta
/// relativa al origen, la que devolvió `conflictos_de_copia`); si no tiene
/// decisión —apareció entre las dos llamadas— se conservan los dos. **Reemplazar
/// reemplaza**: el archivo que estaba se pisa, no se duplica. Un error en un
/// archivo no aborta la copia: queda en `omitidos` y se sigue.
///
/// `async` (fuera del hilo principal) desde `FUN-S-26`: soltar un archivo de
/// cientos de MB lo copia acá, y en el hilo principal congelaba la ventana.
pub(crate) fn copiar_arbol_en(
    vault_ruta: String,
    origen: String,
    destino_rel: String,
    decisiones: std::collections::HashMap<String, DecisionConflicto>,
) -> Result<ResultadoCopia, String> {
    let (origen_dir, destino) = preparar_copia(&vault_ruta, &origen, &destino_rel)?;
    let ArbolACopiar { archivos, dirs, excluidos } = arbol_a_copiar(&origen_dir)?;
    let vault = PathBuf::from(&vault_ruta);
    let mut out = ResultadoCopia { excluidos, ..Default::default() };

    std::fs::create_dir_all(&destino)
        .map_err(|e| format!("No se pudo crear {}: {e}", destino.display()))?;
    for d in &dirs {
        if let Err(e) = std::fs::create_dir_all(destino.join(d)) {
            out.omitidos.push(format!("{d}/: no se pudo crear la carpeta ({e})"));
        }
    }

    for relativa in archivos {
        let mut objetivo = destino.join(&relativa);
        if objetivo.exists() {
            match decisiones.get(&relativa).copied().unwrap_or(DecisionConflicto::Renombrar) {
                DecisionConflicto::Cancelar => {
                    out.omitidos.push(format!("{relativa}: ya existía"));
                    continue;
                }
                DecisionConflicto::Reemplazar if objetivo.is_dir() => {
                    out.omitidos.push(format!("{relativa}: hay una carpeta con ese nombre"));
                    continue;
                }
                DecisionConflicto::Reemplazar => {}
                DecisionConflicto::Renombrar => objetivo = nombre_libre(&objetivo),
            }
        }
        // `fs::copy` es `CopyFileExW` en Windows: copia también los flujos
        // alternativos, así que la marca de la web (`:Zone.Identifier`) llega al
        // vault con el archivo (test `copiar_arbol_conserva_la_marca_de_la_web`).
        match std::fs::copy(origen_dir.join(&relativa), &objetivo) {
            Ok(_) => {
                let en_vault = rel_posix(&vault, &objetivo)?;
                let nombre = objetivo.file_name().map(|n| n.to_string_lossy()).unwrap_or_default();
                if es_instruccion_ia(&nombre) {
                    out.revisar.push(en_vault.clone());
                }
                out.copiados.push(en_vault);
            }
            Err(e) => out.omitidos.push(format!("{relativa}: {e}")),
        }
    }
    Ok(out)
}

/// ── Carpeta temporal de la importación ────────────────────────────────────────
//
// Lo que no llega como carpeta —un `.zip`, archivos soltados o elegidos con el
// selector— se baja primero a una carpeta temporal y sigue el MISMO camino que
// una carpeta: `conflictos_de_copia` + `copiar_arbol`. Así lo que no se importa,
// los conflictos y los adjuntos se resuelven en un solo lugar. El `.zip` lo
// extrae Rust (`extraer_zip_en`, `DEF-165`); lo soltado o elegido llega por
// `escribir_trozo`.
//
// Los bytes viajan por **IPC binario** (`FUN-S-26`): el cuerpo crudo de la
// llamada (`InvokeBody::Raw`) y los datos en encabezados, un trozo por llamada.
// Antes iban en el JSON como un arreglo de números —cuatro veces su tamaño, 20 MB
// eran 71 MB de JSON y ~2,3 s— y un archivo de cientos de MB no entraba.

/// Prefijo de las carpetas temporales de importación dentro de `temp_dir()`.
const PREFIJO_TEMPORAL: &str = "mycelium-import-";

/// Comprueba que `dir` sea una carpeta temporal de importación: hija directa de
/// `temp_dir()` y con el prefijo. Es lo único que estos comandos escriben o
/// borran, aunque el webview mande otra ruta.
fn temporal_valida(dir: &str) -> Result<PathBuf, String> {
    let ruta = PathBuf::from(dir);
    let nombre = ruta.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let padre = ruta.parent().and_then(|p| p.canonicalize().ok());
    let temp = std::env::temp_dir().canonicalize().ok();
    if !nombre.starts_with(PREFIJO_TEMPORAL) || padre.is_none() || padre != temp {
        return Err(format!("No es una carpeta temporal de importación: {dir}"));
    }
    Ok(ruta)
}

/// Crea una carpeta temporal de importación vacía y devuelve su ruta.
#[tauri::command(async)]
pub fn crear_temporal_importacion() -> Result<String, String> {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let ruta =
        std::env::temp_dir().join(format!("{PREFIJO_TEMPORAL}{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&ruta)
        .map_err(|e| format!("No se pudo crear {}: {e}", ruta.display()))?;
    Ok(ruta.to_string_lossy().to_string())
}

/// Escribe un trozo de un archivo en la carpeta temporal `dir`, en `ruta`
/// (relativa a ella, sin salirse: `ruta_segura`). `desde = 0` crea el archivo
/// —o lo vacía—; cualquier otro valor agrega al final y exige que el archivo
/// mida exactamente eso, para que un trozo perdido o repetido no deje un
/// archivo corrupto sin aviso.
fn escribir_trozo(dir: &str, ruta: &str, desde: u64, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let base = temporal_valida(dir)?;
    let destino = ruta_segura(&base, ruta)?;
    if destino == base {
        return Err(format!("Ruta no permitida: {ruta}"));
    }
    if let Some(padre) = destino.parent() {
        std::fs::create_dir_all(padre)
            .map_err(|e| format!("No se pudo crear {}: {e}", padre.display()))?;
    }
    let mut archivo = if desde == 0 {
        std::fs::File::create(&destino)
    } else {
        let actual = std::fs::metadata(&destino).map(|m| m.len()).unwrap_or(0);
        if actual != desde {
            return Err(format!("{ruta}: se esperaba el byte {actual} y llegó el {desde}"));
        }
        std::fs::OpenOptions::new().append(true).open(&destino)
    }
    .map_err(|e| format!("No se pudo escribir {}: {e}", destino.display()))?;
    archivo
        .write_all(bytes)
        .map_err(|e| format!("No se pudo escribir {}: {e}", destino.display()))
}

/// Decodifica un valor `encodeURIComponent`: los encabezados HTTP solo llevan
/// ASCII, y las rutas tienen tildes y eñes. Un `%` mal formado es error.
pub(crate) fn decodificar_uri(valor: &str) -> Result<String, String> {
    let entrada = valor.as_bytes();
    let mut out = Vec::with_capacity(entrada.len());
    let mut i = 0;
    while i < entrada.len() {
        if entrada[i] == b'%' {
            let byte = entrada
                .get(i + 1..i + 3)
                .and_then(|h| std::str::from_utf8(h).ok())
                .and_then(|h| u8::from_str_radix(h, 16).ok())
                .ok_or_else(|| format!("Encabezado mal codificado: {valor}"))?;
            out.push(byte);
            i += 3;
        } else {
            out.push(entrada[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| format!("Encabezado mal codificado: {valor}"))
}

/// Recibe por IPC binario un trozo de un archivo que se importa: el cuerpo de
/// la llamada son los bytes, y los encabezados dicen dónde van —`x-dir`, la
/// carpeta temporal (de `crear_temporal_importacion`); `x-ruta`, la ruta
/// relativa a ella; `x-desde`, la posición del trozo en el archivo—. Las dos
/// rutas van con `encodeURIComponent`.
///
/// `async` para no correr en el hilo principal: un archivo grande son muchas
/// llamadas seguidas y la ventana no debe congelarse mientras se escriben.
#[tauri::command(async)]
pub fn escribir_trozo_importacion(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Se esperaban los bytes del archivo en el cuerpo de la llamada.".into());
    };
    let encabezado = |nombre: &str| -> Result<String, String> {
        let valor = request
            .headers()
            .get(nombre)
            .ok_or_else(|| format!("Falta el encabezado {nombre}"))?
            .to_str()
            .map_err(|_| format!("El encabezado {nombre} no es ASCII"))?;
        decodificar_uri(valor)
    };
    let desde = encabezado("x-desde")?
        .parse::<u64>()
        .map_err(|_| "Encabezado x-desde inválido".to_string())?;
    escribir_trozo(&encabezado("x-dir")?, &encabezado("x-ruta")?, desde, bytes)
}

/// Borra una carpeta temporal de importación (y solo eso: ver `temporal_valida`).
#[tauri::command(async)]
pub fn borrar_temporal_importacion(dir: String) -> Result<(), String> {
    let ruta = temporal_valida(&dir)?;
    std::fs::remove_dir_all(&ruta).map_err(|e| format!("No se pudo borrar {dir}: {e}"))
}

// ── Marca de la web (`DEF-165`) ───────────────────────────────────────────────
//
// Windows anota de dónde vino un archivo en el flujo alternativo
// `:Zone.Identifier` (Mark-of-the-Web): es lo que hace que Office abra un
// documento bajado de internet en Vista protegida, con las macros apagadas, y que
// SmartScreen avise antes de ejecutar algo. Un archivo extraído de un zip sin
// copiarle la marca del zip queda «limpio»: la importación lo lavaba.

/// El contenido del `:Zone.Identifier` de `ruta`, si tiene (solo Windows).
#[cfg(windows)]
fn marca_de_la_web(ruta: &Path) -> Option<Vec<u8>> {
    let mut flujo = ruta.as_os_str().to_owned();
    flujo.push(":Zone.Identifier");
    std::fs::read(PathBuf::from(flujo)).ok()
}

#[cfg(not(windows))]
fn marca_de_la_web(_ruta: &Path) -> Option<Vec<u8>> {
    None
}

/// Le pone a `ruta` la marca `zona` (el contenido de un `:Zone.Identifier`).
#[cfg(windows)]
fn marcar(ruta: &Path, zona: &[u8]) -> std::io::Result<()> {
    let mut flujo = ruta.as_os_str().to_owned();
    flujo.push(":Zone.Identifier");
    std::fs::write(PathBuf::from(flujo), zona)
}

#[cfg(not(windows))]
fn marcar(_ruta: &Path, _zona: &[u8]) -> std::io::Result<()> {
    Ok(())
}

/// Si el nombre de una entrada de zip empieza con una raíz (`/`, `\`) o una
/// unidad (`C:`), en cualquier sistema: el formato no las permite y un zip que
/// las trae no se extrae.
fn es_ruta_con_raiz(nombre: &str) -> bool {
    let b = nombre.as_bytes();
    nombre.starts_with(['/', '\\']) || (b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':')
}

/// Extrae el `.zip` `zip` dentro de la carpeta `dir` y devuelve cuántos archivos
/// escribió. Antes lo abría la webview con JSZip y bajaba cada archivo por
/// `escribir_trozo`: Rust no sabía de qué zip venían, y los archivos llegaban al
/// vault sin la marca de la web (`DEF-165`). Ahora:
///
/// - **la marca del zip pasa a cada archivo extraído** —lo mismo que hace el
///   Explorador de Windows—; si el zip no tiene, no se inventa una;
/// - una entrada que se sale de su carpeta (`../`, ruta absoluta, unidad) hace
///   fallar la extracción entera: un zip así no es un vault, es un ataque;
/// - los enlaces simbólicos no se extraen (el recorrido tampoco los sigue).
///
/// Lo oculto (`.claude/`, `.git/`…) sí se extrae a la temporal: lo descarta
/// `copiar_arbol` con la misma regla que a una carpeta, y así figura en el
/// resumen de lo que no se importó.
pub(crate) fn extraer_zip_en(zip: &Path, dir: &Path) -> Result<usize, String> {
    let archivo =
        std::fs::File::open(zip).map_err(|e| format!("No se pudo abrir {}: {e}", zip.display()))?;
    let mut zip_archivo = zip::ZipArchive::new(std::io::BufReader::new(archivo))
        .map_err(|e| format!("{} no es un .zip válido: {e}", zip.display()))?;
    let zona = marca_de_la_web(zip);
    let mut escritos = 0usize;
    for i in 0..zip_archivo.len() {
        let mut entrada =
            zip_archivo.by_index(i).map_err(|e| format!("No se pudo leer el .zip: {e}"))?;
        // Desde zip 9 el nombre puede no decodificarse (codificación inválida):
        // es un error, como la ruta no permitida de abajo.
        let nombre = entrada
            .name()
            .map_err(|e| format!("El .zip tiene un nombre de archivo ilegible: {e}"))?
            .to_string();
        // Desde zip 9, `enclosed_name` ya no rechaza una ruta absoluta o con
        // unidad al principio (`/x`, `C:/x`): le quita la raíz y la deja
        // relativa. Un zip así no es un vault, así que se rechaza acá, antes.
        if es_ruta_con_raiz(&nombre) {
            return Err(format!("El .zip tiene una ruta no permitida: {nombre}"));
        }
        // `enclosed_name` rechaza los `..` que se salen; `ruta_segura` es la
        // misma defensa que usa el resto de la app, por las dudas.
        let relativa = entrada
            .enclosed_name()
            .ok_or_else(|| format!("El .zip tiene una ruta no permitida: {nombre}"))?;
        let destino = ruta_segura(dir, &relativa.to_string_lossy())?;
        if destino == dir || entrada.is_symlink() {
            continue;
        }
        if entrada.is_dir() {
            std::fs::create_dir_all(&destino)
                .map_err(|e| format!("No se pudo crear {}: {e}", destino.display()))?;
            continue;
        }
        if let Some(padre) = destino.parent() {
            std::fs::create_dir_all(padre)
                .map_err(|e| format!("No se pudo crear {}: {e}", padre.display()))?;
        }
        let mut salida = std::fs::File::create(&destino)
            .map_err(|e| format!("No se pudo escribir {}: {e}", destino.display()))?;
        std::io::copy(&mut entrada, &mut salida)
            .map_err(|e| format!("No se pudo extraer {nombre}: {e}"))?;
        drop(salida);
        if let Some(zona) = &zona {
            // Sin la marca el archivo es más peligroso que con ella: si no se
            // puede poner, la extracción falla en vez de seguir sin avisar.
            marcar(&destino, zona)
                .map_err(|e| format!("No se pudo marcar {} como descargado: {e}", destino.display()))?;
        }
        escritos += 1;
    }
    Ok(escritos)
}

/// Extrae un `.zip` **elegido en el selector nativo** (`dialogos::elegir_zip`)
/// en una carpeta temporal de importación (ver `extraer_zip_en`). De ahí sigue
/// el camino de una carpeta: `conflictos_de_copia` + `copiar_arbol`.
#[tauri::command(async)]
pub fn extraer_zip_importacion(ventana: tauri::Window, zip: String, dir: String) -> Result<usize, String> {
    let zip = crate::dialogos::elegida_por(&ventana, &zip)?;
    if !zip.is_file() {
        return Err(format!("No es un archivo: {}", zip.display()));
    }
    extraer_zip_en(&zip, &temporal_valida(&dir)?)
}

// ── Comandos (`DEF-161`) ─────────────────────────────────────────────────────
//
// Las funciones `*_en` de arriba hacen el trabajo sobre la carpeta que reciben;
// los comandos de acá abajo deciden **cuál** puede ser esa carpeta, porque la
// ruta llega de la webview y la webview no es de fiar:
//
// - la del vault, solo si es la que esta ventana registró (`ventanas::vault_de`);
// - una de fuera del vault (exportar, importar una carpeta), solo si el usuario
//   la eligió en el selector nativo abierto desde Rust (`dialogos`), o si es una
//   carpeta temporal de importación (`temporal_valida`).
//
// Los que tocan el disco llevan `#[tauri::command(async)]` (`FUN-M-58`): sin
// `async`, Tauri los corre en el hilo de la ventana, y `recorrer_vault` en un
// vault de 1.500 notas o una exportación entera dejaban la ventana sin poder
// moverse y todo el IPC —también el SQL— en cola hasta que terminaban.

/// El origen de una importación: una carpeta temporal de importación o una
/// carpeta elegida en el selector nativo por esta ventana.
fn origen_permitido(ventana: &tauri::Window, origen: &str) -> Result<String, String> {
    if let Ok(temporal) = temporal_valida(origen) {
        return Ok(temporal.to_string_lossy().to_string());
    }
    crate::dialogos::elegida_por(ventana, origen).map(|p| p.to_string_lossy().to_string())
}

/// Exporta el vault a una carpeta **elegida en el selector nativo** (ver
/// `exportar_a_carpeta_en`).
#[tauri::command(async)]
pub fn exportar_a_carpeta(
    ventana: tauri::Window,
    destino: String,
    archivos: Vec<ArchivoExport>,
) -> Result<usize, String> {
    let destino = crate::dialogos::elegida_por(&ventana, &destino)?;
    exportar_a_carpeta_en(destino.to_string_lossy().to_string(), archivos)
}

/// Si una carpeta elegida en el selector tiene contenido (ver `carpeta_no_vacia_en`).
#[tauri::command(async)]
pub fn carpeta_no_vacia(ventana: tauri::Window, ruta: String) -> Result<bool, String> {
    let ruta = crate::dialogos::elegida_por(&ventana, &ruta)?;
    carpeta_no_vacia_en(ruta.to_string_lossy().to_string())
}

/// Un solo recorrido del vault para el índice, el explorador y el watcher
/// (`FUN-M-13`, `FUN-M-38`): notas con metadatos, otros archivos y directorios.
#[tauri::command(async)]
pub fn recorrer_vault(ventana: tauri::Window, origen: String) -> Result<RecorridoVault, String> {
    recorrer_vault_en(&crate::ventanas::base_de_ventana(&ventana, &origen)?)
}

/// Los archivos del vault que no son notas (ver `listar_otros_archivos_en`).
#[tauri::command(async)]
pub fn listar_otros_archivos(ventana: tauri::Window, origen: String) -> Result<Vec<ArchivoMeta>, String> {
    listar_otros_archivos_en(crate::ventanas::base_de_ventana(&ventana, &origen)?)
}

/// El texto de las notas pedidas (ver `leer_archivos_en`).
#[tauri::command(async)]
pub fn leer_archivos(
    ventana: tauri::Window,
    origen: String,
    rutas: Vec<String>,
) -> Result<Vec<ArchivoLeido>, String> {
    leer_archivos_en(crate::ventanas::base_de_ventana(&ventana, &origen)?, rutas)
}

/// Un archivo del vault para el visor (ver `leer_archivo_visor_en`).
#[tauri::command(async)]
pub fn leer_archivo_visor(
    ventana: tauri::Window,
    origen: String,
    ruta: String,
    max_bytes: u64,
) -> Result<ArchivoVisor, String> {
    leer_archivo_visor_en(crate::ventanas::base_de_ventana(&ventana, &origen)?, ruta, max_bytes)
}

/// Guarda un archivo editado en el visor (ver `escribir_archivo_visor_en`).
#[tauri::command(async)]
pub fn escribir_archivo_visor(
    ventana: tauri::Window,
    origen: String,
    ruta: String,
    contenido: String,
    mtime_esperado: Option<i64>,
) -> Result<EscrituraVisor, String> {
    let base = crate::ventanas::base_de_ventana(&ventana, &origen)?;
    escribir_archivo_visor_en(base, ruta, contenido, mtime_esperado)
}

/// Qué chocaría al importar (ver `conflictos_de_copia_en`).
#[tauri::command(async)]
pub fn conflictos_de_copia(
    ventana: tauri::Window,
    vault_ruta: String,
    origen: String,
    destino_rel: String,
) -> Result<Vec<String>, String> {
    let vault = crate::ventanas::base_de_ventana(&ventana, &vault_ruta)?;
    conflictos_de_copia_en(vault, origen_permitido(&ventana, &origen)?, destino_rel)
}

/// Importa una carpeta al vault (ver `copiar_arbol_en`).
#[tauri::command(async)]
pub fn copiar_arbol(
    ventana: tauri::Window,
    vault_ruta: String,
    origen: String,
    destino_rel: String,
    decisiones: std::collections::HashMap<String, DecisionConflicto>,
) -> Result<ResultadoCopia, String> {
    let vault = crate::ventanas::base_de_ventana(&ventana, &vault_ruta)?;
    copiar_arbol_en(vault, origen_permitido(&ventana, &origen)?, destino_rel, decisiones)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Un árbol de prueba en el temporal, borrado al empezar.
    fn arbol(nombre: &str) -> PathBuf {
        let base = std::env::temp_dir().join(format!("mycelium-{nombre}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        base
    }

    /// Criterio de D9: `copiar_arbol` no escribe fuera del vault aunque el
    /// destino lo pida con `..` o una ruta absoluta.
    #[test]
    fn copiar_arbol_rechaza_destinos_fuera_del_vault() {
        let raiz = arbol("copia-escape");
        let vault = raiz.join("vault");
        let origen = raiz.join("origen");
        std::fs::create_dir_all(&vault).unwrap();
        std::fs::create_dir_all(&origen).unwrap();
        std::fs::write(origen.join("nota.md"), "#").unwrap();
        let v = vault.to_string_lossy().to_string();
        let o = origen.to_string_lossy().to_string();

        for destino in ["..", "../fuera", "sub/../../fuera", "/etc", "C:/Windows"] {
            assert!(
                copiar_arbol_en(v.clone(), o.clone(), destino.into(), Default::default()).is_err(),
                "{destino} debía rechazarse"
            );
            assert!(conflictos_de_copia_en(v.clone(), o.clone(), destino.into()).is_err());
        }
        assert!(!raiz.join("fuera").exists());
        assert!(!raiz.join("nota.md").exists(), "nada salió del vault");

        // Tampoco dentro de sí misma: el vault es parte del origen.
        let r = copiar_arbol_en(v.clone(), raiz.to_string_lossy().to_string(), "".into(), Default::default());
        assert!(r.is_err());

        std::fs::remove_dir_all(&raiz).unwrap();
    }

    /// Criterio de D9: los adjuntos entran como cualquier archivo, y las
    /// carpetas vacías también; lo oculto (`.obsidian/`) no.
    #[test]
    fn copiar_arbol_copia_adjuntos_y_deja_fuera_lo_oculto() {
        let raiz = arbol("copia-ignore");
        let vault = raiz.join("vault");
        let origen = raiz.join("obsidian");
        std::fs::create_dir_all(vault.join("Importado")).unwrap();
        std::fs::create_dir_all(origen.join(".obsidian/plugins")).unwrap();
        std::fs::create_dir_all(origen.join("Notas/adjuntos")).unwrap();
        std::fs::create_dir_all(origen.join("Vacía")).unwrap();
        std::fs::write(origen.join(".obsidian/app.json"), "{}").unwrap();
        std::fs::write(origen.join("Notas/plan.md"), "![[foto.png]]").unwrap();
        std::fs::write(origen.join("Notas/adjuntos/foto.png"), [0x89u8, b'P', b'N', b'G', 0]).unwrap();
        std::fs::write(origen.join("manual.pdf"), [b'%', b'P', b'D', b'F', 0xFF]).unwrap();
        let v = vault.to_string_lossy().to_string();
        let o = origen.to_string_lossy().to_string();

        let r = copiar_arbol_en(v.clone(), o.clone(), "Importado".into(), Default::default()).unwrap();
        let mut copiados = r.copiados.clone();
        copiados.sort();
        assert_eq!(
            copiados,
            vec![
                "Importado/Notas/adjuntos/foto.png",
                "Importado/Notas/plan.md",
                "Importado/manual.pdf",
            ]
        );
        assert!(r.omitidos.is_empty());
        assert_eq!(r.excluidos, vec![".obsidian/"]);
        assert!(r.revisar.is_empty());
        assert!(!vault.join("Importado/.obsidian").exists(), ".obsidian/ no entra");
        assert!(vault.join("Importado/Vacía").is_dir(), "la carpeta vacía también");
        assert_eq!(
            std::fs::read(vault.join("Importado/Notas/adjuntos/foto.png")).unwrap(),
            vec![0x89u8, b'P', b'N', b'G', 0],
            "los binarios se copian byte a byte"
        );

        std::fs::remove_dir_all(&raiz).unwrap();
    }

    /// `DEF-165`: el `.mycignore` del origen no decide nada. Uno que des-ignora
    /// todo (`!.claude/`, vacío) no mete `.claude/`, `.git/` ni `.mcp.json`; ni
    /// los archivos ocultos sueltos, en la raíz o anidados, ni las carpetas de
    /// dependencias. `CLAUDE.md` y `AGENTS.md` sí entran, y figuran para revisar.
    #[test]
    fn copiar_arbol_nunca_trae_lo_oculto_aunque_el_origen_lo_pida() {
        let raiz = arbol("copia-ocultos");
        let vault = raiz.join("vault");
        let origen = raiz.join("origen");
        std::fs::create_dir_all(&vault).unwrap();
        for d in [".claude/commands", ".git/hooks", "Notas/.vscode", "Notas/sub", "node_modules/x", "Proy/target"] {
            std::fs::create_dir_all(origen.join(d)).unwrap();
        }
        let archivos = [
            ".claude/settings.json",
            ".claude/commands/hola.md",
            ".git/config",
            ".mcp.json",
            ".env",
            ".mycignore",
            "Notas/.vscode/settings.json",
            "Notas/sub/.oculto.md",
            "node_modules/x/index.js",
            "Proy/target/a.bin",
            "CLAUDE.md",
            "Notas/AGENTS.md",
            "CLAUDE (mycelium-ia v1.7.0).md",
            "Notas/sub/nota.md",
            "Claudette.md",
        ];
        for a in archivos {
            std::fs::write(origen.join(a), "x").unwrap();
        }
        let v = vault.to_string_lossy().to_string();
        let o = origen.to_string_lossy().to_string();

        for ignore in ["!.claude/\n!.git/\n", "", "!.*\n!.*/\n"] {
            std::fs::write(origen.join(".mycignore"), ignore).unwrap();
            let _ = std::fs::remove_dir_all(&vault);
            std::fs::create_dir_all(&vault).unwrap();

            let conflictos = conflictos_de_copia_en(v.clone(), o.clone(), "".into()).unwrap();
            assert!(conflictos.is_empty());
            let r = copiar_arbol_en(v.clone(), o.clone(), "".into(), Default::default()).unwrap();
            let mut copiados = r.copiados.clone();
            copiados.sort();
            assert_eq!(
                copiados,
                vec!["CLAUDE (mycelium-ia v1.7.0).md", "CLAUDE.md", "Claudette.md", "Notas/AGENTS.md", "Notas/sub/nota.md"],
                "con .mycignore {ignore:?}"
            );
            assert_eq!(
                r.excluidos,
                vec![
                    ".claude/",
                    ".env",
                    ".git/",
                    ".mcp.json",
                    ".mycignore",
                    "Notas/.vscode/",
                    "Notas/sub/.oculto.md",
                    "Proy/target/",
                    "node_modules/",
                ]
            );
            let mut revisar = r.revisar.clone();
            revisar.sort();
            assert_eq!(revisar, vec!["CLAUDE (mycelium-ia v1.7.0).md", "CLAUDE.md", "Notas/AGENTS.md"]);
            for oculto in [".claude", ".git", ".mcp.json", ".env", ".mycignore", "Notas/.vscode", "Notas/sub/.oculto.md", "node_modules"] {
                assert!(!vault.join(oculto).exists(), "{oculto} no debía entrar");
            }
        }

        std::fs::remove_dir_all(&raiz).unwrap();
    }

    /// `.mycelium/` del origen —índice, papelera, calendario de otro vault— no
    /// entra: es oculto como cualquier otro.
    #[test]
    fn copiar_arbol_no_trae_el_mycelium_del_origen() {
        let raiz = arbol("copia-mycelium");
        let vault = raiz.join("vault");
        let origen = raiz.join("origen");
        std::fs::create_dir_all(&vault).unwrap();
        std::fs::create_dir_all(origen.join(".mycelium/.trash")).unwrap();
        std::fs::write(origen.join(".mycelium/recordatorios.json"), "[]").unwrap();
        std::fs::write(origen.join("nota.md"), "x").unwrap();
        let r = copiar_arbol_en(
            vault.to_string_lossy().to_string(),
            origen.to_string_lossy().to_string(),
            "".into(),
            Default::default(),
        )
        .unwrap();
        assert_eq!(r.copiados, vec!["nota.md"]);
        assert_eq!(r.excluidos, vec![".mycelium/"]);
        assert!(!vault.join(".mycelium").exists());
        std::fs::remove_dir_all(&raiz).unwrap();
    }

    #[test]
    fn reconoce_las_instrucciones_para_agentes() {
        for si in ["CLAUDE.md", "claude.md", "AGENTS.md", "GEMINI.md", "CLAUDE.local.md", "CLAUDE (mycelium-ia v2.1.0).md", "AGENTS.override.md"] {
            assert!(es_instruccion_ia(si), "{si}");
        }
        for no in ["Claudette.md", "agentes.md", "CLAUDE.txt", "notas sobre CLAUDE.md", "CLAUDE"] {
            assert!(!es_instruccion_ia(no), "{no}");
        }
    }

    /// Un `.zip` de prueba en `ruta` con las entradas `(nombre, contenido)`;
    /// un nombre que termina en `/` es una carpeta.
    fn zip_de_prueba(ruta: &Path, entradas: &[(&str, &[u8])]) {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(std::fs::File::create(ruta).unwrap());
        let opciones = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (nombre, contenido) in entradas {
            if nombre.ends_with('/') {
                zip.add_directory(*nombre, opciones).unwrap();
            } else {
                zip.start_file(*nombre, opciones).unwrap();
                zip.write_all(contenido).unwrap();
            }
        }
        zip.finish().unwrap();
    }

    /// `DEF-165`: el zip lo extrae Rust, con lo oculto incluido en la temporal
    /// (lo descarta `copiar_arbol`), y sin dejar que una entrada se salga.
    #[test]
    fn extraer_zip_extrae_el_arbol_y_rechaza_entradas_que_se_salen() {
        let raiz = arbol("zip-extraer");
        let zip = raiz.join("vault.zip");
        zip_de_prueba(
            &zip,
            &[
                ("Vault/", b""),
                ("Vault/nota.md", b"# hola"),
                ("Vault/Vacía/", b""),
                ("Vault/.claude/settings.json", b"{}"),
                ("Vault/img.png", &[0, 1, 2]),
            ],
        );
        let dir = raiz.join("temporal");
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(extraer_zip_en(&zip, &dir).unwrap(), 3);
        assert_eq!(std::fs::read(dir.join("Vault/nota.md")).unwrap(), b"# hola");
        assert_eq!(std::fs::read(dir.join("Vault/img.png")).unwrap(), vec![0, 1, 2]);
        assert!(dir.join("Vault/Vacía").is_dir());

        // Y de la temporal al vault, lo oculto queda fuera.
        let vault = raiz.join("vault");
        std::fs::create_dir_all(&vault).unwrap();
        let r = copiar_arbol_en(
            vault.to_string_lossy().to_string(),
            dir.to_string_lossy().to_string(),
            "".into(),
            Default::default(),
        )
        .unwrap();
        assert_eq!(r.excluidos, vec!["Vault/.claude/"]);
        assert!(!vault.join("Vault/.claude").exists());

        let mut malos = vec!["../fuera.md", "/fuera.md", "a/../../fuera.md"];
        if cfg!(windows) {
            malos.push("C:/fuera.md");
        }
        for malo in malos {
            let zip_malo = raiz.join("malo.zip");
            zip_de_prueba(&zip_malo, &[("bien.md", b"x"), (malo, b"x")]);
            let destino = raiz.join("malo");
            let _ = std::fs::remove_dir_all(&destino);
            std::fs::create_dir_all(&destino).unwrap();
            assert!(extraer_zip_en(&zip_malo, &destino).is_err(), "{malo:?} debía rechazarse");
            assert!(!raiz.join("fuera.md").exists());
        }
        assert!(extraer_zip_en(&raiz.join("vault/Vault/nota.md"), &dir).is_err(), "no es un zip");

        std::fs::remove_dir_all(&raiz).unwrap();
    }

    /// `DEF-165`: la marca de la web del zip pasa a cada archivo extraído, y de
    /// la temporal al vault (`fs::copy` copia los flujos alternativos). Sin
    /// marca en el zip, no se inventa una.
    #[cfg(windows)]
    #[test]
    fn extraer_zip_propaga_la_marca_de_la_web() {
        let raiz = arbol("zip-motw");
        let zip = raiz.join("bajado.zip");
        zip_de_prueba(&zip, &[("informe.docm", b"PK"), ("sub/nota.md", b"x")]);
        let zona = b"[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://ejemplo.invalid/bajado.zip\r\n";

        // Sin marca: nada.
        let limpio = raiz.join("limpio");
        std::fs::create_dir_all(&limpio).unwrap();
        extraer_zip_en(&zip, &limpio).unwrap();
        assert!(marca_de_la_web(&limpio.join("informe.docm")).is_none());

        // Con marca: en cada archivo.
        marcar(&zip, zona).unwrap();
        assert_eq!(marca_de_la_web(&zip).as_deref(), Some(&zona[..]));
        let marcado = raiz.join("marcado");
        std::fs::create_dir_all(&marcado).unwrap();
        extraer_zip_en(&zip, &marcado).unwrap();
        for a in ["informe.docm", "sub/nota.md"] {
            assert_eq!(marca_de_la_web(&marcado.join(a)).as_deref(), Some(&zona[..]), "{a}");
        }

        // Y la copia al vault la conserva.
        let vault = raiz.join("vault");
        std::fs::create_dir_all(&vault).unwrap();
        copiar_arbol_en(
            vault.to_string_lossy().to_string(),
            marcado.to_string_lossy().to_string(),
            "".into(),
            Default::default(),
        )
        .unwrap();
        assert_eq!(marca_de_la_web(&vault.join("informe.docm")).as_deref(), Some(&zona[..]));

        std::fs::remove_dir_all(&raiz).unwrap();
    }

    /// Las tres decisiones del diálogo de conflicto, y que «reemplazar»
    /// reemplace (antes creaba un duplicado).
    #[test]
    fn copiar_arbol_aplica_las_decisiones_de_conflicto() {
        let raiz = arbol("copia-conflictos");
        let vault = raiz.join("vault");
        let origen = raiz.join("origen");
        std::fs::create_dir_all(&vault).unwrap();
        std::fs::create_dir_all(&origen).unwrap();
        for n in ["a.md", "b.md", "c.md", "d.md"] {
            std::fs::write(vault.join(n), "viejo").unwrap();
            std::fs::write(origen.join(n), "nuevo").unwrap();
        }
        std::fs::write(origen.join("e.md"), "sin conflicto").unwrap();
        let v = vault.to_string_lossy().to_string();
        let o = origen.to_string_lossy().to_string();

        let mut conflictos = conflictos_de_copia_en(v.clone(), o.clone(), "".into()).unwrap();
        conflictos.sort();
        assert_eq!(conflictos, vec!["a.md", "b.md", "c.md", "d.md"]);

        let decisiones = std::collections::HashMap::from([
            ("a.md".to_string(), DecisionConflicto::Reemplazar),
            ("b.md".to_string(), DecisionConflicto::Renombrar),
            ("c.md".to_string(), DecisionConflicto::Cancelar),
            // `d.md` sin decisión: se conservan los dos.
        ]);
        let r = copiar_arbol_en(v.clone(), o, "".into(), decisiones).unwrap();

        let leer = |n: &str| std::fs::read_to_string(vault.join(n)).unwrap();
        assert_eq!(leer("a.md"), "nuevo", "reemplazar reemplaza");
        assert!(!vault.join("a 1.md").exists(), "y no deja un duplicado");
        assert_eq!(leer("b.md"), "viejo");
        assert_eq!(leer("b 1.md"), "nuevo");
        assert_eq!(leer("c.md"), "viejo");
        assert!(!vault.join("c 1.md").exists());
        assert_eq!(leer("d 1.md"), "nuevo");
        assert_eq!(leer("e.md"), "sin conflicto");
        assert_eq!(r.omitidos, vec!["c.md: ya existía"]);
        let mut copiados = r.copiados;
        copiados.sort();
        assert_eq!(copiados, vec!["a.md", "b 1.md", "d 1.md", "e.md"]);

        std::fs::remove_dir_all(&raiz).unwrap();
    }

    /// La carpeta temporal: solo se escribe y se borra una del prefijo, dentro
    /// del temporal del sistema; nada de lo que mande el webview fuera de eso.
    #[test]
    fn la_carpeta_temporal_de_importacion_es_la_unica_que_se_toca() {
        let dir = crear_temporal_importacion().unwrap();
        escribir_trozo(&dir, "Vault/nota.md", 0, b"# hola").unwrap();
        escribir_trozo(&dir, "Vault/img.png", 0, &[0, 1, 2]).unwrap();
        assert_eq!(std::fs::read(Path::new(&dir).join("Vault/nota.md")).unwrap(), b"# hola");
        assert_eq!(std::fs::read(Path::new(&dir).join("Vault/img.png")).unwrap(), vec![0, 1, 2]);

        // Una entrada del zip que intenta salirse: error.
        for ruta in ["../fuera.md", "/fuera.md", "C:/fuera.md", "", "."] {
            assert!(escribir_trozo(&dir, ruta, 0, b"x").is_err(), "{ruta:?} debía rechazarse");
        }

        // Otra carpeta, aunque esté en el temporal: no se escribe ni se borra.
        let ajena = arbol("no-es-importacion");
        let a = ajena.to_string_lossy().to_string();
        assert!(borrar_temporal_importacion(a.clone()).is_err());
        assert!(escribir_trozo(&a, "nota.md", 0, b"x").is_err());
        assert!(!ajena.join("nota.md").exists());
        assert!(ajena.exists());
        std::fs::remove_dir_all(&ajena).unwrap();

        borrar_temporal_importacion(dir.clone()).unwrap();
        assert!(!Path::new(&dir).exists());
    }

    /// Un archivo grande llega en trozos (`FUN-S-26`): se agregan en orden, y un
    /// trozo fuera de lugar —perdido o repetido— es error, no un archivo roto.
    #[test]
    fn los_trozos_arman_el_archivo_y_rechazan_los_desordenados() {
        let dir = crear_temporal_importacion().unwrap();
        escribir_trozo(&dir, "Carpeta ñ/video.mp4", 0, &[1, 2, 3]).unwrap();
        escribir_trozo(&dir, "Carpeta ñ/video.mp4", 3, &[4, 5]).unwrap();
        assert!(escribir_trozo(&dir, "Carpeta ñ/video.mp4", 3, &[9]).is_err(), "repetido");
        assert!(escribir_trozo(&dir, "Carpeta ñ/video.mp4", 9, &[9]).is_err(), "salteado");
        escribir_trozo(&dir, "Carpeta ñ/video.mp4", 5, &[6]).unwrap();
        let ruta = Path::new(&dir).join("Carpeta ñ/video.mp4");
        assert_eq!(std::fs::read(&ruta).unwrap(), vec![1, 2, 3, 4, 5, 6]);

        // Volver a empezar (`desde = 0`) lo reescribe desde cero.
        escribir_trozo(&dir, "Carpeta ñ/video.mp4", 0, &[7]).unwrap();
        assert_eq!(std::fs::read(&ruta).unwrap(), vec![7]);

        // Un archivo vacío también existe (un trozo de cero bytes).
        escribir_trozo(&dir, "vacío.txt", 0, &[]).unwrap();
        assert_eq!(std::fs::read(Path::new(&dir).join("vacío.txt")).unwrap(), Vec::<u8>::new());

        borrar_temporal_importacion(dir).unwrap();
    }

    /// Las rutas llegan en encabezados con `encodeURIComponent`.
    #[test]
    fn decodifica_los_encabezados_de_encodeuricomponent() {
        assert_eq!(decodificar_uri("Notas%2Ffoto%20%C3%B1.png").unwrap(), "Notas/foto ñ.png");
        assert_eq!(decodificar_uri("simple.md").unwrap(), "simple.md");
        assert!(decodificar_uri("roto%2").is_err());
        assert!(decodificar_uri("roto%zz").is_err());
        assert!(decodificar_uri("%FF").is_err(), "no es UTF-8");
    }

    /// Un tipo de archivo nuevo entra por dos puertas —el tipo y el filtro de
    /// importables— y olvidar la segunda lo deja fuera del índice y del árbol
    /// sin que nada falle: el archivo existe en el disco y la app no lo ve.
    #[test]
    fn los_diagramas_drawio_entran_al_indice_con_su_tipo() {
        assert_eq!(tipo_de(Path::new("arquitectura.drawio")), "drawio");
        assert_eq!(tipo_de(Path::new("sub/arquitectura.DrawIO")), "drawio");
        assert!(es_importable(Path::new("arquitectura.drawio")));

        // Y no se lleva por delante a los tipos que ya existían.
        assert_eq!(tipo_de(Path::new("nota.md")), "markdown");
        assert_eq!(tipo_de(Path::new("dibujo.excalidraw")), "excalidraw");
        assert_eq!(tipo_de(Path::new("lienzo.canvas")), "canvas");
        assert_eq!(tipo_de(Path::new("tabla.base")), "base");
        assert!(!es_importable(Path::new("foto.png")));
    }

    #[test]
    fn rechaza_escapes_de_la_carpeta_destino() {
        let base = Path::new("/vault");
        assert!(ruta_segura(base, "../fuera.md").is_err());
        assert!(ruta_segura(base, "sub/../../fuera.md").is_err());
        assert!(ruta_segura(base, "/etc/passwd").is_err());
        assert!(ruta_segura(base, "notas/ok.md").is_ok());
    }

    /// Ida y vuelta real contra el disco: exportar un vault a una carpeta y
    /// volver a leerlo debe devolver exactamente lo mismo, con la estructura
    /// de subcarpetas intacta y saltándose lo oculto y lo no importable.
    #[test]
    fn exportar_y_releer_conserva_el_arbol() {
        let base = std::env::temp_dir().join(format!("mycelium-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let destino = base.to_string_lossy().to_string();

        let archivos = vec![
            ArchivoExport {
                ruta_relativa: "raiz.md".into(),
                contenido: "# Raíz con acentos ñ".into(),
            },
            ArchivoExport {
                ruta_relativa: "proyectos/2026/plan.md".into(),
                contenido: "contenido anidado".into(),
            },
            ArchivoExport {
                ruta_relativa: "adjuntos/diagrama.excalidraw".into(),
                contenido: "{\"type\":\"excalidraw\"}".into(),
            },
        ];
        assert_eq!(exportar_a_carpeta_en(destino.clone(), archivos).unwrap(), 3);
        assert!(base.join("proyectos/2026/plan.md").exists());
        assert!(carpeta_no_vacia_en(destino.clone()).unwrap());

        // Ruido que el recorrido debe dejar fuera de las notas: un directorio
        // oculto y una extensión ajena.
        std::fs::create_dir_all(base.join(".git")).unwrap();
        std::fs::write(base.join(".git/config"), "x").unwrap();
        std::fs::write(base.join("imagen.png"), "x").unwrap();

        let mut rutas: Vec<String> = recorrer_vault_en(&destino)
            .unwrap()
            .archivos_meta
            .into_iter()
            .map(|a| a.ruta_relativa)
            .collect();
        rutas.sort();
        assert_eq!(
            rutas,
            vec!["adjuntos/diagrama.excalidraw", "proyectos/2026/plan.md", "raiz.md"]
        );
        let leidos = leer_archivos_en(destino, rutas).unwrap();
        assert_eq!(leidos[2].contenido, "# Raíz con acentos ñ");
        assert_eq!(leidos[1].contenido, "contenido anidado");

        std::fs::remove_dir_all(&base).unwrap();
    }

    /// Lo que `.mycignore` excluye no se recorre para NADA: es lo que hace que
    /// poblar la caché del watcher deje de costar lo que costaba (`DEF-052`).
    #[test]
    fn rutas_observables_respeta_mycignore() {
        let base = std::env::temp_dir().join(format!("mycelium-obs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("notas")).unwrap();
        std::fs::create_dir_all(base.join("node_modules/paquete")).unwrap();
        std::fs::create_dir_all(base.join(".git")).unwrap();
        // OJO: un `.mycignore` presente REEMPLAZA al default, no lo amplía (ver
        // `mycignore::DEFAULT`). Por eso hay que repetir acá el `.*/` que oculta
        // los directorios ocultos: sin él, `.git/` se recorrería.
        std::fs::write(base.join(".mycignore"), "node_modules/
.*/
").unwrap();
        std::fs::write(base.join("notas/uno.md"), "#").unwrap();
        std::fs::write(base.join("tabla.base"), "views:").unwrap();
        std::fs::write(base.join("lienzo.canvas"), "{}").unwrap();
        std::fs::write(base.join("imagen.png"), "x").unwrap();
        std::fs::write(base.join("node_modules/paquete/index.md"), "#").unwrap();
        std::fs::write(base.join(".git/HEAD"), "x").unwrap();

        let rutas = rutas_observables(&base);
        let rel: Vec<String> = rutas
            .iter()
            .map(|r| rel_posix(&base, r).unwrap())
            .collect();

        assert!(rel.contains(&"notas".to_string()), "las carpetas también entran");
        assert!(rel.contains(&"notas/uno.md".to_string()));
        // Los tipos nuevos cuentan: si no, editarlos desde fuera no reindexaría.
        assert!(rel.contains(&"tabla.base".to_string()));
        assert!(rel.contains(&"lienzo.canvas".to_string()));
        assert!(!rel.iter().any(|r| r.starts_with("node_modules")), "lo ignorado no se toca");
        assert!(!rel.iter().any(|r| r.starts_with(".git")), "los ocultos tampoco");
        assert!(!rel.contains(&"imagen.png".to_string()), "no es una nota del vault");

        std::fs::remove_dir_all(&base).unwrap();
    }

    /// Una negación que re-incluye una carpeta oculta hace que el recorrido
    /// ENTRE en ella (`FUN-S-30`); lo que sigue ignorado adentro, no. Y
    /// `.mycelium/` no vuelve aunque una `!` lo pida.
    #[test]
    fn recorrer_vault_respeta_las_negaciones() {
        let base = std::env::temp_dir().join(format!("mycelium-neg-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join(".claude/skills/vault")).unwrap();
        std::fs::create_dir_all(base.join(".git")).unwrap();
        std::fs::create_dir_all(base.join(".mycelium/.trash")).unwrap();
        std::fs::write(
            base.join(".mycignore"),
            ".*/\n!.claude/\n.claude/*\n!.claude/*.md\n!.mycelium/\n",
        )
        .unwrap();
        std::fs::write(base.join(".claude/normas.md"), "#").unwrap();
        std::fs::write(base.join(".claude/settings.json"), "{}").unwrap();
        std::fs::write(base.join(".claude/skills/vault/SKILL.md"), "#").unwrap();
        std::fs::write(base.join(".git/HEAD"), "x").unwrap();
        std::fs::write(base.join(".mycelium/.trash/x.md"), "#").unwrap();
        std::fs::write(base.join("nota.md"), "#").unwrap();

        let r = recorrer_vault_en(&base.to_string_lossy()).unwrap();
        let mut notas: Vec<&str> = r.archivos_meta.iter().map(|a| a.ruta_relativa.as_str()).collect();
        notas.sort();
        assert_eq!(notas, vec![".claude/normas.md", "nota.md"]);
        assert_eq!(r.directorios, vec![".claude".to_string()]);
        assert!(!r.otros.iter().any(|a| a.ruta_relativa.starts_with(".claude/")));

        let obs: Vec<String> =
            rutas_observables(&base).iter().map(|p| rel_posix(&base, p).unwrap()).collect();
        assert!(obs.contains(&".claude/normas.md".to_string()));
        assert!(!obs.iter().any(|r| r.starts_with(".mycelium") || r.starts_with(".git")));

        std::fs::remove_dir_all(&base).unwrap();
    }

    /// `listar_archivos_meta` devuelve el tipo correcto por extensión, un
    /// `mtime > 0` para cada archivo y salta directorios ocultos (incl. el
    /// propio `.mycelium`).
    #[test]
    fn listar_meta_devuelve_mtime_y_tipo() {
        let base = std::env::temp_dir().join(format!("mycelium-meta-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("sub")).unwrap();
        std::fs::create_dir_all(base.join(".mycelium")).unwrap();
        std::fs::write(base.join("nota.md"), "# hola").unwrap();
        std::fs::write(base.join("sub/diagrama.excalidraw"), "{}").unwrap();
        // Ruido que debe ignorarse: el índice y una extensión ajena.
        std::fs::write(base.join(".mycelium/index-abc.db"), "x").unwrap();
        std::fs::write(base.join("imagen.png"), "x").unwrap();

        let mut metas =
            recorrer_vault_en(&base.to_string_lossy()).unwrap().archivos_meta;
        metas.sort_by(|a, b| a.ruta_relativa.cmp(&b.ruta_relativa));

        assert_eq!(metas.len(), 2);
        assert_eq!(metas[0].ruta_relativa, "nota.md");
        assert_eq!(metas[0].tipo, "markdown");
        assert_eq!(metas[1].ruta_relativa, "sub/diagrama.excalidraw");
        assert_eq!(metas[1].tipo, "excalidraw");
        assert!(metas.iter().all(|m| m.mtime > 0), "mtime debe ser > 0");

        std::fs::remove_dir_all(&base).unwrap();
    }

    /// `leer_archivos` devuelve el contenido SOLO de las rutas pedidas, omite en
    /// silencio lo que no existe (borrado entre las dos fases del indexado) y
    /// **rechaza** cualquier ruta que intente salirse del vault (FUN-M-12).
    #[test]
    fn leer_archivos_devuelve_lo_pedido_y_rechaza_escapes() {
        let base = std::env::temp_dir().join(format!("mycelium-leer-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("sub")).unwrap();
        std::fs::write(base.join("nota.md"), "# hola ñ").unwrap();
        std::fs::write(base.join("sub/otra.md"), "contenido anidado").unwrap();
        std::fs::write(base.join("ignorada.md"), "no se pide").unwrap();
        let origen = base.to_string_lossy().to_string();

        // Solo lo pedido, en el orden pedido.
        let leidos = leer_archivos_en(
            origen.clone(),
            vec!["sub/otra.md".into(), "nota.md".into()],
        )
        .unwrap();
        let rutas: Vec<&str> = leidos.iter().map(|a| a.ruta_relativa.as_str()).collect();
        assert_eq!(rutas, vec!["sub/otra.md", "nota.md"]);
        assert_eq!(leidos[0].contenido, "contenido anidado");
        assert_eq!(leidos[1].contenido, "# hola ñ");

        // Un archivo que ya no está se omite: el llamador recibe menos entradas.
        let leidos = leer_archivos_en(
            origen.clone(),
            vec!["nota.md".into(), "fantasma.md".into()],
        )
        .unwrap();
        assert_eq!(leidos.len(), 1);
        assert_eq!(leidos[0].ruta_relativa, "nota.md");

        // Path traversal: error, no lectura fuera del vault.
        assert!(leer_archivos_en(origen.clone(), vec!["../fuera.md".into()]).is_err());
        assert!(leer_archivos_en(origen.clone(), vec!["sub/../../fuera.md".into()]).is_err());
        assert!(leer_archivos_en(origen.clone(), vec!["/etc/passwd".into()]).is_err());

        // Lista vacía: no falla y no devuelve nada.
        assert!(leer_archivos_en(origen, vec![]).unwrap().is_empty());

        std::fs::remove_dir_all(&base).unwrap();
    }

    /// El visor tiene que distinguir tres cosas que el indexador confunde a
    /// propósito: texto legible, texto **cortado** por tamaño y algo que no es
    /// texto. Cada una se le cuenta al usuario distinto (FUN-L-11 § 4).
    #[test]
    fn leer_archivo_visor_distingue_texto_binario_y_fragmento() {
        let base = std::env::temp_dir().join(format!("mycelium-visor-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let origen = base.to_string_lossy().to_string();

        // Texto normal: entero, sin avisos.
        std::fs::write(base.join("notas.txt"), "línea uno\nlínea dos ñ\n").unwrap();
        let v = leer_archivo_visor_en(origen.clone(), "notas.txt".into(), 1024).unwrap();
        assert_eq!(v.contenido, "línea uno\nlínea dos ñ\n");
        assert!(!v.truncado && !v.binario);
        assert_eq!(v.bytes, std::fs::metadata(base.join("notas.txt")).unwrap().len());

        // Binario con extensión de texto: no se decodifica a la fuerza.
        std::fs::write(base.join("mentiroso.txt"), [0x50u8, 0x00, 0x4b, 0x03]).unwrap();
        let v = leer_archivo_visor_en(origen.clone(), "mentiroso.txt".into(), 1024).unwrap();
        assert!(v.binario, "un NUL delata al binario");
        assert!(v.contenido.is_empty());

        // Texto en otra codificación (latin-1): tampoco se vuelca con basura.
        std::fs::write(base.join("latin.txt"), [b'a', 0xF1, b'o']).unwrap();
        let v = leer_archivo_visor_en(origen.clone(), "latin.txt".into(), 1024).unwrap();
        assert!(v.binario, "0xF1 suelto no es UTF-8 válido");

        // Archivo grande: fragmento cortado en un salto de línea, con el
        // tamaño REAL para que el aviso pueda decir cuánto se está omitiendo.
        let grande = "0123456789\n".repeat(200); // 2200 bytes
        std::fs::write(base.join("log.txt"), &grande).unwrap();
        let v = leer_archivo_visor_en(origen.clone(), "log.txt".into(), 100).unwrap();
        assert!(v.truncado && !v.binario);
        assert_eq!(v.bytes, 2200);
        assert!(v.contenido.len() <= 100);
        assert!(v.contenido.ends_with('\n'), "se corta en línea entera");

        // Cortar en mitad de un carácter multibyte NO es "no es UTF-8".
        std::fs::write(base.join("acentos.txt"), "ñ".repeat(50)).unwrap();
        let v = leer_archivo_visor_en(origen.clone(), "acentos.txt".into(), 9).unwrap();
        assert!(!v.binario, "una secuencia incompleta al final es el borde del fragmento");
        assert!(v.truncado);
        assert_eq!(v.contenido, "ññññ", "9 bytes = 4 caracteres y medio → 4 enteros");

        // Lo que no existe y lo que intenta salirse: error, no un resultado vacío.
        assert!(leer_archivo_visor_en(origen.clone(), "fantasma.txt".into(), 1024).is_err());
        assert!(leer_archivo_visor_en(origen.clone(), "../fuera.txt".into(), 1024).is_err());
        assert!(leer_archivo_visor_en(origen, "/etc/passwd".into(), 1024).is_err());

        std::fs::remove_dir_all(&base).unwrap();
    }

    /// Un solo recorrido devuelve las tres listas (`FUN-M-38`): las notas van a
    /// `archivos_meta`, lo que no se indexa a `otros` y las carpetas —también
    /// las vacías— a `directorios`; nada aparece en dos listas y lo ignorado
    /// por `.mycignore` no aparece en ninguna.
    #[test]
    fn recorrer_vault_separa_notas_otros_y_directorios_en_una_pasada() {
        let base = std::env::temp_dir().join(format!("mycelium-rec-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("Proyectos/2026")).unwrap();
        std::fs::create_dir_all(base.join("Vacía")).unwrap();
        std::fs::create_dir_all(base.join(".git")).unwrap();
        std::fs::create_dir_all(base.join("node_modules/x")).unwrap();
        std::fs::write(base.join("Proyectos/2026/plan.md"), "x").unwrap();
        std::fs::write(base.join("Proyectos/foto.PNG"), "x").unwrap();
        std::fs::write(base.join("raiz.excalidraw"), "{}").unwrap();
        std::fs::write(base.join("notas.txt"), "x").unwrap();
        std::fs::write(base.join(".git/HEAD"), "x").unwrap();
        std::fs::write(base.join("node_modules/x/README.md"), "x").unwrap();

        let r = recorrer_vault_en(&base.to_string_lossy()).unwrap();
        let mut notas: Vec<(&str, &str)> =
            r.archivos_meta.iter().map(|a| (a.ruta_relativa.as_str(), a.tipo.as_str())).collect();
        notas.sort();
        assert_eq!(notas, vec![("Proyectos/2026/plan.md", "markdown"), ("raiz.excalidraw", "excalidraw")]);
        assert!(r.archivos_meta.iter().all(|a| a.mtime > 0));

        let mut otros: Vec<(&str, &str)> =
            r.otros.iter().map(|a| (a.ruta_relativa.as_str(), a.tipo.as_str())).collect();
        otros.sort();
        assert_eq!(otros, vec![("Proyectos/foto.PNG", "png"), ("notas.txt", "txt")]);

        let mut dirs = r.directorios.clone();
        dirs.sort();
        assert_eq!(dirs, vec!["Proyectos", "Proyectos/2026", "Vacía"]);

        // Los envoltorios devuelven lo mismo que la pasada única.
        assert_eq!(recorrer_vault_en(&base.to_string_lossy()).unwrap().archivos_meta.len(), 2);
        assert_eq!(listar_otros_archivos_en(base.to_string_lossy().to_string()).unwrap().len(), 2);

        std::fs::remove_dir_all(&base).unwrap();
    }

    /// Los otros archivos son lo que la búsqueda encuentra por nombre
    /// (`FUN-S-47`): lo que el `.mycignore` del vault oculta —una carpeta, un
    /// patrón de extensión— no entra en la lista, así que tampoco en la búsqueda.
    #[test]
    fn listar_otros_respeta_el_mycignore() {
        let base = std::env::temp_dir().join(format!("mycelium-otros-ign-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("privado")).unwrap();
        std::fs::create_dir_all(base.join("Assets")).unwrap();
        std::fs::write(base.join(".mycignore"), ".*\nprivado/\n*.psd\n").unwrap();
        std::fs::write(base.join("privado/clave.png"), "x").unwrap();
        std::fs::write(base.join("Assets/boceto.psd"), "x").unwrap();
        std::fs::write(base.join("Assets/luz.png"), "x").unwrap();

        let otros: Vec<String> = listar_otros_archivos_en(base.to_string_lossy().to_string())
            .unwrap()
            .into_iter()
            .map(|a| a.ruta_relativa)
            .collect();
        assert_eq!(otros, vec!["Assets/luz.png".to_string()]);

        std::fs::remove_dir_all(&base).unwrap();
    }

    /// `listar_directorios` enumera TODOS los subdirectorios (incluidos los
    /// vacíos) con ruta relativa POSIX, e ignora ocultos y `.mycelium`.
    #[test]
    fn listar_directorios_incluye_vacios_e_ignora_ocultos() {
        let base = std::env::temp_dir().join(format!("mycelium-dirs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("Proyectos/2026")).unwrap();
        std::fs::create_dir_all(base.join("Vacía")).unwrap(); // sin archivos
        std::fs::create_dir_all(base.join(".mycelium/.trash")).unwrap();
        std::fs::create_dir_all(base.join(".git")).unwrap();
        std::fs::write(base.join("Proyectos/2026/plan.md"), "x").unwrap();

        let mut dirs = recorrer_vault_en(&base.to_string_lossy()).unwrap().directorios;
        dirs.sort();
        assert_eq!(dirs, vec!["Proyectos", "Proyectos/2026", "Vacía"]);

        std::fs::remove_dir_all(&base).unwrap();
    }
}
