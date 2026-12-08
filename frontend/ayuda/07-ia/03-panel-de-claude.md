---
titulo: Panel de Claude
tema: IA
solo: desktop
sinonimos: [claude, claude code, por decidir, decisiones pendientes, preguntas de claude, conversación, chat, sesiones, subagentes, agentes, permisos, permitir, negar, cola, tareas, plan, tablero, consumo, contexto, límite, tokens, desprender, ventana propia, terminal cruda, retomar, complemento desconectado, se desconectó, asistente, mods, plugins, franja, paneles de mods, ensanchar, ancho del panel, reinicio, cuánto falta, borrar sesión, privacidad, datos, imagen externa, adjuntar, adjuntos, pegar imagen, captura de pantalla, ctrl+v]
---

El **panel de Claude** es una pestaña de Mycelium para conversar con Claude Code sobre tu
vault **sin ver la consola**. Claude Code corre por detrás, tal cual —con tus skills, tu
`CLAUDE.md` y el [control de la IA](ayuda:ia/control-de-la-ia)—, y la pestaña te muestra qué
dice, qué lee, qué cambia y cuánto consume. Cada nota que toca es un enlace.

> [!info] Necesitas Claude Code instalado y con tu sesión iniciada
> Mycelium no incluye Claude Code ni inicia sesión por ti. Si no lo encuentra, la pestaña te
> dice cómo instalarlo; si no hay sesión iniciada, **Iniciar sesión en la terminal** abre una
> consola con `claude`, donde escribes `/login`.

## Abrir el panel

- El botón **Claude** del rail, o **Ctrl+Shift+A**, enfoca la última pestaña de Claude que
  usaste. Si no hay ninguna, abre una con la última sesión, o la pantalla de sesión nueva.
- **Nueva sesión de Claude** en la paleta (**Ctrl+P**) la abre en una pestaña nueva.
- En la pantalla de sesión nueva, **¿Qué hacemos hoy en el vault?**, escribe tu pedido (o toca
  una sugerencia) y envíalo: la sesión arranca («Brotando una sesión en el vault…») y tu
  mensaje sale en cuanto está lista.

Cada pestaña muestra **una** sesión, con el nombre «Claude · <título>» y un punto de estado
delante: con anillo si trabaja, ámbar si espera tu permiso o tu respuesta, rojo si falló. Se mueve, se
divide y se cierra como cualquier pestaña. **Cerrarla no termina la sesión**, igual que una
consola. Al reiniciar Mycelium la pestaña vuelve, pero el proceso no: la verás **Terminada**,
con **Retomar**.

Si alguna sesión espera tu permiso o tu respuesta, el botón del rail lleva un punto ámbar, y la barra de
estado de abajo resume todas: «Claude · 2 trabajan · Spec del calendario espera tu permiso».

## Sesiones

El panel de la izquierda muestra las **sesiones** del vault, como nodos de una red que nace de
él, con una línea que dice qué hace o qué espera cada una, y desde cuándo: «Ejecutando `npm test` ·
4 min», «Esperando tu permiso para `git commit` · 2 min», «Esperando a 2 agentes · 12 min»,
«Lista · 1 comando en segundo plano · hace 5 min». Es el mismo texto de su línea de actividad. Un
número cuenta sus permisos pendientes. Debajo, **Anteriores**,
con **Retomar**: también las que empezaste en la terminal de Claude Code. Al abrir una ves su
conversación (de una muy larga, los últimos 60 mensajes tuyos), y al retomarla sigue la misma
sesión, con lo anterior a la vista.

La lista no se actualiza sola: se lee al abrir el panel y cuando creas, retomas o renombras una
sesión. Si empezaste una en la terminal de Claude Code (en la carpeta del vault), pulsa
**Recargar** (↻, arriba del panel) para que aparezca; aparece después de su primer mensaje.
Mientras lee, el botón da una vuelta y queda deshabilitado; al terminar, un aviso dice cuántas
sesiones hay («Lista actualizada: 5 sesiones») o por qué no se pudo leer la lista.

- **Clic**: la muestra en esta pestaña. **Ctrl+clic** o **clic con la rueda**: en una pestaña
  nueva. **Ctrl+Alt+clic**: al lado, dividiendo el panel.
