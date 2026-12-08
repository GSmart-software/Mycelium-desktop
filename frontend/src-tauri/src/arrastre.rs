//! La ventana que no se dejaba arrastrar desde la barra superior (`DEF-243`).
//!
//! La barra superior es de la página, así que el arrastre lo pide la página
//! (`start_dragging`) y lo hace `tao`: enciende una marca (`dragging`) y le manda a
//! la ventana un `WM_NCLBUTTONDOWN`, con el que Windows entra en su bucle de mover.
//! La marca se apaga con `WM_EXITSIZEMOVE`, al salir de ese bucle, y desde la 0.37
//! `tao` **ignora cualquier arrastre mientras está encendida**.
//!
//! Pero si el mensaje llega con el botón ya soltado —un clic rápido en la barra—,
//! Windows no entra en el bucle y `WM_EXITSIZEMOVE` no llega nunca: la marca queda
//! encendida y la ventana no se vuelve a arrastrar hasta que algo la mande, como
//! cambiar el tamaño por el borde.
//!
//! El arreglo: cuando la ventana termina de atender un `WM_NCLBUTTONDOWN` (todo el
//! movimiento pasa ahí adentro) sin que haya llegado `WM_EXITSIZEMOVE`, se lo manda
//! Mycelium. Sin marca encendida, `tao` no hace nada con él. Cuando `tao` lo
//! corrija, este módulo sobra. Solo Windows.

use tauri::plugin::TauriPlugin;
use tauri::Runtime;

#[cfg(windows)]
mod win {
    use std::cell::Cell;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::{IsWindow, SendMessageW, WM_EXITSIZEMOVE, WM_NCDESTROY, WM_NCLBUTTONDOWN};

    /// Lo que identifica a esta subclase entre las de la misma ventana («MYCE»).
    const ID: usize = 0x4D59_4345;

    thread_local! {
        /// Si llegó un `WM_EXITSIZEMOVE` desde el último `WM_NCLBUTTONDOWN`.
        /// Las ventanas viven todas en el hilo principal y solo una se mueve a la vez.
        static SALIO: Cell<bool> = const { Cell::new(false) };
    }

    unsafe extern "system" fn procedimiento(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM, _id: usize, _datos: usize) -> LRESULT {
        match msg {
            WM_NCLBUTTONDOWN => {
                SALIO.set(false);
                let r = unsafe { DefSubclassProc(hwnd, msg, w, l) };
                if !SALIO.get() && unsafe { IsWindow(Some(hwnd)) }.as_bool() {
                    unsafe { SendMessageW(hwnd, WM_EXITSIZEMOVE, None, None) };
                }
                return r;
            }
            WM_EXITSIZEMOVE => SALIO.set(true),
            WM_NCDESTROY => {
                let _ = unsafe { RemoveWindowSubclass(hwnd, Some(procedimiento), ID) };
            }
            _ => {}
        }
        unsafe { DefSubclassProc(hwnd, msg, w, l) }
    }

    /// Se llama desde el hilo de la ventana. Repetirlo no hace nada.
    pub fn instalar(hwnd: isize) {
        // SAFETY: `hwnd` es una ventana de este proceso y este es su hilo; el
        // procedimiento se quita al destruirla.
        if !unsafe { SetWindowSubclass(HWND(hwnd as *mut _), Some(procedimiento), ID, 0) }.as_bool() {
            log::warn!("[arrastre] no se pudo vigilar la ventana");
        }
    }
}

/// Lo instala en cada ventana, al crearse.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("arrastre")
        .on_webview_ready(|webview| {
            #[cfg(windows)]
            {
                let ventana = webview.window();
                let Ok(hwnd) = ventana.hwnd() else { return };
                let hwnd = hwnd.0 as isize;
                let _ = ventana.run_on_main_thread(move || win::instalar(hwnd));
            }
            #[cfg(not(windows))]
            let _ = webview;
        })
        .build()
}
