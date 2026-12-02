//! Dónde se instala el mod de Claude Code (`DEF-232`): **una carpeta por
//! contenido**, `<datos>/mod-claude/<huella>/`, que nunca se reescribe.
//!
//! Claude Code, en una sesión interactiva, **vigila** la carpeta de un
//! `--plugin-dir`: si un archivo del módulo de hooks cambia en disco, recarga
//! el módulo en el mismo proceso (vuelven a correr `register` y
//! `session.start`, y las variables del módulo empiezan de cero). Antes el mod
//! se copiaba siempre a la misma carpeta, en cada lanzamiento: una versión
//! distinta de Mycelium (otra build, la de desarrollo) que lanzaba una sesión
//! reescribía el mod que usaban las sesiones abiertas de la otra, y esas
//! sesiones recargaban un adaptador que ya no podía conectarse.
//!
//! Ahora el contenido decide la carpeta: la [`huella`] (SHA-256 de los
//! archivos) le da nombre, se copia una sola vez (a un temporal que se
//! renombra al final) y, ya completa, solo se lee. Las sesiones nuevas usan la
//! de la versión actual; las abiertas siguen con la suya, que nadie toca.
//!
//! [`limpiar`] borra las carpetas que ya no usa nadie: ni una sesión de este
//! proceso ni, por lo que dicen las fechas, otra (ver [`ultimo_uso`]).

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use sha2::{Digest, Sha256};

/// Las subcarpetas del mod que se copian (los archivos de su primer nivel):
/// el manifiesto, el módulo de hooks y el contrato de su `$.state` (`types/`,
/// `DEF-233`). Una que falta en el origen se salta. Lo demás
/// (`.claude-plugin/types/`, `tsconfig.json`) lo escribe el motor.
pub const PARTES: [&str; 3] = [".claude-plugin", "hooks", "types"];

/// Marca de una carpeta completa: se escribe en el temporal, antes de renombrarlo.
const LISTO: &str = ".listo";
/// Marca de uso: se toca cada vez que una sesión recibe la carpeta.
const USO: &str = ".uso";
/// Largo de la huella en el nombre de la carpeta (hex).
const LARGO_HUELLA: usize = 16;

/// Lo que una carpeta tiene que llevar sin uso para que [`limpiar`] la borre.
/// Una sesión de este proceso la protege siempre; la edad cubre a las de
/// otro (una sesión que sobrevivió a su Mycelium), cuyo motor reescribe
/// `.claude-plugin/types/` cada vez que carga el mod.
pub const EDAD_LIMPIEZA: Duration = Duration::from_secs(3 * 24 * 60 * 60);

/// La huella del contenido del mod en `origen`: SHA-256 de cada archivo de
/// [`PARTES`] (ruta relativa y bytes, en orden), en [`LARGO_HUELLA`] hex.
pub fn huella(origen: &Path) -> io::Result<String> {
    let mut archivos: Vec<(String, PathBuf)> = Vec::new();
    for parte in PARTES.into_iter().filter(|p| origen.join(p).is_dir()) {
        for e in std::fs::read_dir(origen.join(parte))? {
            let e = e?;
            if e.file_type()?.is_file() {
                archivos.push((format!("{parte}/{}", e.file_name().to_string_lossy()), e.path()));
            }
        }
    }
    archivos.sort();
    let mut h = Sha256::new();
    for (nombre, ruta) in archivos {
        let bytes = std::fs::read(ruta)?;
        h.update((nombre.len() as u64).to_le_bytes());
        h.update(nombre.as_bytes());
        h.update((bytes.len() as u64).to_le_bytes());
        h.update(&bytes);
    }
    Ok(h.finalize().iter().take(LARGO_HUELLA / 2).map(|b| format!("{b:02x}")).collect())
}