- El **clic derecho** ofrece además *Abrir en otra ventana*, *Renombrar*, *Terminar sesión* y
  *Borrar sesión*.
- **La misma sesión no se abre dos veces**: si ya está en otra pestaña («en otra pestaña»),
  se va a esa.
- **+** (o **Ctrl+N** con el foco en la pestaña) empieza una sesión nueva en esta pestaña. Puedes
  empezarla de dos maneras: **escribir su nombre** y pulsar **Crear sesión** (Enter), y después
  escribirle, o escribir directamente el primer mensaje abajo. El nombre es el de la sesión de
  Claude Code: es el mismo que ves en la terminal.
- **Una sesión en la que no escribes nada no se guarda**: al terminarla, o al cerrar Mycelium,
  desaparece de la lista con lo que hayas anotado en su tablero.

El botón **◂** (o **Ctrl+Shift+E**) oculta el panel en una tira con un nodo por sesión.

## La conversación

En el centro, tus mensajes y los de Claude van en globos; lo que Claude **hace** —leer, buscar,
editar, ejecutar— va como pasos sobre una línea, entre los globos. Una edición se despliega para
ver la diferencia. Encima del campo de escribir, la **línea de actividad** dice qué está haciendo
ahora, y su chip abre **Tareas**: el plan de Claude (su lista de tareas, que avanza sola mientras
trabaja) y tus pendientes.

- **Cuánto lleva y qué espera**: un paso en curso dice cuánto lleva, en minutos («Ejecutando
  `npm test` · 4 min · desde 14:22»), en la conversación, en la línea de actividad y en la fila de
  cada subagente. La línea de actividad dice en palabras lo que la sesión espera: tu permiso, tu
  respuesta, a sus subagentes, un comando que sigue corriendo, un reintento de la API o el límite
  de uso. Si algo trabaja y no llega ninguna novedad en 3 minutos, lo dice sin alarma: «sin
  novedades hace 6 min». Un comando que corre no cuenta: no avisa nada hasta terminar. Los
  tiempos cambian una vez por minuto, no cuentan segundos.

- **Permisos**: cuando Claude pide permiso, aparece una compuerta ámbar con **Permitir** y
  **Negar**. Nada se aprueba solo. La compuerta muestra entero lo que apruebas: la **ruta** del
  archivo (relativa si está en el vault; completa, con el aviso «Fuera del vault», si no), un
  aviso si es un archivo de configuración (`.claude/`, `.git/`, `.mcp.json`, `CLAUDE.md`,
  `AGENTS.md`, `.mycelium/`), el comando completo con sus opciones y los datos que recibe una
  herramienta de un servidor MCP. Si no se puede armar la vista previa de un cambio, lo dice.
  - **Permitir… en esta sesión** aparece solo cuando se puede acotar, y su texto dice qué cubre:
    las ediciones **dentro del vault** (nunca los archivos de configuración), un **sitio web**,
    la lectura de **una carpeta** del vault, la de tus **capturas de pantalla** (para las que
    pegas con Ctrl+V), o **ese mismo comando** con las mismas opciones.
    Lo demás —lo de fuera del vault, las herramientas MCP— se pregunta cada vez.
  - **Alt+P** permite y **Alt+N** niega la compuerta que tiene el foco o que está a la vista. Si
    no se ve ninguna, la primera tecla te lleva a ella sin responder.
