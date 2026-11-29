//! El **árbol de procesos** de una sesión del panel (`FUN-XL-06`).
//!
//! Terminar `claude.exe` no alcanza: lo que Claude Code lanzó (los servidores
//! MCP, los hooks, un `npm run dev` que dejó corriendo con Bash) sigue vivo como
//! huérfano. Se midió el 2026-11-28: al cerrar el vault moría `claude.exe` pero
//! quedaba un nieto, y si Mycelium se cerraba de golpe no corría ninguna limpieza.
//!
//! - **Windows**: cada sesión va en un *Job Object* con
//!   `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. Los hijos heredan el job; al cerrarse su
//!   handle (al terminar la sesión, o porque Mycelium murió: el sistema cierra los
//!   handles del proceso) Windows mata el árbol entero.
//! - **macOS y Linux**: `portable-pty` lanza el proceso como líder de una sesión
//!   nueva (`setsid`), así que su grupo es el árbol: se mata con `kill -<pgid>`.

/// El árbol de una sesión. Al soltarlo (`Drop`), en Windows muere todo lo que
/// quede adentro.
pub struct Arbol {
    #[cfg(windows)]
    job: windows::Win32::Foundation::HANDLE,
    #[cfg(not(windows))]
    pid: u32,
}

// El HANDLE de un job es un número que el sistema resuelve; se usa desde
// cualquier hilo.
#[cfg(windows)]
unsafe impl Send for Arbol {}
#[cfg(windows)]
unsafe impl Sync for Arbol {}

impl Arbol {
    /// Pone el proceso `pid` (y todo lo que lance después) en un árbol propio.
    /// `None` si el sistema no lo permite: la sesión sigue igual, solo sin esta
    /// red de seguridad.
    #[cfg(windows)]
    pub fn de(pid: u32) -> Option<Self> {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::JobObjects::{
            AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        use windows::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};
        unsafe {
            let job = CreateJobObjectW(None, windows::core::PCWSTR::null()).ok()?;
            let arbol = Arbol { job };
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .ok()?;
            let proceso = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid).ok()?;
            let asignado = AssignProcessToJobObject(job, proceso);
            let _ = CloseHandle(proceso);
            asignado.ok()?;
            Some(arbol)
        }
    }

    #[cfg(not(windows))]
    pub fn de(pid: u32) -> Option<Self> {
        Some(Arbol { pid })
    }

    /// Mata el árbol entero, ya.
    pub fn matar(&self) {
        #[cfg(windows)]
        unsafe {
            let _ = windows::Win32::System::JobObjects::TerminateJobObject(self.job, 1);
        }
        #[cfg(not(windows))]
        {
            let _ = std::process::Command::new("kill").args(["-KILL", &format!("-{}", self.pid)]).status();
        }
    }
}

impl Drop for Arbol {
    fn drop(&mut self) {
        // Windows: cerrar el último handle del job mata lo que quede adentro
        // (`KILL_ON_JOB_CLOSE`). En los demás, lo que sobreviva al líder se mata
        // a mano.
        #[cfg(windows)]
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.job);
        }
        #[cfg(not(windows))]
        self.matar();
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::Arbol;

    /// Un proceso con un hijo dentro del árbol: matar el árbol mata a los dos.
    #[test]
    fn matar_el_arbol_mata_a_los_nietos() {
        use std::os::windows::process::CommandExt;
        // cmd lanza un ping largo (el nieto) y espera.
        let mut padre = std::process::Command::new("cmd")
            .args(["/c", "ping -n 30 127.0.0.1 > nul"])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .spawn()
            .unwrap();
        let arbol = Arbol::de(padre.id()).expect("el job se crea");
        std::thread::sleep(std::time::Duration::from_millis(500));
        let antes = cuantos_ping();
        assert!(antes >= 1, "el nieto arrancó");
        drop(arbol); // como si Mycelium soltara la sesión
        let _ = padre.wait();
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert!(cuantos_ping() < antes, "el nieto murió con el árbol");
    }

    fn cuantos_ping() -> usize {
        let s = std::process::Command::new("tasklist").args(["/fi", "imagename eq PING.EXE", "/fo", "csv", "/nh"]).output().unwrap();
        String::from_utf8_lossy(&s.stdout).lines().filter(|l| l.to_lowercase().contains("ping.exe")).count()
    }
}
