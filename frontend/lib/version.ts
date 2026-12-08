/**
 * Versión del sistema, mostrada en Configuración. Se mantiene en sincronía con
 * `package.json` (y, en desktop, con `src-tauri/tauri.conf.json` y `Cargo.toml`).
 *
 * - `1.0.0` — primera versión final consolidada (misma en web y desktop).
 * - `1.1.0` — solo desktop: terminal integrada, framework de IA del vault,
 *   `.mycignore`, reordenar reglas del grafo, devtools en producción y
 *   optimización del dibujo del grafo. La línea **web** sigue en `1.0.0`: las dos
 *   pueden divergir (ver `docs/decisiones/`).
 * - `1.1.1` — solo desktop: rendimiento de la apertura del vault (`FUN-M-12`).
 *   El default de `.mycignore` cubre `node_modules/`, `target/`, `dist/` y `out/`;
 *   los metadatos viajan sin el contenido; las carpetas se upsertan solo si son
 *   nuevas; WAL en el índice; y el indexado muestra su avance. **Patch**: no hay
 *   funcionalidad nueva — lo mismo, más rápido y mejor comunicado.
 * - `1.1.5` — solo desktop: navegación por pestaña. **Cuatro patches**, uno por
 *   corrección: `DEF-039` (el scroll se conserva al volver a una pestaña),
 *   `DEF-040` (cada pestaña lleva su propio historial, con botones de atrás y
 *   adelante), `DEF-041` (endurecido el reemplazo de la pestaña de
 *   previsualización) y hacer visibles con botones las flechas de historial que
 *   antes solo existían en los botones auxiliares del ratón. Ninguna suma minor:
 *   no hay capacidad nueva, se corrige y se muestra lo que ya existía.
 * - `1.2.0` — solo desktop: **metadatos YAML** (`FUN-M-04`). El frontmatter deja
 *   de ser texto y pasa a ser propiedades: tarjeta en lectura y en la vista en
 *   vivo, pestaña PROPIEDADES en el panel de la nota, tabla `propiedades` en el
 *   índice y filtro `clave:valor` en el buscador. **Minor** (una funcionalidad,
 *   un minor; el patch vuelve a 0): el usuario puede hacer algo que antes no
 *   podía — dar atributos a sus notas y consultarlos.
 * - `1.3.0` — solo desktop: **Esporas** (`FUN-M-03`), las plantillas de notas.
 *   Las notas de una carpeta configurable son moldes: se usan de tres formas
 *   (panel del rail, "Insertar Espora" en el editor y submenú del clic derecho
 *   de una carpeta) y sustituyen `{{titulo}}`, `{{fecha}}`, `{{hora}}` y
 *   `{{fecha:FORMATO}}`. **Minor** (una funcionalidad, un minor; el patch vuelve
 *   a 0): el usuario puede hacer algo que antes no podía — crear notas ya con su
 *   estructura, en vez de rehacerla cada vez.
 * - `1.4.0` — solo desktop: **autoactualización** (`FUN-L-14`) y **selección de
 *   versión** (`FUN-M-16`). Mycelium comprueba una vez al día si hay una versión
 *   nueva, muestra qué trae (el changelog renderizado con su propio motor de
 *   Markdown) y ofrece instalarla; nunca obliga y nunca bloquea. En modo
 *   avanzado —siete clics en este mismo número, en el pie de Configuración— se
 *   puede además instalar cualquier versión publicada, incluida una anterior.
 *   **Minor**: un release, un incremento, y el salto lo decide el cambio más
 *   significativo, no cuántos entran (las dos funcionalidades suman UN minor).
 *   El usuario puede hacer algo que antes no podía — enterarse de que hay una
 *   versión nueva e instalarla desde la app, sin que se lo digan.
 *
 * - `1.5.0` — solo desktop: **ancho de tabulación configurable** (`FUN-S-02`).
 *   Sube minor y no patch porque el usuario puede hacer algo que antes no podía:
 *   elegir cuánto vale una tabulación. Es también la **primera versión publicada
 *   con `npm run publicar`** y la que cierra el circuito de `FUN-L-14`, al ser la
 *   primera que una instalación previa puede detectar y aplicar sola.
 * - `1.6.0` — solo desktop: **tres superficies nuevas para mirar el vault**. Las
 *   **bases** (`FUN-L-03`), archivos `.base` que agregan notas por sus propiedades
 *   en una tabla filtrable; el **canvas** (`FUN-L-18`), archivos `.canvas` con
 *   notas y textos dispuestos en el espacio y unidos por flechas; y la pantalla de
 *   **referencias del vault** (`FUN-L-17`, sobre el núcleo de `FUN-M-17`), que
 *   encuentra las referencias sin estructura de un proyecto adoptado y las
 *   convierte en enlaces. Las tres adoptan un formato de Obsidian, por el mismo
 *   motivo de siempre: que el vault siga siendo intercambiable.
 *
 *   **Minor, y uno solo**: el tamaño lo decide el cambio más significativo, no
 *   cuántos hay. Absorbe además las correcciones que se quedaron sin publicar
 *   (`DEF-046` la papelera, `DEF-049`/`DEF-050` la tabulación, `DEF-051` las
 *   confirmaciones), así que la `1.5.1` prevista ya no existe.
 * - `1.6.1` — solo desktop: **varios vaults abiertos a la vez, uno por ventana**
 *   (`FUN-L-16`), más la tanda de correcciones que vino con ella (`DEF-042`,
 *   `DEF-044`, `DEF-047`, `DEF-048`, `DEF-052`, `DEF-053`, `DEF-054`).
 *
 *   **Sería minor por la regla** —es capacidad nueva— pero el usuario decidió
 *   mantener `1.6.x`. Queda anotado para que no parezca un descuido ni siente
 *   precedente: la regla de `docs/decisiones/Versionado del sistema.md` sigue
 *   siendo la de siempre.
 *
 * - `1.7.0` — **trece funcionalidades en una tanda**, elegidas por el usuario.
 *   Las tablas `.base` dejan de ser de mirar y pasan a ser de trabajar
 *   (`FUN-M-27` negar y agrupar filtros, `FUN-S-16` buscador de campos,
 *   `FUN-S-15` ordenar por columna, `FUN-S-14` buscar dentro, `FUN-M-25` ancho
 *   de columna); las preferencias dejan de ser solo del usuario y pasan a poder
 *   ser **del vault** (`FUN-M-28` números de línea, `FUN-M-21` nombres del
 *   grafo, `FUN-M-29` el porte a web); las pestañas ganan marcas (`FUN-S-11`
 *   ícono del tipo, `FUN-S-12` color por consola); el código del vault se ve
 *   **coloreado** (`FUN-S-09`); la búsqueda deja elegir dónde busca y agrupa por
 *   carpeta (`FUN-M-20`, con las guías de indentación de `FUN-S-17`); y el
 *   **título renombra el archivo** (`FUN-M-24`).
 *
 *   **Minor, y uno solo**: el tamaño lo decide el cambio más significativo, no
 *   cuántos entran. Absorbe además `DEF-080`, `DEF-081` y `DEF-084` —este
 *   último salió de implementar `FUN-M-24`—, así que no hay patch aparte.
 *
 * - `2.0.0` — **el rediseño de la interfaz** (el experimento de impeccable,
 *   integrado el 2026-09-21): marco de ventana propio, atmósferas, la barra
 *   superior como paleta, configuración en una ventana con categorías, borrar con
 *   deshacer y la interfaz entera usable con teclado. Más las correcciones que
 *   llegaron después de la `1.7.0` (`DEF-085` a `DEF-098`, salvo `DEF-089`).
 *
 *   **Major por decisión del usuario**, no por la regla: por dentro no es una
 *   rearquitectura —el vault y los formatos son los mismos—, pero cambia TODA la
 *   interfaz a la vez y quien actualiza no encuentra las cosas donde estaban. Es
 *   la tercera vez que el dígito lo elige el usuario (antes, `1.6.1` y `1.6.2`).
 *   Ver `docs/estado/Version 2.0.0.md`.
 *
 * - `2.1.0` — **draw.io como tipo de archivo del vault** (`FUN-L-20`), con su
 *   webapp empaquetada para que funcione sin conexión: por eso el instalador
 *   pasa de 10,2 a 40,3 MB. Con ella entran dos cosas que salieron de probarla
 *   —los enlaces web abren el navegador (`FUN-S-20`, que corrige el `DEF-101`:
 *   un clic se llevaba la ventana entera) y el reproductor de YouTube dentro de
 *   la nota (`FUN-S-21`)— más `DEF-099` y `DEF-100`, que hacen que las consolas
 *   sean de cada vault.
 *
 *   **Minor, y uno solo**: hay capacidad nueva y eso manda; las correcciones
 *   viajan absorbidas. Ver `docs/estado/Version 2.1.0.md`.
 *
 * - `2.2.0` — **el calendario con recordatorios** (`FUN-L-22`: avisan en la app y
 *   en Windows, viven en el vault y no son archivos), **el corrector ortográfico
 *   con motor propio** (`FUN-L-12`: spellbook en WebAssembly, diccionarios que se
 *   descargan de R2, diccionario del vault y de Mycelium) y **abrir otro vault
 *   desde la barra superior** (`FUN-S-24`). El grafo se reconstruye para vaults
 *   grandes (`FUN-L-25`, cierra `DEF-109`); las disposiciones (`FUN-L-23`)
 *   entraron y se **retiraron el 2026-09-27** sin publicarse. Absorbe los
 *   arreglos del índice del incidente de un vault de 11.780 notas (`DEF-105` a
 *   `DEF-108`), las tandas de rendimiento y limpieza (`FUN-M-38` a `FUN-M-40`,
 *   `FUN-L-24`) y las correcciones `DEF-089`, `DEF-102` a `DEF-104` y `DEF-110`
 *   a `DEF-117`.
 *
 *   **Minor, y uno solo** para tres funcionalidades: el salto lo decide el
 *   cambio más significativo, no cuántos hay. Ver `docs/estado/Version 2.2.0.md`.
 *
 * - `2.3.0` — **la IA trabaja con Mycelium**: el MCP de control (`FUN-L-09`:
 *   12 herramientas por un named pipe por vault, interruptor apagado por
 *   defecto, registro de actividad con Deshacer) y las skills por herramienta
 *   (`FUN-L-26`, framework de IA `1.7.0`), con la recarga desde disco y el
 *   encuadre al abrir de lienzos, diagramas y dibujos. Absorbe `FUN-S-04`,
 *   `FUN-S-13` y `DEF-118` a `DEF-122` y `DEF-124`; la `2.2.1` que se había
 *   anotado para `DEF-118` nunca salió.
 *
 *   **Minor, y uno solo**: hay capacidad nueva y eso manda. Ver
 *   `docs/estado/Version 2.3.0.md`.
 *
 * - `2.4.0` — **los archivos del vault**: el explorador sigue al disco al
 *   instante y el índice se actualiza solo en lo tocado (`FUN-M-42`, que
 *   completa `FUN-M-14`), soltar cualquier archivo o carpeta desde el SO
 *   (`FUN-S-26`), un menú para los archivos que no son notas (`FUN-S-27`) e
 *   íconos en los menús (`FUN-S-28`). Además, los estados de tarea
 *   (`FUN-S-01`, framework de IA `1.8.0`), el `.mycignore` en una pestaña
 *   (`FUN-S-25`) y el color propio en el título del callout (`FUN-S-06`).
 *   Absorbe `DEF-125` a `DEF-129`. Primera versión con instaladores de
 *   Windows, macOS y Linux compilados en CI (`FUN-L-28`).
 *
 *   **Minor, y uno solo**: hay capacidad nueva y eso manda. Ver
 *   `docs/estado/Version 2.4.0.md`.
 *
 * - `2.5.0` — **la ayuda y la apariencia**: la ayuda integrada con F1
 *   (`FUN-L-27`), la atmósfera Aurora (`FUN-M-54`), Geist Sans a 14px como
 *   letra por defecto, una Configuración más liviana (`FUN-M-41`), los enlaces
 *   a encabezados (`DEF-141`), deshacer en el lienzo (`DEF-137`), cinco
 *   arreglos de búsqueda y las negaciones del `.mycignore` (`FUN-S-30`).
 *   Framework de IA `2.1.0` (`FUN-L-29`). Absorbe `DEF-130` a `DEF-154`.
 *
 *   **Minor, y uno solo**: hay capacidad nueva y eso manda. Ver
 *   `docs/estado/Version 2.5.0.md`.
 *
 * - `2.6.0` — **los temas nuevos y la seguridad**: los temas Amethystina y
 *   Amanita (`FUN-M-55`, `FUN-M-56`), la consola estilada (`FUN-M-57`), la
 *   CSP de la webview, las herramientas
 *   de desarrollo por vault, el actualizador que no baja de versión, las
 *   dependencias parcheadas y los avisos de licencias de terceros. Absorbe los
 *   arreglos de la primera auditoría de seguridad, `DEF-158` y `DEF-170`.
 *
 *   **Minor, y uno solo**: dos temas nuevos y un interruptor nuevo. Ver
 *   `docs/estado/Version 2.6.0.md`.
 *
 * - `2.7.0` — **la salud del vault como tablero y una app más liviana**: el
 *   tablero de salud con su pestaña y el informe como nota (`FUN-L-32`), la
 *   línea de IA sobre el vault (`FUN-L-30`, `FUN-L-31`, `FUN-M-44` a `FUN-M-47`,
 *   `FUN-M-15`, `FUN-S-10`; framework de IA `2.4.0`), las `FUN-S` del
 *   2026-10-31, la aurora y el micelio por separado (`FUN-S-37`), la auditoría
 *   de eficiencia (`DEF-174`, `FUN-M-58`), `DEF-167`, `DEF-168`, `DEF-172`,
 *   `DEF-173`, `DEF-177` y los textos en español neutro.
 *
 *   **Minor, y uno solo**: hay capacidad nueva y eso manda. Ver
 *   `docs/estado/Version 2.7.0.md`.
 * - `2.8.0` — **la Bandeja y Mycelium entero con el teclado**: la Bandeja del
 *   vault y la personal con la captura rápida, también desde cualquier programa
 *   (`FUN-L-33`, framework de IA `2.5.0`); el manejo completo con el teclado y
 *   las macros (`FUN-XL-04`, absorbe `FUN-L-01`): catálogo de comandos, atajos
 *   configurables, niveles con Ctrl+flechas, Enter y Alt o Esc, grupos, pistas
 *   F10 por sección, saltar tecleando; `DEF-179` y `DEF-180`.
 *
 *   **Minor, y uno solo**: hay capacidad nueva. Ver `docs/estado/Version 2.8.0.md`.
 * - `2.9.0` — **recordatorios personales y pulido**: los recordatorios que
 *   aparecen en todos los vaults (`FUN-M-60`), bloquear un lienzo (`FUN-S-39`),
 *   el pellizco en una imagen (`FUN-S-41`), el aviso al exportar (`FUN-M-22`),
 *   la salud sin carpetas ocultas (`FUN-S-38`), paneles y bandejas para la IA
 *   (`FUN-M-59`, `FUN-S-40`; framework de IA `2.6.0`) y `DEF-181` a `DEF-186`.
 *   Absorbió la `2.8.1` (`DEF-181`), que se preparó y nunca se publicó.
 *
 *   **Minor**: los recordatorios personales son un concepto nuevo, con riesgo
 *   de fondo (almacenamiento fuera del vault y coordinación entre ventanas).
 *   Ver `docs/estado/Version 2.9.0.md`.
 * - `2.9.1` — **el touchpad, el lienzo grande y la consola**: el pellizco del
 *   touchpad, que en la `2.9.0` no llegaba a la página (`DEF-187`); el lienzo
 *   grande con nivel de detalle (`DEF-183`, segunda parte); Shift+Enter y
 *   soltar archivos en la consola (`FUN-S-42`, `FUN-S-43`).
 *
 *   **Patch**: correcciones y dos ajustes de algo que ya existe (la consola).
 *   Ver `docs/estado/Version 2.9.1.md`.
 * - `2.10.0` — **el panel de Claude Code** (`FUN-XL-06`): una pestaña para trabajar
 *   con Claude Code dentro de Mycelium, con conversación, permisos, tablero de la
 *   sesión, decisiones pendientes, los mods del usuario y el modo `!`; la búsqueda
 *   encuentra por nombre los archivos que no son notas (`FUN-S-47`); y mejoras de
 *   seguridad (`DEF-189` a `DEF-214`).
 *
 *   **Minor**: una capacidad nueva que el usuario cuenta como novedad; no rompe nada
 *   de lo que existe, así que no es major. Ver `docs/estado/Version 2.10.0.md`.
 *
 * - `2.10.1` — **ajustes del panel de Claude y del grafo**: las sesiones anteriores de la
 *   terminal se abren con su conversación y se retoman (`DEF-215`); pegar una imagen o
 *   archivos con Ctrl+V en la consola y en el panel (`FUN-S-48`); los avisos a la
 *   derecha (`DEF-218`); los archivos de «Actividad de la IA» se abren con un clic
 *   (`DEF-219`); los colores del grafo sin trabarse al escribir (`DEF-217`); las
 *   aristas atenuadas de lejos (`DEF-220`); el tablero (`DEF-216`); Next 16.4.6 y
 *   dependencias sin avisos.
 *
 *   **Patch**: corrige y completa lo que ya existe (pegar completa lo de soltar
 *   archivos). Ver `docs/estado/Version 2.10.1.md`.
 *
 * - `2.10.2` — **el panel de Claude, liviano**: de un núcleo entero a ~4 ms por lote con
 *   sesiones largas (`DEF-221`); subagentes y cola en el chat (`DEF-222`, `DEF-224`); el aviso
 *   interno ya no es un mensaje del usuario (`DEF-223`); el nombre de la sesión es el de Claude
 *   Code (`DEF-225`, `DEF-226`); la barra de consumo (`DEF-227`); draw.io, consolas ocultas,
 *   `.claude/worktrees` y la captura rápida; limpieza tras las auditorías; Tauri 2.12 y
 *   dependencias.
 *
 *   **Patch**: corrige y optimiza lo que existe. Ver `docs/estado/Version 2.10.2.md`.
 *
 * - `2.11.0` — **seguir el trabajo con IA** en el panel de Claude: «Para comprobar» y «En
 *   curso» en el tablero, con el tablero de vuelta al compactar (`FUN-M-62`, `FUN-M-63`); qué
 *   espera cada sesión y las tareas en segundo plano (`FUN-M-64`); el modo de permisos desde la
 *   cabecera (`FUN-S-52`); las preguntas y los planes en el panel (`DEF-229`); el complemento por
 *   versión y la reconexión al recargarlo (`DEF-232`, `DEF-233`); y `DEF-228` a `DEF-236`.
 *
 *   **Minor**: capacidades nuevas. Ver `docs/estado/Version 2.11.0.md`.
 *
 * - `2.11.1` — **ajustes del panel de Claude**: crear una sesión por su nombre (`FUN-S-53`),
 *   mencionar notas con espacios (`DEF-241`), arrastrar archivos de fuera (`FUN-S-54`), la IA
 *   quita lo suyo del tablero (`DEF-242`; framework de IA `2.9.1`), `DEF-237` a `DEF-240`, la
 *   ventana que no se dejaba arrastrar (`DEF-243`), el modo claro rehecho (`DEF-244`, `DEF-245`) y
 *   los separadores entre paneles (`FUN-S-55`) y mover
 *   archivos que no son notas (`FUN-S-56`, `DEF-247`).
 *
 *   **Patch**: corrige y completa lo que existe. Ver `docs/estado/Version 2.11.1.md`.
 *
 * OJO: `FRAMEWORK_IA_VERSION` (`lib/ia/versionFramework.ts`) versiona las instrucciones
 * que se generan en el vault y es INDEPENDIENTE de esta versión. La deuda que
 * anotaba esta nota desde la 1.6.0 —la IA no conocía los `.base` ni los
 * `.canvas`— se saldó con la **1.5.0 del framework**. Con la `2.1.0` el
 * framework va por **1.6.0**: la IA tiene que saber que existe `.drawio` y que
 * no se edita a mano. Con la `2.3.0` va por **1.7.0**: una skill por
 * herramienta y el MCP de control.
 */
export const APP_VERSION = "2.11.1";