- **Preguntas de Claude**: cuando Claude te pregunta algo con opciones, la pregunta aparece en la
  conversación, en una tarjeta ámbar como la de un permiso, y la sesión **espera tu respuesta**
  (en el estado, en el rail y en la barra de estado). Cada pregunta lleva su rótulo y sus
  opciones con su explicación: se elige **una** (botones de radio) o **varias** (casillas), según
  la pregunta. Siempre está **Otro**, con un campo para escribir tu propia respuesta; escribir en
  él lo marca. Si una opción trae una vista previa (un fragmento de código, un boceto), se ve
  debajo al elegirla. Si Claude te hace varias preguntas a la vez, van todas en la misma tarjeta,
  y **Responder** se habilita cuando todas tienen respuesta.
  - Con el teclado: **Enter** sobre la tarjeta entra a la primera opción; **↑** y **↓** pasan
    de una opción a otra (y de una pregunta a la siguiente), **Espacio** marca y **Enter**
    responde.
  - Una vez respondida, queda en la conversación como «Respondiste: …». Si la contestas en la
    terminal cruda, la tarjeta se cierra sola.
  - Si la pregunta la hace un subagente, la tarjeta va igual en la conversación de la sesión,
    con el nombre del subagente, y el bloque **Subagentes** dice que te hace una pregunta.
  - Si estás viendo un subagente cuando llega una pregunta, una franja arriba te avisa: **Ir a la
    sesión** te lleva a responderla.
  - Si Claude Code no deja responder en el panel (puede pasar con una versión vieja), la pregunta
    se lee igual en la conversación, con **Responder en la terminal**. Si te pasa siempre,
    actualiza Claude Code con `claude update` y retoma la sesión.
- **Aprobar un plan**: cuando Claude trabaja en modo plan y termina de planificar, la misma
  tarjeta muestra el plan con **Aprobar el plan** y **Seguir planificando**. Si sigues
  planificando, puedes escribir qué cambiar: Claude lo lee y sigue en modo plan. Al aprobarlo,
  la sesión vuelve al modo en que estaba antes de planificar.
- **Subagentes**: mientras Claude tiene agentes trabajando, al **final** de la conversación hay
  un bloque **Subagentes** con uno por fila: su tipo, su tarea y qué hace ahora. Lo nuevo de la
  sesión aparece arriba y el bloque se queda abajo. Cuando un agente termina, sale del bloque y
  queda en la conversación, donde terminó: «Terminó Explore: … · 4 pasos · 9 s». Si Claude le
  pide que siga con algo más, el agente vuelve al bloque mientras trabaja y, al terminar otra vez,
  deja un segundo «Terminó …» con los pasos y el tiempo de ese tramo; el primero no cambia. Un clic (en la
  fila o en esa línea) abre su conversación, en solo lectura; **Esc** vuelve a la sesión. El
  resultado que el agente le devuelve a Claude no se muestra como un mensaje tuyo. Un agente que
  lanzó algo en segundo plano y lo espera **sigue en el bloque**, con «Espera en segundo plano» y
  «Esperando: `npm test` · 6 min»: no terminó, y vuelve a trabajar cuando eso termina.
- **En segundo plano**: los comandos que Claude (o un subagente) dejó corriendo en segundo plano y
  los monitores aparecen al final de la conversación, en el bloque **En segundo plano**, con su
  comando y desde cuándo corren. Salen de ahí cuando terminan. Con la sesión quieta, su línea dice
  «Lista · 1 comando en segundo plano».
- **Una conversación larga** muestra sus últimos 20 turnos; lo anterior se carga al subir: al
  acercarte al principio, con **Cargar lo anterior**, con **↑** desde lo primero que se ve o con
  **Inicio** (que carga todo). Ir a un paso desde la línea de actividad, o a un mensaje desde
  *Por decidir*, carga lo que haga falta. Al volver al final, quedan otra vez solo los últimos.
- **Interrumpir**: el botón redondo del campo, o **Esc**.
- **Cola**: si escribes mientras Claude trabaja, el mensaje espera su turno al **final** de la
  conversación, debajo de los subagentes, como un globo tuyo más tenue con «En cola». Lo que
  Claude haga antes de atenderlo aparece arriba. Puedes **editarlo**, **quitarlo**, cambiar su
  orden o **enviarlo ahora**, que interrumpe a Claude. Sale solo, en orden, cuando Claude
  termina, y desde ahí es un mensaje normal en su lugar.
- **Comandos**: escribe `/` para ver la lista, o escribe el comando entero (`/context`,
  `/compact`, el de un skill o un mod, con sus argumentos) y envíalo. Se ve como tu mensaje, y
  debajo su salida, plegada si es larga. Si el comando abre un diálogo en la terminal, la
  conversación te avisa para que lo respondas allí. El modelo se cambia con el selector de la
  cabecera, no con `/model`.
