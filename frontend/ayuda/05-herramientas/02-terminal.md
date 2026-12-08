---
titulo: Terminal
tema: Herramientas
solo: desktop
sinonimos: [consola, shell, powershell, bash, línea de comandos, git, consola estilada, efectos, crt, arrastrar, soltar, ruta de un archivo, pegar, pegar imagen, captura de pantalla, ctrl+v, portapapeles]
---

La **terminal** es una consola de tu sistema dentro de Mycelium: la misma shell que abrirías
afuera (PowerShell, cmd, Git Bash, WSL, bash, zsh…), con sus colores y sus programas
interactivos, en una pestaña más del área de trabajo.

## Para qué sirve

Para trabajar sobre la carpeta del vault sin salir de la app: usar git, correr un script o
una herramienta de línea de comandos, como un asistente de IA que lee y escribe tus notas.

## Cómo se usa

1. Abre el panel **Consolas** desde su botón en el rail y toca **Nueva terminal**. Arranca
   con la shell por defecto en la carpeta del vault. Con la flecha de al lado (o con clic
   derecho en el botón) eliges otra shell.
2. Para abrirla en una carpeta concreta, clic derecho en la carpeta del explorador →
   **Abrir terminal aquí**. También está **Nueva consola** en la paleta (**Ctrl+P**).
3. La pestaña se mueve, se divide y se ancla como cualquier otra, y puedes tener varias
   consolas a la vez.

**Shift+Enter** escribe un salto de línea sin enviar, como en Windows Terminal: sirve, por
ejemplo, para escribir un mensaje de varias líneas a un asistente de IA de consola.

Cerrar la pestaña **no** termina la consola: sigue corriendo y vuelve a abrirse desde el
panel. Para terminarla, **Finalizar** en el panel. Ahí también la renombras y le das un
color, que marca su pestaña.

## Soltar un archivo para escribir su ruta

Arrastra un archivo o una carpeta sobre la consola y suéltalo: se escribe su **ruta
completa**, como en Windows Terminal. Sirve, por ejemplo, para pasarle una imagen a un
asistente de IA sin copiar la ruta a mano.

- Vale desde el **explorador de tu sistema** (el Explorador de Windows, el escritorio) y desde
  Mycelium: una nota, una carpeta o un archivo del **explorador del vault**, o una
  **pestaña** del área de trabajo.
- Si la ruta tiene espacios o símbolos, va entre comillas. Con varios archivos, las rutas
  quedan separadas por un espacio.
- **No se ejecuta nada**: la ruta queda escrita y sigues escribiendo el comando.
- Mientras arrastras algo que se puede soltar, la consola muestra «Soltar para escribir la
  ruta». Sobre los bordes de la pestaña, una nota o una pestaña siguen dividiendo el panel,
  como siempre.

> [!info] Desde fuera de la app, solo en Windows
> En macOS y Linux, soltar un archivo que viene de fuera de Mycelium no escribe nada. Lo que
> arrastras desde el explorador del vault funciona igual en todos los sistemas.

## Pegar una imagen o un archivo con Ctrl+V

Con una **imagen** en el portapapeles —una captura con **Win+Shift+S** o **Impr Pant**, una
imagen copiada de Paint o del navegador—, **Ctrl+V** en la consola escribe la ruta de un archivo
con esa imagen, igual que si lo soltaras. Con **archivos copiados** en el Explorador de Windows,
escribe sus rutas. El texto se sigue pegando como siempre.

- Si la imagen es una captura que Windows acaba de guardar en tu carpeta de **Capturas de
  pantalla** (lo hace la herramienta Recortes), se usa **ese archivo**: no se duplica.
- Si no, Mycelium guarda una copia en `.mycelium/pegados/` dentro del vault, y la borra sola a
  los **7 días**.

## Configuración

En Configuración → **Consolas**: la **Shell por defecto**, **Restaurar terminales al
abrir** (vuelven las consolas que tenías, con su shell y su carpeta inicial, pero con un
proceso nuevo) y **Restaurar el historial** (muestra el texto de la sesión anterior).

## Consola estilada

En Configuración → **Consolas** → **Consola estilada** la consola cambia de aspecto: un fondo
de luz con una red de micelio, partículas, pantalla de tubo y texto que brilla, con los
colores de tu tema. Viene apagada. Al encenderla, debajo eliges cada parte:

| Parte | Qué agrega |
|---|---|
| **Aurora** | Manchas de luz con los colores del tema detrás del texto |
| **Red de micelio** | Una red de hifas, como marca de agua, detrás del texto |
| **Pulso del fondo** | El fondo se mueve: la aurora se desplaza y el micelio se acerca y se aleja. Mueve el que esté encendido; con los dos apagados, no hace nada |
| **Partículas** | Esporas de luz que suben despacio |
| **Borde animado** | Un borde de luz que gira alrededor de la consola |
| **Marca Mycelium** | El rótulo «MYCELIUM // TTY» en la esquina de abajo |
| **Brillo del texto** | El texto y el cursor brillan con su propio color |
| **Pantalla de tubo** | Líneas de barrido, bordes oscurecidos, grano y un haz de luz que baja |
| **Colores del tema** | Los colores de los programas, teñidos con el tema; cursor en barra e interlineado más amplio |

Los cambios se ven al instante en las consolas abiertas.

> [!info] Los programas que eligen sus propios colores los conservan
> **Colores del tema** cambia los colores básicos que usan la mayoría de los programas (el
> rojo de un error, el verde de git). Un programa que pide un color exacto —como un asistente
> de IA con su tema propio— se ve con el suyo. El brillo, el fondo y todo lo demás valen para
> cualquier programa.

> [!info] Minimizada, no se mueve
> Cuando minimizas la ventana, la consola estilada se queda quieta y deja de gastar procesador;
> al restaurarla, sigue desde donde estaba.

> [!tip] Si la PC va lenta
> Las partes que se mueven —pulso del fondo, partículas, borde animado, marca y pantalla de
> tubo— hacen que la ventana se redibuje sin parar. Apaga esas partes, o la consola estilada
> entera: la aurora y el micelio quietos, el brillo y los colores del tema no tienen costo.

> [!info] Las consolas son del vault
> Al cambiar de vault, sus consolas se terminan y desaparecen del panel; al volver, están
> otra vez para reabrirlas.

> [!tip] F1 abre la ayuda también desde la terminal
> Aunque la consola tenga el foco, **F1** abre esta ayuda en vez de llegarle al programa
> que corre ahí.

> [!tip] Claude Code en modo claro
> Si ves zonas oscuras, escribe `/theme` en Claude Code y elige **Auto**: usará los colores del modo
> en que estaba Mycelium al abrir la consola. Si cambias de modo, abre una consola nueva.
