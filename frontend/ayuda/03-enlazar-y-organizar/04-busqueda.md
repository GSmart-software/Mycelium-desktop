---
titulo: Búsqueda
tema: Enlazar y organizar
sinonimos: [buscar, paleta, encontrar, filtrar, ir a una nota, comandos, reemplazar]
---

Mycelium tiene tres formas de buscar: la **paleta**, para saltar a una nota por su nombre
o ejecutar un comando; la **búsqueda global**, que mira dentro de todas las notas; y la
**búsqueda en la nota**, para lo que tienes abierto.

## Para qué sirve

Para llegar a lo que buscas sin recorrer carpetas: un título que recuerdas a medias, una
frase que escribiste hace meses o todas las notas con una etiqueta o una propiedad.

## Cómo se usa

1. **Ctrl+O** abre la paleta: escribe parte del nombre y **Enter** abre la nota. Si no
   existe, la última opción la crea con ese nombre. Sin escribir nada, lista las últimas
   notas que abriste. En la app de escritorio también encuentra por su nombre los otros
   archivos del vault —una imagen, un PDF— y los abre en el visor.
2. **Ctrl+P** abre la paleta en modo comandos, con un `>` adelante: nueva nota, grafo,
   calendario, modo oscuro, configuración, ayuda y más.
3. El ícono **Búsqueda global** del rail busca en todo el vault. Un clic en un resultado
   abre la nota en la primera coincidencia. Con el teclado (**Ctrl+Shift+F**), **↓** baja
   del campo a los resultados, **↑** en el primero o **Esc** vuelven al campo, **Enter** abre
   el resultado, y teclear el comienzo de un nombre salta a ese resultado.
4. El **clic derecho** sobre un resultado o sobre una carpeta de los resultados abre el
   mismo menú que en el explorador: abrir al lado, renombrar, mover, duplicar, copiar el
   enlace, exportar, eliminar y, en una carpeta, crear adentro. Con el teclado, la tecla
   **Menú** o **Shift+F10** lo abren, y **F2** renombra.

## La búsqueda global

Escribe al menos dos caracteres. Con varias palabras, aparecen las notas que tienen todas.

| Escribes | Encuentra |
|---|---|
| `reunión cliente` | Las notas que tienen las dos palabras. |
| `"plan de lanzamiento"` | La frase exacta, entre comillas. |
| `#proyecto` o `tag:proyecto` | Las notas con la etiqueta `#proyecto`, en el texto o en la propiedad `tags`. |
| `estado:activo` | Las notas cuya propiedad `estado` tiene la palabra «activo». |
| `bancal:"Bancal 1"` | Las notas cuya propiedad `bancal` vale exactamente «Bancal 1». |

Un filtro **sin comillas** busca una palabra del valor, como el texto: `bancal:bancal`
encuentra «Bancal 1» y «Bancal 10», y `estado:crec` encuentra «creciendo» (con **Búsqueda
exacta**, solo la palabra completa). Mira el principio de las palabras: `estado:activo` no
trae «inactivo». **Entre comillas**, el valor tiene que ser ese entero; así se escribe un
valor con espacios.

Los filtros se combinan con texto: `estado:activo informe` busca «informe» solo entre las
notas activas.

`tag:` busca la **etiqueta**, no la palabra: `tag:riego` no trae una nota que solo dice
«riego» en el texto. Trae también las etiquetas anidadas debajo —`tag:proyecto` encuentra
`#proyecto/faro`, y `tag:proyecto/faro` solo esa—, pero no las que solo empiezan igual
(`tag:proy` no encuentra `#proyecto`). Escribir la etiqueta como en la nota es lo mismo:
`#proyecto`, `#123` o `#HU-12` filtran por esa etiqueta, y `tag:#proyecto` también vale.
Dentro de una frase entre comillas, el `#` es texto: `"#123 pendiente"` busca esas palabras.

No importan las mayúsculas ni las tildes, tampoco en los filtros: «pulgon» encuentra
«Pulgón», y `familia:solanaceas` encuentra las notas con `familia: Solanáceas`.

Primero aparece la nota cuyo **nombre es lo que escribiste** —buscar «tomate» pone primera
la nota «Tomate», aunque otras lo mencionen más veces—, después las notas cuyo nombre
empieza con eso o lo contiene, y al final las que lo tienen solo en el contenido,
ordenadas por relevancia. Con filtros, el orden es el mismo entre las notas que los
cumplen.

Debajo de cada resultado va un fragmento con la coincidencia resaltada, escrito como se lee:
los enlaces por su texto y sin las marcas del formato. Si lo que coincidió es una propiedad,
el fragmento es esa propiedad (`familia: solanáceas`); en un lienzo, el texto de sus
tarjetas.

### Archivos que no son notas

En la app de escritorio, la búsqueda global también encuentra los archivos del vault que
no son notas —imágenes, PDF, código— **por su nombre**, con las mismas reglas que el nombre de
una nota. Los `_`, `-`, `.` y los espacios separan palabras, así que
`transporte_militar_v3_piso1_luz.png` aparece escribiéndolo entero o por partes, como
`militar piso1` o `luz.png`. Su contenido no se busca.

- En la lista van aparte, en la sección **Archivos**, después de las notas; agrupando por
  carpeta, cada uno cae en la suya.
- Un clic lo abre en el visor, el clic medio en una pestaña de fondo y el clic derecho
  muestra su menú, como en el explorador.
- Se muestran hasta 50; si hay más, el panel dice cuántos y basta con afinar la búsqueda.
- No aparecen buscando en **solo el contenido**, ni cuando la búsqueda tiene un filtro
  `clave:valor` o una etiqueta: un archivo no tiene propiedades ni etiquetas.
- Lo que oculta el `.mycignore` tampoco aparece aquí: solo los archivos que ves en el
  explorador.

### Opciones

- El botón dentro del campo cambia **dónde** se busca: **nombre y contenido**, **solo el
  nombre** o **solo el contenido**.
- El botón de al lado **agrupa los resultados por carpeta** o los vuelve a mostrar como
  lista, por relevancia.
- **Búsqueda exacta** pide la palabra completa. Apagada, «perr» encuentra «perro».

## La búsqueda en la nota

**Ctrl+F** busca dentro de la nota abierta. **Enter** va a la siguiente coincidencia,
**Shift+Enter** a la anterior y **Esc** cierra. El botón **Reemplazar** abre el campo para
cambiar lo encontrado; en la vista de lectura no aparece, porque ahí no se edita.

Más sobre filtrar en [Etiquetas](ayuda:enlazar-y-organizar/etiquetas) y
[Propiedades](ayuda:escribir-notas/propiedades).