- **Adjuntar**: suelta en el campo una nota del explorador, una pestaña o un enlace, o escribe
  `@` y elige una nota: queda como un chip y va con el mensaje. El título se puede escribir con
  espacios (`@plan de riego`) o entre comillas (`@"plan de riego"`). En Windows también puedes
  **arrastrar archivos desde fuera de Mycelium** (el Explorador, el escritorio) y soltarlos en
  cualquier parte de la pestaña. Con una **imagen** en el
  portapapeles —una captura con **Win+Shift+S**, una imagen copiada de Paint o del navegador— o
  con **archivos copiados** en el Explorador de Windows, **Ctrl+V** los adjunta igual, y Claude
  los lee (una imagen la ve como imagen). Si la imagen es una captura que Windows acaba de
  guardar en tu carpeta de **Capturas de pantalla**, se adjunta ese archivo; si no, se guarda una
  copia en `.mycelium/pegados/`, que se borra sola a los 7 días. Leer la carpeta de capturas pide
  permiso, y la compuerta ofrece **Permitir leer tus capturas de pantalla en esta sesión**.
- **Modo `!`**: escribe `!` y un comando para correrlo sin pasar por Claude, como en la consola
  (`!git status`, `!npm test`). Se ve como tu mensaje y debajo su salida; la salida queda en el
  contexto de la sesión, igual que en la consola. Funciona con la sesión quieta (si Claude está
  trabajando, te lo dice y el texto vuelve al campo), corre **una sola línea** y no lleva notas
  adjuntas: con adjuntos, el texto se envía como un mensaje.
- **Vistas previas**: cuando Claude crea, edita o lee una imagen o un PDF del vault, o lo menciona
  en su respuesta (con su ruta, `![[imagen.png]]` o un enlace), debajo del paso o del globo aparece
  una miniatura con el nombre del archivo. Un clic la abre en el visor, como desde el explorador;
  **Ctrl+clic**, al lado; el clic medio, en segundo plano. Del PDF se ve una tarjeta con el número
  de páginas cuando se puede saber. Solo se muestran archivos que existen dentro del vault, y se
  cargan al llegar a ellos. Para apagarlas: **⋯ → Ocultar las vistas previas** (vale para todas
  las sesiones). Una imagen con dirección web en una respuesta no se carga hasta que tocas
  **Cargar**: mientras tanto se ve «Imagen externa · dominio» (lo mismo un vídeo). Un enlace a la
  web muestra su destino al pasar el puntero.

Arriba, la cabecera muestra el título y el estado, el **modelo**, el **modo de permisos**,
**Cambios** (las notas que modificó la sesión) y **⋯**: renombrar la sesión, **ver la terminal cruda**, exportar la sesión a
una nota, copiar su id, mostrar u ocultar las vistas previas, terminarla y borrarla.

**El modo de permisos** está siempre a la vista junto al modelo (el modo **Plan** se ve
resaltado), y con un clic lo cambias, como con **Shift+Tab** en la terminal:

| Modo | Qué hace |
|---|---|
| **Normal** | Claude pide permiso para editar y para correr comandos. |
| **Aceptar ediciones** | Edita archivos sin preguntar; los comandos siguen pidiendo permiso. |
| **Plan** | Investiga y te propone un plan, sin editar ni correr nada. Al aprobarlo, sale solo del modo plan. |
| **Auto** | Un clasificador decide cada permiso. Solo si tu cuenta y tu configuración de Claude Code lo tienen: si no, te avisa y el modo queda como estaba. |

Por dentro, el panel pulsa Shift+Tab en la terminal oculta hasta llegar al modo elegido, así que
puede pasar un instante por los intermedios. Se puede cambiar con Claude trabajando, pero no
mientras espera un permiso o una respuesta tuya. Si cambias el modo en la terminal cruda, o
Claude sale del plan, la cabecera lo muestra y la conversación deja una marca («Modo de
permisos: Plan»). **Omitir permisos** no se ofrece: Claude Code solo lo permite si se lanza con
`--dangerously-skip-permissions`, y Mycelium no lo lanza así.

