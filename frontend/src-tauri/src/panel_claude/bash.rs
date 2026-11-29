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

//!
//! ## Cada orden, una secuencia cerrada ([`OrdenBash`])
//!
//! Rust no teclea cualquier paso que se le pida: lleva la cuenta de cada orden
//! `bash` y solo acepta la secuencia que hace el adaptador. `salir` y `modo`,
//! a lo sumo dos rondas (más un `salir` de limpieza); `texto` una vez, después
//! de un `modo`; `enter` una vez y solo después de `texto`; tras `texto` o
//! `enter`, un último `salir` de limpieza que la cierra; `fin` la cierra.
//! Cualquier otro paso la descarta sin teclear nada. La orden vence a los
//! [`VIGENCIA`] de mandada.

use std::time::{Duration, Instant};

/// Lo más largo que se acepta (igual que el adaptador).
pub const TOPE_COMANDO: usize = 2000;

/// Cuánto vale una orden `bash` desde que la pestaña la manda. El adaptador
/// tarda unos pocos segundos (cada tecla, ~0,5 s; el acuse, hasta 4 s).
pub const VIGENCIA: Duration = Duration::from_secs(30);

/// Rondas de `salir` + `modo` que hace el adaptador, y los `salir` que caben
/// (las rondas y uno de limpieza).
const RONDAS_MODO: u8 = 2;
const SALIDAS: u8 = RONDAS_MODO + 1;

#[derive(Debug, Clone, Copy, PartialEq)]
enum Fase {
    /// Saliendo y entrando al modo `!`.
    Preparando,
    /// El comando ya se tecleó.
    Escrito,
    /// Ya se pulsó Enter.
    Enviado,
}

/// Lo que hay que hacer con un paso.
#[derive(Debug, PartialEq)]
pub enum Avance {
    /// Teclear esto; la orden sigue.
    Teclear(String),
    /// Teclear esto y cerrar la orden (el `salir` de limpieza).
    TeclearYCerrar(String),
    /// Cerrar la orden sin teclear (`fin`, o un paso fuera de la secuencia).
    Cerrar,
}

/// Una orden `bash` en curso, tal como la mandó la pestaña.
#[derive(Debug)]
pub struct OrdenBash {
    pub id: String,
    comando: String,
    desde: Instant,
    fase: Fase,
    salidas: u8,
    modos: u8,
}

impl OrdenBash {
    pub fn nueva(id: String, comando: String, ahora: Instant) -> Self {
        OrdenBash { id, comando, desde: ahora, fase: Fase::Preparando, salidas: 0, modos: 0 }
    }

    pub fn vencida(&self, ahora: Instant) -> bool {
        ahora.saturating_duration_since(self.desde) >= VIGENCIA
    }

    /// El paso `paso` de esta orden: qué se teclea y si sigue.
    pub fn paso(&mut self, paso: &str) -> Avance {
        match (self.fase, paso) {
            (_, "fin") => Avance::Cerrar,
            (Fase::Preparando, "salir") if self.salidas < SALIDAS => {
                self.salidas += 1;
                Avance::Teclear(TECLA_SALIR.into())
            }
            // Cada `modo` va detrás de su `salir`.
            (Fase::Preparando, "modo") if self.modos < RONDAS_MODO && self.modos < self.salidas => {
                self.modos += 1;
                Avance::Teclear(TECLA_MODO.into())
            }
            (Fase::Preparando, "texto") if self.modos > 0 => match comando_valido(&self.comando) {
                Ok(()) => {
                    self.fase = Fase::Escrito;
                    Avance::Teclear(self.comando.clone())
                }
                Err(_) => Avance::Cerrar,
            },
            (Fase::Escrito, "enter") => {
                self.fase = Fase::Enviado;
                Avance::Teclear(TECLA_ENTER.into())
            }
            (Fase::Escrito | Fase::Enviado, "salir") => Avance::TeclearYCerrar(TECLA_SALIR.into()),
            _ => Avance::Cerrar,
        }
    }
}