/// Si `nombre` es el de una carpeta de versión (una huella).
fn es_huella(nombre: &str) -> bool {
    nombre.len() == LARGO_HUELLA && nombre.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

/// Instala el mod de `origen` en `base/<huella>` si no estaba, y devuelve esa
/// carpeta. Una carpeta ya completa **no se toca** (solo su marca de uso).
pub fn instalar(origen: &Path, base: &Path) -> io::Result<PathBuf> {
    let h = huella(origen)?;
    let destino = base.join(&h);
    if !destino.join(LISTO).is_file() {
        std::fs::create_dir_all(base)?;
        // Un temporal propio, renombrado al final: nunca queda una carpeta a
        // medias con el nombre bueno, y dos lanzamientos a la vez no se pisan.
        let mut azar = [0u8; 4];
        getrandom::fill(&mut azar).map_err(|e| io::Error::other(e.to_string()))?;
        let azar: String = azar.iter().map(|b| format!("{b:02x}")).collect();
        let tmp = base.join(format!(".{h}.{azar}.tmp"));
        let copiado = (|| {
            for parte in PARTES.into_iter().filter(|p| origen.join(p).is_dir()) {
                copiar_carpeta(&origen.join(parte), &tmp.join(parte))?;
            }
            std::fs::write(tmp.join(LISTO), &h)
        })();
        if let Err(e) = copiado {
            let _ = std::fs::remove_dir_all(&tmp);
            return Err(e);
        }
        // Una carpeta con el nombre bueno pero sin la marca nunca se entregó
        // (se entrega recién completa): es una copia cortada, y se reemplaza.
        if destino.is_dir() && !destino.join(LISTO).is_file() {
            let _ = std::fs::remove_dir_all(&destino);
        }
        if let Err(e) = std::fs::rename(&tmp, &destino) {
            let _ = std::fs::remove_dir_all(&tmp);
            // Otro lanzamiento la instaló antes: vale la suya, que es igual.
            if !destino.join(LISTO).is_file() {
                return Err(e);
            }
        }
    }
    // La marca de uso, para la edad de [`limpiar`]. Si no se puede, no frena.
    let _ = std::fs::write(destino.join(USO), b"");
    Ok(destino)
}

/// Copia los archivos de `origen` a `destino` (sin bajar a subcarpetas).
fn copiar_carpeta(origen: &Path, destino: &Path) -> io::Result<()> {
    std::fs::create_dir_all(destino)?;
    for e in std::fs::read_dir(origen)? {
        let e = e?;
        if e.file_type()?.is_file() {
            std::fs::copy(e.path(), destino.join(e.file_name()))?;
        }
    }
    Ok(())
}

/// La fecha más nueva entre la marca de uso de `dir` y lo que el motor
/// escribe al cargar el mod (`tsconfig.json`, `.claude-plugin/types/`).
/// `std::fs::copy` conserva la fecha del original, así que la de los
/// archivos del mod no dice nada del uso.
pub fn ultimo_uso(dir: &Path) -> Option<SystemTime> {
    let fecha = |p: &Path| std::fs::metadata(p).and_then(|m| m.modified()).ok();
    let mut mas_nueva = [dir.join(USO), dir.join("tsconfig.json"), dir.join(".claude-plugin").join("types")]
        .iter()
        .filter_map(|p| fecha(p))
        .max();
    // Los archivos de `types/` (dos niveles: `types/claude-code/index.d.ts`).
    let mut pendientes = vec![(dir.join(".claude-plugin").join("types"), 0)];
    while let Some((d, nivel)) = pendientes.pop() {
        let Ok(lista) = std::fs::read_dir(&d) else { continue };
        for e in lista.flatten() {
            let Ok(tipo) = e.file_type() else { continue };
            if tipo.is_dir() && nivel < 2 {
                pendientes.push((e.path(), nivel + 1));
            } else if tipo.is_file() {
                mas_nueva = mas_nueva.max(fecha(&e.path()));
            }
        }
    }
    mas_nueva
}

/// Si `dir` lleva sin uso más de `edad` (o no se sabe desde cuándo).
fn vieja(dir: &Path, ahora: SystemTime, edad: Duration) -> bool {
    match ultimo_uso(dir) {
        Some(f) => ahora.duration_since(f).is_ok_and(|d| d > edad),
        None => true,
    }
}

/// Borra de `base` las carpetas de versión que no están en `conservar` y
/// llevan sin uso más de `edad`, los temporales viejos de [`instalar`] y la
/// instalación de antes de `DEF-232` (el mod suelto en `base`), con la misma
/// regla. Devuelve lo que borró. Un error con una no frena a las demás.
pub fn limpiar(base: &Path, conservar: &HashSet<PathBuf>, ahora: SystemTime, edad: Duration) -> Vec<PathBuf> {
    let mut borradas = Vec::new();
    let Ok(lista) = std::fs::read_dir(base) else { return borradas };
    for e in lista.flatten() {
        let ruta = e.path();
        let nombre = e.file_name().to_string_lossy().into_owned();
        if !e.file_type().is_ok_and(|t| t.is_dir()) || conservar.contains(&ruta) {
            continue;
        }
        let temporal = nombre.starts_with('.') && nombre.ends_with(".tmp");
        let borrar = if temporal {
            std::fs::metadata(&ruta)
                .and_then(|m| m.modified())
                .map_or(true, |f| ahora.duration_since(f).is_ok_and(|d| d > edad))
        } else {
            es_huella(&nombre) && vieja(&ruta, ahora, edad)
        };
        if borrar && std::fs::remove_dir_all(&ruta).is_ok() {
            borradas.push(ruta);
        }
    }
    // La instalación de antes: el mod suelto en `base` (sin carpeta de versión).
    if base.join("hooks").is_dir() && !conservar.contains(base) && vieja(base, ahora, edad) {
        for suelto in ["hooks", ".claude-plugin", ".claude"] {
            let r = base.join(suelto);
            if r.is_dir() && std::fs::remove_dir_all(&r).is_ok() {
                borradas.push(r);
            }
        }
        let r = base.join("tsconfig.json");
        if r.is_file() && std::fs::remove_file(&r).is_ok() {
            borradas.push(r);
        }
    }
    borradas
}

#[cfg(test)]
mod tests {
    use super::*;

    fn carpeta(nombre: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mic-panel-instalar-{nombre}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// Un mod de origen con un adaptador de contenido `texto`.
    fn origen(d: &Path, texto: &str) -> PathBuf {
        let o = d.join("origen");
        std::fs::create_dir_all(o.join(".claude-plugin")).unwrap();
        std::fs::create_dir_all(o.join("hooks").join("ignorada")).unwrap();
        std::fs::write(o.join(".claude-plugin").join("plugin.json"), r#"{"name":"mycelium-panel"}"#).unwrap();
        std::fs::write(o.join("hooks").join("hooks.json"), r#"{"modules":["./adaptador.js"]}"#).unwrap();
        std::fs::write(o.join("hooks").join("adaptador.js"), texto).unwrap();
        o
    }

    fn atrasar(p: &Path, cuanto: Duration) {
        let f = std::fs::File::options().write(true).open(p).unwrap();
        f.set_modified(SystemTime::now() - cuanto).unwrap();
    }

    #[test]
    fn la_huella_depende_del_contenido_y_no_de_la_fecha() {
        let d = carpeta("huella");
        let o = origen(&d, "v1");
        let h1 = huella(&o).unwrap();
        assert!(es_huella(&h1), "{h1}");
        atrasar(&o.join("hooks").join("adaptador.js"), Duration::from_secs(3600));
        assert_eq!(huella(&o).unwrap(), h1, "la fecha no cuenta");
        std::fs::write(o.join("hooks").join("adaptador.js"), "v2").unwrap();
        assert_ne!(huella(&o).unwrap(), h1, "el contenido sí");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn cada_version_va_a_su_carpeta_y_la_abierta_no_se_reescribe() {
        let d = carpeta("versiones");
        let base = d.join("mod-claude");
        let o = origen(&d, "v1");
        let v1 = instalar(&o, &base).unwrap();
        assert_eq!(v1.parent().unwrap(), base);
        assert_eq!(std::fs::read_to_string(v1.join("hooks").join("adaptador.js")).unwrap(), "v1");
        assert!(v1.join(".claude-plugin").join("plugin.json").is_file());
        assert!(!v1.join("hooks").join("ignorada").exists(), "solo el primer nivel");
        // El motor escribe en la carpeta; reinstalar lo mismo no toca nada.
        std::fs::write(v1.join("tsconfig.json"), "{}").unwrap();
        let antes = std::fs::metadata(v1.join("hooks").join("adaptador.js")).unwrap().modified().unwrap();
        atrasar(&v1.join("hooks").join("adaptador.js"), Duration::from_secs(7200));
        let atrasada = std::fs::metadata(v1.join("hooks").join("adaptador.js")).unwrap().modified().unwrap();
        assert_ne!(antes, atrasada);
        assert_eq!(instalar(&o, &base).unwrap(), v1);
        assert_eq!(
            std::fs::metadata(v1.join("hooks").join("adaptador.js")).unwrap().modified().unwrap(),
            atrasada,
            "una carpeta completa no se vuelve a copiar"
        );
        // Otra versión: otra carpeta, y la primera queda como estaba.
        std::fs::write(o.join("hooks").join("adaptador.js"), "v2").unwrap();
        let v2 = instalar(&o, &base).unwrap();
        assert_ne!(v1, v2);
        assert_eq!(std::fs::read_to_string(v1.join("hooks").join("adaptador.js")).unwrap(), "v1");
        assert_eq!(std::fs::read_to_string(v2.join("hooks").join("adaptador.js")).unwrap(), "v2");
        // Sin temporales sueltos.
        let sueltos: Vec<_> = std::fs::read_dir(&base).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).collect();
        assert!(sueltos.is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn una_carpeta_a_medias_se_reinstala() {
        let d = carpeta("a-medias");
        let base = d.join("mod-claude");
        let o = origen(&d, "v1");
        let h = huella(&o).unwrap();
        // Una carpeta con el nombre bueno pero sin la marca (una copia cortada de otra forma).
        std::fs::create_dir_all(base.join(&h).join("hooks")).unwrap();
        let v = instalar(&o, &base).unwrap();
        assert_eq!(v, base.join(&h));
        assert!(v.join(LISTO).is_file());
        assert_eq!(std::fs::read_to_string(v.join("hooks").join("adaptador.js")).unwrap(), "v1");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn limpiar_respeta_lo_que_se_usa_y_lo_reciente() {
        let d = carpeta("limpiar");
        let base = d.join("mod-claude");
        let o = origen(&d, "v1");
        let v1 = instalar(&o, &base).unwrap();
        std::fs::write(o.join("hooks").join("adaptador.js"), "v2").unwrap();
        let v2 = instalar(&o, &base).unwrap();
        std::fs::write(o.join("hooks").join("adaptador.js"), "v3").unwrap();
        let v3 = instalar(&o, &base).unwrap();
        // v1 y v2, sin uso hace mucho; v3, recién usada.
        for v in [&v1, &v2] {
            atrasar(&v.join(USO), Duration::from_secs(10 * 24 * 3600));
        }
        // El motor cargó v2 hace poco (escribió sus tipos): sigue viva.
        std::fs::create_dir_all(v2.join(".claude-plugin").join("types").join("claude-code")).unwrap();
        std::fs::write(v2.join(".claude-plugin").join("types").join("claude-code").join("index.d.ts"), "").unwrap();
        // La instalación de antes, suelta en `base`, sin uso hace mucho.
        std::fs::create_dir_all(base.join("hooks")).unwrap();
        std::fs::create_dir_all(base.join(".claude-plugin")).unwrap();
        std::fs::write(base.join("tsconfig.json"), "{}").unwrap();
        atrasar(&base.join("tsconfig.json"), Duration::from_secs(10 * 24 * 3600));
        // Un temporal abandonado.
        std::fs::create_dir_all(base.join(".abc.0000.tmp")).unwrap();

        let ahora = SystemTime::now() + Duration::from_secs(60);
        let conservar: HashSet<PathBuf> = [v3.clone()].into_iter().collect();
        // El temporal es reciente: se queda hasta que pase la edad.
        let borradas = limpiar(&base, &conservar, ahora, EDAD_LIMPIEZA);
        assert!(borradas.contains(&v1), "{borradas:?}");
        assert!(!v1.exists());
        assert!(v2.exists(), "la cargó el motor hace poco");
        assert!(v3.exists(), "la usa una sesión de este proceso");
        assert!(!base.join("hooks").exists() && !base.join("tsconfig.json").exists(), "la de antes se va");
        assert!(base.join(".abc.0000.tmp").exists());
        let borradas = limpiar(&base, &conservar, ahora + 2 * EDAD_LIMPIEZA, EDAD_LIMPIEZA);
        assert!(borradas.contains(&v2) && !base.join(".abc.0000.tmp").exists(), "{borradas:?}");
        assert!(v3.exists(), "la de una sesión viva nunca");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn la_instalacion_de_antes_en_uso_no_se_borra() {
        let d = carpeta("antes-en-uso");
        let base = d.join("mod-claude");
        std::fs::create_dir_all(base.join("hooks")).unwrap();
        // El motor la cargó hace poco: una sesión de la versión anterior la usa.
        std::fs::write(base.join("tsconfig.json"), "{}").unwrap();
        limpiar(&base, &HashSet::new(), SystemTime::now(), EDAD_LIMPIEZA);
        assert!(base.join("hooks").is_dir());
        let _ = std::fs::remove_dir_all(&d);
    }
}