**Borrar sesión** (en **⋯** o con el clic derecho en el panel de sesiones) pide confirmación y
borra la conversación, su tablero y su registro en Mycelium, y la sesión de Claude Code: ya no
se podrá retomar. Si la sesión está viva, primero la termina. Sus pestañas se cierran.

**Renombrar** (en **⋯** o con el clic derecho) cambia el nombre de la **sesión de Claude Code**:
es el mismo que ves en `/resume` y en la terminal, y en todas las ventanas de Mycelium. Si la
sesión está viva, se renombra con `/rename`; y si la renombras con `/rename` en la terminal, el
panel muestra el nombre nuevo. Mientras Claude Code no le da uno, la sesión se llama como tu
primer mensaje.

## El tablero

A la derecha, el **tablero** es la memoria de trabajo de la sesión: decisiones, anotaciones y
lo que se fijó. Lo que deba durar, llévalo al vault. Se pliega a una tira; en una pestaña
angosta pasa a un cajón que abre el botón **Tablero** de la cabecera (o **Ctrl+Shift+B**).
Cada sección se pliega y despliega con un clic en su cabecera (o **Enter** con el foco en ella):
plegada sigue mostrando su número y lo nuevo, y Mycelium recuerda cuáles dejaste plegadas.

Claude sabe que tiene el tablero: al empezar, retomar o compactar una sesión del panel, Mycelium
se lo dice, con cuándo conviene anotar algo (para eso, el control de la IA tiene que estar
encendido en el vault, en **Configuración → Vault**).

**En curso**, arriba de todo, dice en qué está Claude: lo que hace, lo que quedó abierto y qué
espera de ti, en pocas líneas: un resumen, no la lista de pasos (esa está en **Tareas**). Es una sola entrada que Claude reemplaza cuando cambia el rumbo
del trabajo; tú la lees, no la editas. Si es larga, **Ver más** la muestra entera. Cuando la
sesión se compacta o la retomas, Mycelium le devuelve a Claude el tablero entero (con esto
primero, y lo que dejaste en las demás secciones), para que sepa en qué estaba.

**Por decidir**, debajo y en ámbar, junta las decisiones que Claude dejó para ti: las
preguntas de sus respuestas que no detienen la sesión («¿uso X o Y?», «¿lo publico ya?») y que
si no quedarían perdidas en la conversación. Cada una trae su contexto y, si Claude las
propuso, las opciones como botones (la que recomienda dice «recomendada por Claude»). Elige una
o escribe tu respuesta y pulsa **Responder**: queda como una decisión tuya y se le manda a
Claude como mensaje (si está trabajando, va a la cola). **Descartar** la quita sin responder y
**Ver en la conversación** te lleva al mensaje donde la planteó. Las cerradas quedan tenues al
final. Cuántas esperan se ve en el botón **Tablero** y en la línea de la sesión, a la
izquierda («2 por decidir»).

**Para comprobar**, debajo, junta lo que Claude dejó para que lo pruebes tú, lo que solo tú
puedes verificar en la app: qué mirar y qué debería pasar, agrupado bajo un título si Claude lo
dio («Barra de consumo»). Marca cada paso con **Funciona** o **No funciona**; este último te pide
antes un comentario opcional («¿Qué pasó?»: **Enter** lo anota, **Esc** cancela). **Solo queda
anotado**: no se le manda ningún mensaje a Claude ni lo interrumpe, y lo ve cuando lee el tablero.
Las que ya comprobaste se pliegan en «3 comprobadas»; ahí puedes **Comentar** o **Reabrir**
una. La **×** (o **Supr** con el foco en el paso) descarta uno que ya no hace falta.

**Quitar lo que anotó Claude**: pídeselo («quita esa decisión del tablero») y lo saca él; no hace
falta llevarla antes al vault. Lo que escribiste tú en el tablero lo quitas tú.

**El panel derecho se ensancha** (el tablero y la vista Mods): arrastra su borde izquierdo.
Con el foco en ese borde, **←** y **→** lo mueven de a poco, **Inicio** lo deja en su ancho
mínimo y **Fin** en el máximo; un **doble clic** lo devuelve al ancho de siempre. Nunca deja la
conversación más angosta de lo que necesita, y Mycelium recuerda el ancho, también para el cajón.