/// Retroceso: saca del modo `!` un prompt vacío (en uno normal vacío no hace nada).
const TECLA_SALIR: &str = "\u{7f}";
/// `!`: en un prompt vacío entra al modo.
const TECLA_MODO: &str = "!";
const TECLA_ENTER: &str = "\r";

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

    fn orden(comando: &str) -> OrdenBash {
        OrdenBash::nueva("b1".into(), comando.into(), Instant::now())
    }

    fn t(s: &str) -> Avance {
        Avance::Teclear(s.into())
    }

    #[test]
    fn la_secuencia_del_adaptador() {
        // Una ronda: salir, modo, texto, enter, fin.
        let mut o = orden("git status");
        assert_eq!(o.paso("salir"), t("\u{7f}"));
        assert_eq!(o.paso("modo"), t("!"));
        assert_eq!(o.paso("texto"), t("git status"));
        assert_eq!(o.paso("enter"), t("\r"));
        assert_eq!(o.paso("fin"), Avance::Cerrar);
        // Dos rondas y después el comando.
        let mut o = orden("ls");
        for p in ["salir", "modo", "salir", "modo"] {
            assert!(matches!(o.paso(p), Avance::Teclear(_)), "{p}");
        }
        assert_eq!(o.paso("texto"), t("ls"));
        assert_eq!(o.paso("enter"), t("\r"));
        // La limpieza tras un intento que no llegó a correr.
        let mut o = orden("ls");
        o.paso("salir");
        o.paso("modo");
        o.paso("texto");
        assert_eq!(o.paso("salir"), Avance::TeclearYCerrar("\u{7f}".into()));
        let mut o = orden("ls");
        for p in ["salir", "modo", "salir", "modo"] {
            o.paso(p);
        }
        assert_eq!(o.paso("salir"), t("\u{7f}"), "la limpieza tras dos rondas sin entrar al modo");
    }

    #[test]
    fn fuera_de_la_secuencia_se_descarta() {
        // Enter dos veces: el segundo cierra sin teclear.
        let mut o = orden("ls");
        for p in ["salir", "modo", "texto"] {
            o.paso(p);
        }
        assert_eq!(o.paso("enter"), t("\r"));
        assert_eq!(o.paso("enter"), Avance::Cerrar);
        // Enter sin el comando escrito.
        assert_eq!(orden("ls").paso("enter"), Avance::Cerrar);
        let mut o = orden("ls");
        o.paso("salir");
        o.paso("modo");
        assert_eq!(o.paso("enter"), Avance::Cerrar);
        // El comando sin haber entrado al modo, o dos veces.
        assert_eq!(orden("ls").paso("texto"), Avance::Cerrar);
        let mut o = orden("ls");
        o.paso("salir");
        o.paso("modo");
        o.paso("texto");
        assert_eq!(o.paso("texto"), Avance::Cerrar);
        // `modo` sin su `salir`, o una tercera ronda.
        assert_eq!(orden("ls").paso("modo"), Avance::Cerrar);
        let mut o = orden("ls");
        for p in ["salir", "modo", "salir", "modo", "salir"] {
            o.paso(p);
        }
        assert_eq!(o.paso("modo"), Avance::Cerrar);
        let mut o = orden("ls");
        for _ in 0..3 {
            o.paso("salir");
        }
        assert_eq!(o.paso("salir"), Avance::Cerrar);
        // Pasos desconocidos, y un comando que no se puede teclear.
        assert_eq!(orden("ls").paso("otro"), Avance::Cerrar);
        let mut o = orden("ls\nrm x");
        o.paso("salir");
        o.paso("modo");
        assert_eq!(o.paso("texto"), Avance::Cerrar);
    }

    #[test]
    fn la_orden_vence() {
        let ahora = Instant::now();
        let o = OrdenBash::nueva("b".into(), "ls".into(), ahora);
        assert!(!o.vencida(ahora + Duration::from_secs(29)));
        assert!(o.vencida(ahora + VIGENCIA));
    }
}
