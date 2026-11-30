/**
 * La tabla de herramientas de Claude Code (`FUN-XL-06`): cómo se describe cada
 * una en el protocolo de Mycelium. La leen el mod (`pasos.js`, en vivo) y Rust
 * (`src-tauri/src/panel_claude/proyectos.rs`, las sesiones anteriores y la
 * vista de un subagente, con `include_str!` y `serde`), para que el mismo paso
 * se vea igual en los dos lados.
 *
 * - `clase`: el nodo y el verbo del rastro (`ClasePaso` de `protocolo.ts`).
 * - `objeto`: las claves de la entrada que dicen sobre qué actúa, en orden (la
 *   primera que traiga un texto). Sin `objeto`, el paso no nombra ninguno.
 * - `ruta`: el objeto es una ruta, y se muestra relativa al vault («.» si es él).
 * - Una herramienta que no está es de clase «otro» y sin objeto; una
 *   `mcp__servidor__herramienta` es «mcp», con objeto «servidor · herramienta».
 * - `topes` (bytes de UTF-16, como `String.length`): `salida` es la de un paso
 *   (los dos lados); `texto_entrada` y `texto_permiso`, los de cada texto de la
 *   entrada en vivo.
 *
 * Es un módulo `.js` y no un `.json` porque un mod de Claude Code solo carga
 * módulos (ni `.json` ni `node:fs`). Lo que sigue a `export default` es **JSON
 * estricto** (comillas dobles, sin comentarios ni comas finales): Rust lo lee
 * tal cual, y un test lo comprueba.
 */
export default {
  "topes": {"salida": 8192, "texto_entrada": 2048, "texto_permiso": 16384},
  "herramientas": {
    "Read": {"clase": "leer", "objeto": ["file_path"], "ruta": true},
    "LS": {"clase": "leer", "objeto": ["path"], "ruta": true},
    "NotebookRead": {"clase": "leer", "objeto": ["file_path"], "ruta": true},
    "Glob": {"clase": "buscar", "objeto": ["pattern"]},
    "Grep": {"clase": "buscar", "objeto": ["pattern"]},
    "ToolSearch": {"clase": "buscar"},
    "Edit": {"clase": "editar", "objeto": ["file_path"], "ruta": true},
    "MultiEdit": {"clase": "editar", "objeto": ["file_path"], "ruta": true},
    "NotebookEdit": {"clase": "editar", "objeto": ["notebook_path", "file_path"], "ruta": true},
    "Write": {"clase": "escribir", "objeto": ["file_path"], "ruta": true},
    "Bash": {"clase": "ejecutar", "objeto": ["command"]},
    "PowerShell": {"clase": "ejecutar", "objeto": ["command"]},
    "BashOutput": {"clase": "ejecutar"},
    "KillShell": {"clase": "ejecutar"},
    "KillBash": {"clase": "ejecutar"},
    "Monitor": {"clase": "ejecutar"},
    "WebFetch": {"clase": "web", "objeto": ["url"]},
    "WebSearch": {"clase": "web", "objeto": ["query"]},
    "TodoWrite": {"clase": "plan"},
    "TaskCreate": {"clase": "plan", "objeto": ["subject"]},
    "TaskUpdate": {"clase": "plan"},
    "TaskList": {"clase": "plan"},
    "TaskGet": {"clase": "plan"},
    "Task": {"clase": "agente", "objeto": ["description"]},
    "Agent": {"clase": "agente", "objeto": ["description"]},
    "Skill": {"clase": "otro", "objeto": ["skill", "command"]}
  }
};