## Qué guarda el panel y dónde

- **La conversación**: Mycelium guarda lo que pasa en cada sesión en su carpeta de datos (no en
  el vault), sin cifrar, para volver a dibujarla al reabrirla o al reiniciar. Queda ahí hasta que
  **borras la sesión**; no vence sola.
- **El tablero y los pendientes**: también en la carpeta de datos de la app, uno por vault. No
  viajan con el vault ni aparecen en sus archivos.
- **Anteriores**: lee lo que Claude Code guarda para este vault en `~/.claude/projects/`, solo la
  carpeta de este vault, para listarlas y mostrar su conversación al abrirlas.
- **Tu cuenta de Claude**: de las credenciales solo mira si existen (para saber si iniciaste
  sesión); no las lee ni las guarda. De `keybindings.json` solo lee el atajo que necesita.

## Tus mods

Si usas **mods** de Claude Code (complementos que dibujan una franja sobre el prompt o un panel
al lado de la conversación), la pestaña te muestra lo que dibujan, aunque la terminal esté
oculta:

- **La franja de los mods**, sobre la línea de actividad: una fila por mod, con su nombre
  encima. Se pliega con **Mods ▾** y Mycelium recuerda cómo la dejaste.
- **La vista Mods**, junto al tablero: el selector **Tablero · Mods** de su cabecera cambia de
  una a otra (con el número de paneles). Ahí ves los paneles que abrieron tus mods. La terminal
  oculta dibuja **uno a la vez**: el que está a la vista dice «A la vista»; los demás muestran
  su último dibujo con la hora y **Abrir**, que corre el comando del mod para volver a mostrarlo.
  Si el mod tiene varios comandos y no se sabe cuál lo abre, te los nombra para que lo abras tú.
  Un panel conserva la forma que tiene en la terminal: si no entra a lo ancho, se desplaza
  dentro de su caja en lugar de partir las palabras (o ensancha el panel derecho).

**Los botones de tus mods se pulsan desde la pestaña**, con un clic, como en la terminal: el
de la franja o el del panel que está **a la vista**. Los de un panel que no está a la vista se
ven deshabilitados: ábrelo primero con **Abrir**. Mientras un botón se pulsa queda marcado (tarda
menos de un segundo) y los demás esperan su turno. Lo que un mod dibuja y Mycelium todavía no
sabe mostrar deja un aviso en su lugar.

**Las teclas de un panel también funcionan.** Haz clic en el dibujo de un panel (o llega con
**Tab** desde la vista Mods): se marca con un borde y debajo dice «Las teclas van a mods-config ·
Esc para salir», con las teclas que entiende. Con el foco ahí, un número o una letra hace lo
mismo que en la terminal: por ejemplo, en `/mods-config`, **1–9** y **0** eligen un elemento,
**t** lo lleva al tablero y **x** cierra el panel. **Tab** recorre sus botones, **Enter** pulsa
el que tiene el foco y **Esc** te devuelve al compositor. Mientras tanto, ningún atajo de
Mycelium se queda con esas teclas (los de Ctrl y Alt siguen funcionando).

Mycelium no manda la tecla a la terminal: busca el botón del mod que lleva esa tecla y lo pulsa,
como con un clic. Por eso funcionan las teclas que el mod muestra junto a un botón; las flechas
desplazan el dibujo en lugar de llegar al mod, y en un panel que no está a la vista las teclas
no hacen nada hasta que lo abres.

> [!tip] Si un botón no responde
> Mycelium lo intenta dos veces y, si no puede, te dice por qué en un aviso discreto:
> - **«Claude Code tiene un diálogo abierto»**: la terminal está esperando una respuesta
>   (aceptar la carpeta, una pregunta). Respóndela en la terminal cruda (⋯ → Ver la terminal
>   cruda) y vuelve a pulsar.
> - **El atajo está reasignado**: Mycelium pulsa los botones con el atajo que tengas para la
>   acción `app:diffFileListDown` de Claude Code (**Ctrl+↓** de fábrica) o, si no, para
>   `app:diffFileListUp` (**Ctrl+↑**). Si en tu `~/.claude/keybindings.json` se los quitaste o
>   les diste una combinación de varias teclas, devuélveles una flecha con Ctrl o Alt, o pulsa
>   el botón en la terminal cruda.
> - Si la sesión es de una versión vieja del complemento, los botones se ven deshabilitados:
>   se pulsan en la terminal cruda.

