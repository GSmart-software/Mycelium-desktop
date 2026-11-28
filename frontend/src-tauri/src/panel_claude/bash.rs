//! El modo `!` desde la pestaña de Claude (`FUN-XL-06`, orden `bash` de
//! `protocolo.ts`): `!git status` en el compositor corre el comando como en la
//! consola, sin pasar por el modelo.
//!
//! La API de hooks no tiene un modo bash, así que el adaptador lo **teclea** en
//! el prompt de la terminal oculta, paso a paso y comprobando cada uno (ver
//! `recursos/mod-claude/hooks/bash.js`). El adaptador nunca manda bytes: avisa
//! `bash_teclas { bash, paso }` y Rust escribe lo de ese paso, de una lista
//! cerrada ([`bytes_de`]). El texto del comando es el de la **orden** que mandó
//! la pestaña (Rust la ve pasar en `claude_ordenar` y la guarda aquí), validado
//! aquí también ([`comando_valido`]): ningún carácter de control, ninguna línea
//! de más, así que no se puede colar una tecla ni una secuencia de escape.

/// Lo más largo que se acepta (igual que el adaptador).
pub const TOPE_COMANDO: usize = 2000;

/// Si el comando se puede teclear tal cual: no vacío, una sola línea, sin
/// caracteres de control (C0, DEL, C1) ni separadores de línea Unicode.
pub fn comando_valido(comando: &str) -> Result<(), String> {
    if comando.trim().is_empty() {
        return Err("Falta el comando.".into());
    }
    if comando.chars().count() > TOPE_COMANDO {
        return Err(format!("El comando es demasiado largo (más de {TOPE_COMANDO} caracteres)."));
    }
    if comando.contains(['\r', '\n']) {
        return Err("El modo ! corre una sola línea: escribe el comando en una línea.".into());
    }
    if comando.chars().any(|c| c.is_control() || c == '\u{2028}' || c == '\u{2029}') {
        return Err("El comando lleva caracteres de control: escríbelo sin ellos.".into());
    }
    Ok(())
}

/// Lo que se escribe en el PTY en cada paso, o `None` si el paso no existe:
///
/// - `salir`: Retroceso, que saca del modo `!` un prompt vacío (en uno normal
///   vacío no hace nada).
/// - `modo`: `!`, que en un prompt vacío entra al modo.
/// - `texto`: el comando de la orden.
/// - `enter`: Enter.
pub fn bytes_de(paso: &str, comando: &str) -> Option<String> {
    match paso {
        "salir" => Some("\u{7f}".into()),
        "modo" => Some("!".into()),
        "texto" => comando_valido(comando).ok().map(|_| comando.to_string()),
        "enter" => Some("\r".into()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn acepta_comandos_de_una_linea() {
        assert!(comando_valido("git status").is_ok());
        assert!(comando_valido(r#"echo "dos; tres" 'c' && ls | wc -l"#).is_ok());
        assert!(comando_valido("echo ñandú → ✓").is_ok());
    }

    #[test]
    fn rechaza_lo_que_seria_una_tecla() {
        for c in ["", "   ", "ls\nrm x", "ls\r", "echo \u{1b}[2J", "a\tb", "a\u{7f}", "a\u{9b}31m", "a\u{2028}b"] {
            assert!(comando_valido(c).is_err(), "{c:?}");
        }
        assert!(comando_valido(&"x".repeat(TOPE_COMANDO + 1)).is_err());
    }

    #[test]
    fn solo_los_pasos_de_la_lista() {
        assert_eq!(bytes_de("modo", "ls").as_deref(), Some("!"));
        assert_eq!(bytes_de("salir", "ls").as_deref(), Some("\u{7f}"));
        assert_eq!(bytes_de("enter", "ls").as_deref(), Some("\r"));
        assert_eq!(bytes_de("texto", "git status").as_deref(), Some("git status"));
        assert_eq!(bytes_de("texto", "ls\nrm"), None);
        assert_eq!(bytes_de("otro", "ls"), None);
        assert_eq!(bytes_de("fin", "ls"), None);
    }
}