Los mods se actualizan solos mientras los miras; con la franja plegada y la vista Mods cerrada,
Mycelium deja de pedírselos.

## La barra de consumo

Al pie de la conversación (y del tablero, si está abierto), a la derecha del panel de sesiones,
que llega hasta abajo: el **contexto** usado por la sesión, el límite de **5 h** y el
**semanal** de tu cuenta, los **tokens** y el costo estimado. Cada límite dice a qué hora local
se reinicia y **cuánto falta**: «reinicio 19:40 · 49m», «reinicio mar 22:00 · 3d 4h» (con menos
de un día, en horas y minutos, «2h 10m»; con menos de un minuto, «1m»). Lo que falta se
actualiza solo, una vez por minuto. Si la barra queda angosta (con el tablero abierto o en una
ventana chica) se abrevia («↻ 19:40 · 49m») y, más angosta, deja solo los porcentajes; el texto
completo aparece al pasar el puntero.

- Desde el **80 %**, la medida se pone ámbar (el contexto, además, dice «se compactará
  pronto»). Al **100 %**, roja. El texto del reinicio es el mismo en todos los casos.
- Hasta la primera respuesta no hay datos: se ve «—», nunca un 0 % inventado.
- Lo que Claude Code no informa (por ejemplo, el costo con una suscripción) no aparece.

## Desprender

El botón **Desprender** de la cabecera (o *Desprender a una ventana propia* en el menú de la
pestaña) lleva la sesión a **su propia ventana**, para otro monitor. Puedes desprender varias.
En el panel donde estaba queda la pestaña «(en otra ventana)» con **Traerla aquí**; en la
ventana propia, **Volver a Mycelium** —o cerrarla— la devuelve.

## La terminal cruda

**⋯ → Ver la terminal cruda** abre, como una consola más, el proceso de Claude Code que corre
detrás de la pestaña. Es la salida de emergencia: si Claude espera algo que la pestaña no sabe
mostrar (aceptar la carpeta, por ejemplo), lo respondes ahí. Las preguntas con opciones y los
planes se responden en la conversación, pero también puedes contestarlos aquí. Lo que escribas
llega a la sesión. Si la sesión no arranca («El complemento no respondió»), también se ofrece.

> [!warning] «El complemento se desconectó»
> Si el complemento que conecta la sesión con el panel deja de responder, la pestaña lo dice
> en la conversación y en su línea de estado: desde ahí el panel ya no recibe lo que pasa ni le
> llegan tus mensajes. La sesión sigue viva en la terminal cruda. Para reconectarla, **termina
> la sesión y retómala** (**Retomar**): continúa la misma conversación. Si el complemento
> vuelve solo, la pestaña avisa «El complemento volvió a conectarse» y sigue como siempre.

## Atajos

Con el foco en la pestaña de Claude:

| Atajo | Qué hace |
|---|---|
| **Ctrl+Shift+A** | Desde cualquier lado: la pestaña de Claude, con el foco en el campo de escribir. |
| **Ctrl+N** | Sesión nueva en esta pestaña. |
| **Ctrl+1** … **Ctrl+9** | Ir a la sesión 1 a 9 de la lista. |
| **Ctrl+L** | Al campo de escribir. |
| **Ctrl+Shift+E** | Oculta o muestra el panel de sesiones. |
| **Ctrl+Shift+B** | Pliega o despliega el tablero (o abre su cajón). |
| **Ctrl+Shift+D** | Las notas que cambió la sesión. |
| **Alt+↑** / **Alt+↓** | Recorre las secciones: sesiones, cabecera, conversación, campo de escribir, tablero y consumo. |
| **Esc** | Interrumpe a Claude; viendo un subagente, vuelve a la sesión. |
