import rehypeHighlight from "rehype-highlight";
import rehypeKatex from "rehype-katex";
import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import type { Parent } from "unist";
import { embedDrawioRe } from "@/lib/drawio";
import {
  embedWikiRe,
  esRefDeImagen,
  esUrlExterna,
  partirAltMarkdown,
  partirEmbedImagen,
  type Tamano,
} from "@/lib/imagenes";
import {
  ALLOW_VIDEO,
  leerVideo,
  SANDBOX_VIDEO,
  tituloDeVideo,
  type VideoEmbebido,
} from "@/lib/video";
import { cuerpoDe, separarFrontmatter, type Propiedad, type TipoPropiedad } from "@/lib/frontmatter";
import { EXCALIDRAW_RE, etiquetaDeDestino, partirWikilink } from "@/lib/wikilinks";
import { MARCADOR_TAREA_RE, estaMarcada, estadoDeSimbolo } from "@/lib/estadosTarea";
import { sanearUrlsHast, type NodoHast } from "@/lib/enlacesExternos";
import { delimitadoresResaltado, emparejarResaltados } from "@/lib/resaltado";

type MdNode = {
  type: string;
  value?: string;
  url?: string;
  alt?: string;
  children?: MdNode[];
  data?: {
    hName?: string;
    hProperties?: Record<string, string | boolean>;
    /** Hijos ya en hast: lo usa el reproductor de vídeo (`FUN-S-21`). */
    hChildren?: unknown[];
  };
};

const WIKILINK = /\[\[([^[\]]+)\]\]/g;
const TAG = /(^|[\s(])#([\p{L}\p{N}_/-]+)/gu;

/**
 * Plugin remark: convierte [[enlaces internos]] y #tags en nodos link
 * estilizados (HU-01 CA8/CA9). La navegación se resuelve en el cliente
 * interceptando los href #wikilink:/#tag:.
 */
function remarkMicelio() {
  return (tree: Parent) => {
    visit(tree, "text", (node: MdNode, index, parent: Parent | undefined) => {
      if (!parent || index === undefined || !node.value) return;
      const value = node.value;
      const pieces: MdNode[] = [];
      let cursor = 0;

      const matches: { start: number; end: number; node: MdNode }[] = [];

      // Imágenes del vault (`DEF-126`): `![[foto.png]]`, `![[foto.png|300]]`.
      // Van antes que los wikilinks: el `[[foto.png]]` de adentro empieza un
      // carácter después, así que el solapado lo descarta.
      for (const match of value.matchAll(embedWikiRe())) {
        const { destino, alt, tamano } = partirEmbedImagen(match[1]);
        if (!esRefDeImagen(destino)) continue;
        matches.push({
          start: match.index,
          end: match.index + match[0].length,
          node: nodoDeImagen("wiki", destino, alt, tamano),
        });
      }

      // Diagramas Excalidraw embebidos (HU-16 CA2): placeholder que el
      // cliente reemplaza por el SVG renderizado.
      for (const match of value.matchAll(EXCALIDRAW_RE)) {
        matches.push({
          start: match.index,
          end: match.index + match[0].length,
          node: {
            type: "link",
            url: "#excalidraw",
            data: {
              hProperties: {
                className: "mic-excalidraw",
                dataDiag: match[1],
              },
            },
            children: [{ type: "text", value: `Diagrama ${match[1]}` }],
          },
        });
      }

      // Diagramas de draw.io embebidos (`FUN-L-20` CA5): mismo mecanismo que
      // Excalidraw —un placeholder que el cliente reemplaza por el dibujo—
      // porque el XML de mxGraph solo lo sabe dibujar la webapp de draw.io.
      for (const match of value.matchAll(embedDrawioRe())) {
        matches.push({
          start: match.index,
          end: match.index + match[0].length,
          node: {
            type: "link",
            url: "#drawio",
            data: {
              hProperties: {
                className: "mic-drawio",
                dataDiag: match[1],
              },
            },
            children: [{ type: "text", value: `Diagrama ${match[1]}` }],
          },
        });
      }

      for (const match of value.matchAll(WIKILINK)) {
        // [[destino|alias]]: el destino navega; el alias es lo que se muestra.
        // Acá el escape de la tabla (`\|`) ya lo resolvió el pipeline de
        // Markdown, así que llega como `|`. Se usa el mismo partidor igual, para
        // que las cuatro vistas del mismo enlace no puedan divergir (`DEF-045`).
        const { destino: target, etiqueta, desdeEtiqueta } = partirWikilink(match[1]);
        // Sin alias, un ancla se muestra `Nota › Encabezado` (`DEF-141`). Acá
        // no se conocen las notas, así que se corta en el primer `#`; quien las
        // conoce (`markMissingWikilinks`) corrige la etiqueta de los que llevan
        // `data-sin-alias` —un título con `#`, «Q# y Quantum», no tiene ancla—.
        const sinAlias = desdeEtiqueta === 0;
        const label = sinAlias ? etiquetaDeDestino(target) : etiqueta;
        const props: Record<string, string> = { className: "mic-wikilink" };
        if (sinAlias) props.dataSinAlias = "true";
        // `![[Algo]]` sin una extensión que diga qué es (`FUN-S-18`): acá no se
        // conoce el vault, así que sale como el enlace de siempre —con su `!`
        // delante, en el texto— y marcado. Quien lo muestra lo resuelve por
        // título (`resolverEmbedsEn`, `lib/embeds.ts`) y, si el destino es un
        // dibujo, un diagrama, un lienzo o una tabla, lo cambia por su embed.
        if (match.index > 0 && value[match.index - 1] === "!") props.dataEmbed = "true";
        matches.push({
          start: match.index,
          end: match.index + match[0].length,
          node: {
            type: "link",
            url: `#wikilink:${encodeURIComponent(target)}`,
            data: { hProperties: props },
            children: [{ type: "text", value: label }],
          },
        });
      }

      for (const match of value.matchAll(TAG)) {
        const offset = match[1].length;
        matches.push({
          start: match.index + offset,
          end: match.index + match[0].length,
          node: {
            type: "link",
            url: `#tag:${encodeURIComponent(match[2])}`,
            data: { hProperties: { className: "mic-tag-pill" } },
            children: [{ type: "text", value: `#${match[2]}` }],
          },
        });
      }

      if (matches.length === 0) return;
      matches.sort((a, b) => a.start - b.start);

      for (const m of matches) {
        if (m.start < cursor) continue; // solapado
        if (m.start > cursor) pieces.push({ type: "text", value: value.slice(cursor, m.start) });
        pieces.push(m.node);
        cursor = m.end;
      }
      if (cursor < value.length) pieces.push({ type: "text", value: value.slice(cursor) });

      parent.children.splice(index, 1, ...(pieces as never[]));
      return index + pieces.length;
    });
  };
}

/** Nodos cuyo texto NO se mira para `==resaltado==`: el código se muestra tal cual. */
const SIN_RESALTADO = new Set(["code", "inlineCode", "math", "inlineMath", "html", "yaml"]);

type DelimNodo = { hijo: number; pos: number; abre: boolean; cierra: boolean };

const SALTO = "\n";

/**
 * Plugin remark: `==texto==` → `<mark class="mic-resaltado">` (`FUN-S-33`).
 *
 * remark no conoce la sintaxis, así que el texto llega con los `==` adentro. Se
 * buscan en los nodos de texto HERMANOS de cada padre y se emparejan entre ellos:
 * así `==una **negrita** y [[enlace]]==` resalta todo, como en Obsidian, aunque
 * el contenido sean varios nodos. El código (`inlineCode`, `code`) es otro tipo
 * de nodo y nunca se mira. Las reglas —qué es un `==`, cuándo abre o cierra, que
 * no cruce líneas— viven en `lib/resaltado.ts`, que usa también la vista en vivo.
 *
 * Va DESPUÉS de `remarkMicelio`: un `[[enlace]]` ya es un nodo, y su texto
 * (`a==b` en un título) no se confunde con un delimitador del párrafo.
 */
function remarkResaltado() {
  const procesar = (padre: MdNode) => {
    const hijos = padre.children;
    if (!hijos || SIN_RESALTADO.has(padre.type)) return;
    const ds: DelimNodo[] = [];
    hijos.forEach((h, i) => {
      if (h.type !== "text" || !h.value?.includes("==")) return;
      // El carácter vecino cuando el `==` está en el borde del nodo: si hay otro
      // nodo al lado (una negrita, un enlace), cuenta como «no espacio».
      const vecino = (n: MdNode | undefined, ultimo: boolean): string | undefined => {
        if (!n) return undefined;
        if (n.type === "text") return ultimo ? n.value?.slice(-1) : n.value?.[0];
        return n.type === "break" ? SALTO : "x";
      };
      for (const d of delimitadoresResaltado(h.value, vecino(hijos[i - 1], true), vecino(hijos[i + 1], false))) {
        ds.push({ hijo: i, ...d });
      }
    });
    if (ds.length >= 2) {
      const invalido = (a: DelimNodo, b: DelimNodo): boolean => {
        if (a.hijo === b.hijo) {
          return b.pos <= a.pos + 2 || hijos[a.hijo].value!.slice(a.pos, b.pos).includes(SALTO);
        }
        // Entre dos nodos: ni un salto de línea en los textos del medio ni un
        // `<br>` (dos espacios al final del renglón).
        if (hijos[a.hijo].value!.slice(a.pos).includes(SALTO)) return true;
        if (hijos[b.hijo].value!.slice(0, b.pos).includes(SALTO)) return true;
        for (let k = a.hijo + 1; k < b.hijo; k++) {
          const n = hijos[k];
          if (n.type === "break" || (n.type === "text" && n.value?.includes(SALTO))) return true;
        }
        return false;
      };
      const pares = emparejarResaltados(ds, invalido);
      // De atrás para adelante: partir un nodo deja intactos los índices y las
      // posiciones de lo que está antes.
      for (let p = pares.length - 1; p >= 0; p--) {
        const a = ds[pares[p][0]];
        const b = ds[pares[p][1]];
        const texto = (v: string): MdNode[] => (v ? [{ type: "text", value: v }] : []);
        const va = hijos[a.hijo].value!;
        const vb = hijos[b.hijo].value!;
        const contenido: MdNode[] =
          a.hijo === b.hijo
            ? texto(va.slice(a.pos + 2, b.pos))
            : [...texto(va.slice(a.pos + 2)), ...hijos.slice(a.hijo + 1, b.hijo), ...texto(vb.slice(0, b.pos))];
        const marca: MdNode = {
          type: "resaltado",
          data: { hName: "mark", hProperties: { className: "mic-resaltado" } },
          children: contenido,
        };
        hijos.splice(
          a.hijo,
          b.hijo - a.hijo + 1,
          ...texto(va.slice(0, a.pos)),
          marca,
          ...texto(vb.slice(b.pos + 2)),
        );
      }
    }
    for (const h of hijos) procesar(h);
  };
  return (tree: Parent) => procesar(tree as unknown as MdNode);
}

/**
 * Callouts estilo Obsidian: `> [!TIPO]` con plegado opcional `-`/`+` y título
 * en la primera línea (HU-03 CA5/CA6). Acepta mayúsculas/minúsculas.
 */
// Tipo genérico (`[\w-]+`): cualquier tipo es válido para poder crear callouts
// nuevos solo con CSS/snippets (estilo Obsidian); el estilo lo decide el atributo
// data-callout + las variables --mic-callout-color/--mic-callout-icon.
const CALLOUT_RE = /^\[!([\w-]+)\]([-+]?)[ \t]*/;

const CALLOUT_LABELS: Record<string, string> = {
  note: "Nota",
  tip: "Consejo",
  important: "Importante",
  warning: "Advertencia",
  caution: "Precaución",
  info: "Información",
  success: "Éxito",
  error: "Error",
  danger: "Peligro",
  question: "Pregunta",
};

function remarkCallouts() {
  return (tree: Parent) => {
    visit(tree, "blockquote", (node: MdNode) => {
      const first = node.children?.[0];
      if (first?.type !== "paragraph") return;
      const firstText = first.children?.[0];
      if (firstText?.type !== "text" || !firstText.value) return;
      const match = CALLOUT_RE.exec(firstText.value);
      if (!match) return;

      const tipo = match[1].toLowerCase();
      const symbol = match[2];
      const foldable = symbol === "-" || symbol === "+";
      const open = symbol === "+";

      // Quitar "[!tipo][-+] " y separar el título (1ª línea) del cuerpo
      const rest = firstText.value.replace(CALLOUT_RE, "");
      const nl = rest.indexOf("\n");
      const titulo = (nl >= 0 ? rest.slice(0, nl) : rest).trim();
      firstText.value = nl >= 0 ? rest.slice(nl + 1) : "";
      if (!firstText.value && first.children!.length === 1) {
        node.children!.shift();
      }

      // El estilo lo decide `data-callout` + las variables CSS (no la clase por
      // tipo), así un snippet puede crear/redefinir tipos sin tocar código.
      const hProperties: Record<string, string | boolean> = {
        className: "mic-callout",
        dataCallout: tipo,
      };
      // Plegable → <details>/<summary>; `+` abierto, `-` cerrado (HU-03)
      node.data = {
        hName: foldable ? "details" : undefined,
        hProperties: foldable && open ? { ...hProperties, open: true } : hProperties,
      };
      node.children!.unshift({
        type: "paragraph",
        data: {
          hName: foldable ? "summary" : undefined,
          hProperties: { className: "mic-callout-title" },
        },
        // Tipo desconocido sin título → usar el nombre del tipo como etiqueta.
        children: [{ type: "text", value: titulo || CALLOUT_LABELS[tipo] || tipo }],
      });
    });
  };
}

/**
 * Estilo propio de Mycelium para diferenciar el énfasis con `*` del énfasis con
 * `_` (markdown estándar los trata igual; aquí es solo visual dentro del sistema):
 *   *x*   cursiva                         _x_   cursiva + color --mic-glow
 *   **x** negrita                         __x__ negrita + color --mic-accent
 *   ***x*** cursiva + negrita             ___x___ negrita (sin cursiva) + degradado
 * El marcador (`*`/`_`) no se conserva en el AST, así que se recupera leyendo el
 * carácter del documento original en la posición del nodo.
 */
function remarkEmphasisStyle() {
  return (tree: Parent, file: { toString(): string }) => {
    const src = String(file);
    const marker = (n: MdNode): string => {
      const off = (n as { position?: { start?: { offset?: number } } }).position?.start?.offset;
      return off === undefined ? "" : src[off] ?? "";
    };
    const handled = new WeakSet<MdNode>();
    visit(tree, (node: MdNode) => {
      if (node.type !== "emphasis" && node.type !== "strong") return;
      if (handled.has(node)) return;
      if (marker(node) !== "_") return; // `*` usa el estilo por defecto

      // ___texto___  →  emphasis(_) que envuelve un único strong(_)
      const inner = node.children?.[0];
      if (
        node.type === "emphasis" &&
        node.children?.length === 1 &&
        inner?.type === "strong" &&
        marker(inner) === "_"
      ) {
        addClass(node, "mic-em-us-tri-outer"); // <em> sin cursiva
        addClass(inner, "mic-em-us-tri"); // <strong> negrita + degradado
        handled.add(inner);
        return;
      }
      addClass(node, node.type === "emphasis" ? "mic-em-us" : "mic-strong-us");
    });
  };
}

function addClass(node: MdNode, cls: string) {
  node.data ??= {};
  const props = (node.data.hProperties ??= {});
  const prev = typeof props.className === "string" ? props.className : "";
  props.className = prev ? `${prev} ${cls}` : cls;
}

/**
 * Desplazamiento en caracteres del cuerpo dentro del documento: el cuerpo se
 * renderiza SIN el frontmatter, y la posición de una casilla de tarea
 * (`data-task-pos`) tiene que ser la del DOCUMENTO para que el editor escriba
 * en el lugar correcto. Mismo motivo y mismo mecanismo que `offsetDeLineas`.
 */
let offsetDeCaracteres = 0;

type ItemDeLista = MdNode & {
  checked?: boolean | null;
  position?: { start: { offset?: number }; end: { offset?: number } };
};

/** Viñeta de un ítem (`-`, `*`, `+`, `1.`, `1)`) y el espacio que la sigue. */
const VINETA_RE = /(?:[-*+]|\d{1,9}[.)])[ \t]+/y;

/** Dónde empieza (el `[`) el marcador de tarea del ítem, o `null` si no tiene. */
function posDelMarcador(item: ItemDeLista, fuente: string): number | null {
  const inicio = item.position?.start.offset;
  if (inicio === undefined) return null;
  VINETA_RE.lastIndex = inicio;
  if (!VINETA_RE.test(fuente)) return null;
  const pos = VINETA_RE.lastIndex;
  return MARCADOR_TAREA_RE.test(fuente.slice(pos, pos + 4)) ? pos : null;
}

/**
 * Estados de tarea en la vista de lectura (`FUN-S-01`).
 *
 * remark-gfm solo reconoce `[ ]`, `[x]` y `[X]`: un `- [-] algo` le llega como
 * un ítem común cuyo texto empieza con `[-] `. Este plugin lo convierte en
 * tarea —quita el marcador del texto y le pone `checked`, que es lo que hace
 * que remark-rehype dibuje la casilla— y deja en TODOS los ítems de tarea su
 * símbolo, su estado y la posición del marcador en el documento, que
 * `rehypeTaskCheckbox` pasa a la casilla.
 *
 * Quitar el marcador: lo normal es que el primer texto del párrafo empiece con
 * él, y basta con recortarlo. Si no —un símbolo que el parser leyó como sintaxis,
 * como el `*` de `[*] algo*`—, se vuelve a parsear el párrafo sin el marcador.
 */
function remarkEstadosTarea(this: { parse: (texto: string) => unknown }) {
  // Función flecha: `this` sigue siendo el procesador dentro del transformador.
  return (tree: Parent, file: { value?: unknown }) => {
    const fuente = String(file.value ?? "");
    visit(tree, "listItem", (item: ItemDeLista) => {
      const pos = posDelMarcador(item, fuente);
      if (typeof item.checked === "boolean") {
        marcarTarea(item, pos === null ? (item.checked ? "x" : " ") : fuente[pos + 1], pos);
        return;
      }
      if (pos === null) return;
      const parrafo = item.children?.[0] as ItemDeLista | undefined;
      if (!parrafo || parrafo.type !== "paragraph" || parrafo.position?.start.offset !== pos) return;
      const marcador = fuente.slice(pos, pos + 4);
      const primero = parrafo.children?.[0];
      if (primero?.type === "text" && primero.value?.startsWith(marcador)) {
        primero.value = primero.value.slice(marcador.length);
        if (primero.value === "") parrafo.children!.shift();
      } else {
        const fin = parrafo.position?.end.offset ?? pos + 4;
        const nuevo = (this.parse(fuente.slice(pos + 4, fin)) as MdNode).children?.[0];
        parrafo.children = nuevo?.type === "paragraph" ? (nuevo.children ?? []) : [];
      }
      item.checked = estaMarcada(fuente[pos + 1]);
      marcarTarea(item, fuente[pos + 1], pos);
    });
  };
}

function marcarTarea(item: ItemDeLista, simbolo: string, pos: number | null) {
  item.data ??= {};
  const props = (item.data.hProperties ??= {});
  props.dataTask = simbolo;
  props.dataEstado = estadoDeSimbolo(simbolo).id;
  if (pos !== null) props.dataTaskPos = String(pos + offsetDeCaracteres);
}

type ElementoHast = MdNode & {
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: ElementoHast[];
};

/**
 * La casilla de cada tarea en lectura/dividido (`FUN-S-01`): quita el
 * `disabled` que pone remark-gfm —se puede hacer clic— y le pasa del `<li>` el
 * símbolo (`data-task`, como Obsidian: un snippet escrito para sus temas vale
 * acá), el estado (`data-estado`, que es lo que dibuja `editor.css`) y la
 * posición del marcador (`data-task-pos`, que usa el editor para escribir).
 *
 * Además envuelve el texto PROPIO del ítem en `span.mic-tarea-texto`: el
 * tachado de una tarea hecha o cancelada va ahí y no en el `<li>`, porque un
 * `text-decoration` se propaga a los descendientes sin que estos lo puedan
 * anular, y tacharía también las subtareas pendientes.
 */
function rehypeTaskCheckbox() {
  return (tree: Parent) => {
    visit(tree, "element", (li: ElementoHast) => {
      if (li.tagName !== "li" || li.properties?.dataTask === undefined) return;
      const props = li.properties;
      const simbolo = String(props.dataTask);
      const pos = props.dataTaskPos;
      delete props.dataTaskPos;
      if (estaMarcada(simbolo)) {
        const clases = Array.isArray(props.className) ? props.className : [];
        props.className = [...clases, "is-checked"];
      }

      // La casilla es el primer hijo del `<li>` (lista compacta) o de su primer
      // `<p>` (lista espaciada).
      let contenedor: ElementoHast | undefined = li;
      if (li.children?.[0]?.tagName !== "input") {
        contenedor = li.children?.find((c) => c.type === "element");
        if (contenedor?.tagName !== "p" || contenedor.children?.[0]?.tagName !== "input") return;
      }
      const hijos = contenedor.children!;
      const estado = estadoDeSimbolo(simbolo);
      hijos[0].properties = {
        type: "checkbox",
        checked: estaMarcada(simbolo),
        className: ["mic-task-check"],
        dataTask: simbolo,
        dataEstado: estado.id,
        ...(pos !== undefined ? { dataTaskPos: pos } : {}),
        title: estado.nombre,
      };

      // El texto propio: desde la casilla hasta la primera sublista, sin el
      // espacio que remark-rehype pone después de la casilla.
      let desde = 1;
      while (desde < hijos.length && esBlanco(hijos[desde])) desde++;
      let hasta = desde;
      while (hasta < hijos.length && hijos[hasta].tagName !== "ul" && hijos[hasta].tagName !== "ol") hasta++;
      while (hasta > desde && esBlanco(hijos[hasta - 1])) hasta--;
      if (hasta > desde) {
        const texto: ElementoHast = {
          type: "element",
          tagName: "span",
          properties: { className: ["mic-tarea-texto"] },
          children: hijos.slice(desde, hasta),
        };
        hijos.splice(desde, hasta - desde, texto);
      }
    });
  };
}

const esBlanco = (n: ElementoHast): boolean => n.type === "text" && !n.value?.trim();

/**
 * Línea del documento a la que corresponde el HTML que se está generando
 * (`DEF-055`). El cuerpo se renderiza SIN el frontmatter, así que hay que
 * sumarle dónde empieza; se guarda acá porque `processSync` es síncrono y no se
 * puede intercalar otra llamada en el medio.
 */
let offsetDeLineas = 0;

/**
 * Marca cada bloque de primer nivel con su **línea de origen** (`DEF-055`).
 *
 * Es lo que permite mantener la posición de lectura al cambiar de modo con
 * exactitud: sin esto solo se puede mapear por proporción entre dos alturas, y
 * eso nunca coincide —una tabla de diez filas ocupa diez líneas en markdown y
 * una caja compacta renderizada—. Con la línea a la vista, «estabas en la 214»
 * se resuelve buscando el bloque que nació en la 214.
 *
 * Solo el primer nivel: es el grano al que se desplaza, y marcar cada `<em>`
 * engordaría el HTML sin que nadie lo use.
 */
function rehypeLineas(opciones: { activo: boolean }) {
  return (tree: Parent) => {
    if (!opciones.activo) return;
    for (const hijo of tree.children as MdNode[]) {
      const el = hijo as MdNode & {
        tagName?: string;
        properties?: Record<string, unknown>;
        position?: { start?: { line?: number } };
      };
      const linea = el.position?.start?.line;
      if (el.tagName === undefined || linea === undefined) continue;
      el.properties = el.properties ?? {};
      el.properties.dataLinea = String(linea + offsetDeLineas);
    }
  };
}

/**
 * Plugin remark: `![](https://youtu.be/ID)` → el reproductor (`FUN-S-21`).
 *
 * Un embed de imagen cuyo destino es un vídeo se convierte en el iframe del
 * reproductor. La detección vive en `lib/video.ts`, que también usa el widget
 * de la vista en vivo: **una sola definición para los dos caminos**, que es la
 * lección de `FUN-L-20` —ahí cada vista tenía su copia y el embed funcionaba
 * al leer y desaparecía al editar—.
 */
function remarkVideo() {
  return (tree: Parent) => {
    visit(tree, "image", (node: MdNode, index, parent: Parent | undefined) => {
      if (!parent || index === undefined) return;
      const video = leerVideo(node.url);
      if (video === null) return;
      parent.children[index] = nodoDeVideo(video) as never;
    });
  };
}

/**
 * Plugin remark: las imágenes de `![alt](ruta)` (`DEF-126`).
 *
 * Una ruta del vault **no** se deja como `<img src="foto.png">`: el webview la
 * pediría relativa a la página de la app —no a la nota— y mostraría el ícono
 * roto, que era el defecto. Se emite un hueco que quien muestra la nota
 * rellena con la URL `asset:` (`rellenarImagenesEn`, `lib/imagenesRender.ts`),
 * porque solo él sabe de qué carpeta es la nota. Las `http(s)://` y `data:`
 * quedan como `<img>` normal; los vídeos ya los tomó `remarkVideo`.
 */
function remarkImagenes() {
  return (tree: Parent) => {
    visit(tree, "image", (node: MdNode, index, parent: Parent | undefined) => {
      if (!parent || index === undefined || !node.url) return;
      const { alt, tamano } = partirAltMarkdown(node.alt ?? "");
      if (esUrlExterna(node.url)) {
        node.alt = alt;
        if (tamano) {
          node.data ??= {};
          node.data.hProperties = {
            ...node.data.hProperties,
            width: String(tamano.ancho),
            ...(tamano.alto ? { height: String(tamano.alto) } : {}),
          };
        }
        return;
      }
      parent.children[index] = nodoDeImagen("md", node.url, alt, tamano) as never;
    });
  };
}

/**
 * El hueco de una imagen del vault: un `span` con lo escrito en sus `data-*`.
 * Mientras nadie lo rellena —una tarjeta de lienzo, por ejemplo— muestra la
 * referencia, que dice más que un recuadro vacío.
 */
function nodoDeImagen(
  forma: "wiki" | "md",
  ref: string,
  alt: string,
  tamano: Tamano | null,
): MdNode {
  const props: Record<string, string> = {
    className: "mic-img mic-img-pendiente",
    dataMicImg: ref,
    dataForma: forma,
  };
  if (alt) props.dataAlt = alt;
  if (tamano) {
    props.dataAncho = String(tamano.ancho);
    if (tamano.alto) props.dataAlto = String(tamano.alto);
  }
  return {
    type: "paragraph",
    // En `hChildren` (hast) y no en `children`: así `remarkMicelio` no pasa
    // por este texto y no convierte en etiqueta un `#` del nombre del archivo.
    data: { hName: "span", hProperties: props, hChildren: [{ type: "text", value: ref }] },
    children: [],
  };
}

/**
 * El nodo hast del reproductor, o el recuadro de reserva si no hay conexión.
 *
 * Se usa `span` y no `div` a propósito: `![](…)` vive dentro de un párrafo, y
 * un `div` ahí dentro es HTML inválido. El CSS lo hace bloque.
 */
function nodoDeVideo(video: VideoEmbebido): MdNode {
  // Sin conexión no se pide el reproductor: se muestra el enlace y el motivo,
  // que es mejor que un recuadro en blanco sin explicación. `navigator.onLine`
  // no sabe si YouTube responde, pero sí sabe que no hay red, que es el caso
  // que la spec pide atender.
  const sinRed = typeof navigator !== "undefined" && navigator.onLine === false;
  if (sinRed) {
    return {
      type: "paragraph",
      data: {
        hName: "span",
        hProperties: { className: "mic-video mic-video-caido" },
        hChildren: [
          {
            type: "element",
            tagName: "a",
            properties: { href: video.url, className: "mic-video-enlace" },
            children: [{ type: "text", value: video.url }],
          },
          {
            type: "element",
            tagName: "span",
            properties: { className: "mic-video-motivo" },
            children: [{ type: "text", value: "Sin conexión: no se pudo cargar el reproductor." }],
          },
        ],
      },
      children: [],
    };
  }
  return {
    type: "paragraph",
    data: {
      hName: "span",
      hProperties: { className: "mic-video" },
      hChildren: [
        {
          type: "element",
          tagName: "iframe",
          properties: {
            src: video.src,
            title: tituloDeVideo(video),
            // El iframe NO comparte origen con la app: sin `allow-same-origin`
            // queda en un origen opaco y no puede tocar nada de Mycelium.
            sandbox: SANDBOX_VIDEO,
            allow: ALLOW_VIDEO,
            loading: "lazy",
            referrerPolicy: "strict-origin-when-cross-origin",
            frameBorder: "0",
          },
          children: [],
        },
      ],
    },
    children: [],
  };
}

/**
 * Plugin rehype: quita del HTML todo `href`/`src` con un esquema que no sea de
 * los nuestros (`DEF-160`). Sin esto, `[a](javascript:…)` y `<javascript:…>`
 * salían como `<a href="javascript:…">` y la webview los ejecutaba al hacer
 * clic: con los comandos de Tauri al alcance de JS, eso es ejecutar código en el
 * equipo. Va al FINAL de la cadena para cubrir también lo que agregan los demás
 * plugins (vídeos, KaTeX). La regla vive en `lib/enlacesExternos.ts`.
 */
function rehypeSanearUrls() {
  return (tree: NodoHast) => sanearUrlsHast(tree);
}

/** Una dirección web (`http:` o `https:`), que se pide a la red al mostrarse. */
const esDeLaWeb = (url: unknown): url is string => typeof url === "string" && /^https?:\/\//i.test(url.trim());

/** El dominio de una dirección web, para el marcador («Imagen externa · ejemplo.com»). */
function dominioDe(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

/**
 * El marcador de una imagen o un vídeo con dirección web que no se carga solo:
 * «Imagen externa · dominio · Cargar». Lo que hace falta para cargarlo va en
 * sus `data-*`; el botón lo atiende quien muestra el HTML
 * (`cargarExternaDesdeClic`, `components/claude/conversacion/util.tsx`).
 */
function marcadorExterna(tipo: "imagen" | "video", src: string, extra: Record<string, unknown>): NodoHast {
  const texto = `${tipo === "imagen" ? "Imagen externa" : "Vídeo externo"} · ${dominioDe(src)}`;
  return {
    type: "element",
    tagName: "span",
    properties: { className: ["mic-externa"], dataMicExterna: tipo, dataSrc: src, ...extra },
    children: [
      { type: "element", tagName: "span", properties: { className: ["mic-externa-texto"] }, children: [{ type: "text", value: texto } as NodoHast] },
      {
        type: "element",
        tagName: "button",
        properties: { type: "button", className: ["mic-externa-cargar"], title: `Cargar desde ${src}` },
        children: [{ type: "text", value: "Cargar" } as NodoHast],
      },
    ],
  };
}

/**
 * Plugin rehype, solo con `imagenesRemotas: false` (el panel de Claude): las
 * imágenes y los vídeos con dirección web no se piden a la red al mostrarse;
 * quedan como un marcador que el usuario carga si quiere. Los enlaces a la web
 * llevan su destino en el `title`, para verlo antes de hacer clic. Va después
 * del saneo: solo ve direcciones ya permitidas.
 */
function rehypeExternasBajoPedido() {
  const recorrer = (nodo: NodoHast) => {
    const hijos = nodo.children;
    if (!hijos) return;
    for (let i = 0; i < hijos.length; i++) {
      const h = hijos[i];
      if (h.type !== "element") continue;
      const p = h.properties ?? {};
      if (h.tagName === "img" && esDeLaWeb(p.src)) {
        const extra: Record<string, unknown> = {};
        if (typeof p.alt === "string" && p.alt) extra.dataAlt = p.alt;
        if (p.width !== undefined) extra.dataAncho = String(p.width);
        if (p.height !== undefined) extra.dataAlto = String(p.height);
        hijos[i] = marcadorExterna("imagen", p.src.trim(), extra);
        continue;
      }
      const clases = Array.isArray(p.className) ? p.className : typeof p.className === "string" ? p.className.split(" ") : [];
      const marco = clases.includes("mic-video") ? h.children?.find((c) => c.tagName === "iframe") : undefined;
      if (marco && esDeLaWeb(marco.properties?.src)) {
        const titulo = marco.properties?.title;
        hijos[i] = marcadorExterna("video", String(marco.properties?.src).trim(), typeof titulo === "string" ? { dataTitulo: titulo } : {});
        continue;
      }
      if (h.tagName === "a" && esDeLaWeb(p.href) && p.title === undefined) {
        h.properties = { ...p, title: p.href };
      }
      recorrer(h);
    }
  };
  return (tree: NodoHast) => recorrer(tree);
}

/**
 * La cadena de plugins, en UNA sola definición. Se instancia una vez por
 * combinación: el marcado de líneas solo lo quiere la vista de lectura (en una
 * exportación a PDF o en una tarjeta de canvas esos atributos serían ruido), y
 * las imágenes web bajo pedido, solo el panel de Claude.
 */
function crearProcesador(conLineas: boolean, remotas = true) {
  return unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkMath)
    .use(remarkEstadosTarea)
    .use(remarkVideo)
    .use(remarkImagenes)
    .use(remarkMicelio)
    .use(remarkResaltado)
    .use(remarkCallouts)
    .use(remarkEmphasisStyle)
    .use(remarkRehype)
    .use(rehypeTaskCheckbox)
    .use(rehypeLineas, { activo: conLineas })
    // mermaid/excalidraw se renderizan aparte (HU-18/HU-16); no resaltarlos
    .use(rehypeHighlight, { plainText: ["mermaid", "excalidraw"] })
    .use(rehypeKatex)
    .use(rehypeSanearUrls)
    .use(remotas ? [] : [rehypeExternasBajoPedido])
    .use(rehypeStringify);
}

const processor = crearProcesador(false);
const processorConLineas = crearProcesador(true);
let processorSinRemotas: ReturnType<typeof crearProcesador> | null = null;

export type OpcionesRender = {
  /**
   * `false`: las imágenes y los vídeos con dirección web quedan como un
   * marcador «Imagen externa · dominio · Cargar» y no se piden solos (el panel
   * de Claude: el texto lo escribe un modelo, no el usuario). Por defecto, `true`.
   */
  imagenesRemotas?: boolean;
};

/** Markdown → HTML. 100% en cliente, sin llamadas al servidor (HU-01 CA10). */
export function renderMarkdown(markdown: string, opciones: OpcionesRender = {}): string {
  if (opciones.imagenesRemotas === false) {
    processorSinRemotas ??= crearProcesador(false, false);
    return String(processorSinRemotas.processSync(markdown));
  }
  return String(processor.processSync(markdown));
}

// ── Tarjeta de propiedades (FUN-M-04) ────────────────────────────────────────

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

export const escapar = (s: string): string => s.replace(/[&<>"]/g, (c) => HTML_ESCAPES[c]);

/**
 * Renderiza un valor como markdown EN LÍNEA (sin el `<p>` envolvente): así un
 * `[[enlace]]` dentro de una propiedad —o de una celda de tabla (`FUN-L-19`)—
 * se ve y navega como cualquier wikilink. El pipeline escapa el HTML, así que
 * el valor del usuario no puede inyectar.
 */
export function renderMarkdownEnLinea(md: string): string {
  return renderEnLinea(md);
}

function renderEnLinea(md: string): string {
  return renderMarkdown(md)
    .replace(/^\s*<p>/, "")
    .replace(/<\/p>\s*$/, "");
}

/** Glifo del tipo, para reconocer la propiedad de un vistazo. */
export const ICONO_TIPO: Record<TipoPropiedad, string> = {
  texto: "T",
  numero: "#",
  casilla: "☑",
  fecha: "▤",
  fechaHora: "◷",
  lista: "≡",
};

/**
 * Fecha/hora en formato local. Se construye por componentes a propósito: pasar
 * `2026-08-30` a `new Date()` la interpreta como UTC y en husos negativos se
 * muestra el día ANTERIOR.
 */
export function formatearFecha(valor: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(valor);
  if (!m) return valor;
  const d = new Date(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4] ?? "0"),
    Number(m[5] ?? "0"),
  );
  if (Number.isNaN(d.getTime())) return valor;
  return m[4] === undefined
    ? d.toLocaleDateString(undefined, { dateStyle: "medium" })
    : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * El valor de una propiedad como HTML, según su tipo. Lo usan la tarjeta de
 * lectura y el widget editable de la vista en vivo (`FUN-M-19`): el valor se ve
 * IGUAL en los dos sitios mientras no se lo está editando.
 */
export function valorPropiedadHtml(p: Propiedad): string {
  if (p.tipo === "casilla") {
    const marcado = p.valor === true ? " checked" : "";
    return `<input type="checkbox" class="mic-prop-check" disabled${marcado} aria-label="${escapar(p.clave)}">`;
  }
  if (p.tipo === "fecha" || p.tipo === "fechaHora") {
    return `<span class="mic-prop-fecha">${escapar(formatearFecha(String(p.valor)))}</span>`;
  }
  if (p.tipo === "lista") {
    const items = Array.isArray(p.valor) ? p.valor : [String(p.valor)];
    if (items.length === 0) return '<span class="mic-prop-vacio">—</span>';
    // Las etiquetas usan la píldora que ya existe y el href `#tag:`, que el
    // workspace intercepta igual que un `#tag` del cuerpo.
    if (p.clave.toLowerCase() === "tags") {
      return items
        .map(
          (t) =>
            `<a class="mic-tag-pill" href="#tag:${encodeURIComponent(t)}">#${escapar(t)}</a>`,
        )
        .join(" ");
    }
    return items.map((v) => `<span class="mic-prop-pill">${renderEnLinea(v)}</span>`).join(" ");
  }
  if (p.tipo === "numero") return `<span class="mic-prop-numero">${escapar(String(p.valor))}</span>`;
  const texto = String(p.valor);
  if (texto === "") return '<span class="mic-prop-vacio">—</span>';
  return renderEnLinea(texto);
}

/**
 * Tarjeta de propiedades que reemplaza al frontmatter en la vista de lectura y
 * en el widget de la vista en vivo. Cadena vacía si la nota no tiene bloque: no
 * debe quedar ni un hueco.
 *
 * Un bloque que Mycelium no interpreta se muestra CRUDO con su aviso — nunca se
 * reescribe ni se adivina: es preferible no tocar los metadatos de alguien antes
 * que reformatearlos mal.
 */
export function tarjetaPropiedadesHtml(texto: string): string {
  const fm = separarFrontmatter(texto);
  if (!fm.hay) return "";

  if (!fm.soportado) {
    return (
      '<div class="mic-props mic-props-nosop">' +
      `<p class="mic-props-aviso">Mycelium no interpreta este frontmatter: ${escapar(fm.motivo)}.</p>` +
      `<pre class="mic-props-crudo"><code>${escapar(fm.crudo)}</code></pre>` +
      "</div>"
    );
  }
  if (fm.props.length === 0) return "";

  const filas = fm.props
    .map(
      (p) =>
        '<div class="mic-prop" data-tipo="' +
        p.tipo +
        '"><span class="mic-prop-clave"><span class="mic-prop-icono" aria-hidden="true">' +
        ICONO_TIPO[p.tipo] +
        "</span>" +
        escapar(p.clave) +
        '</span><span class="mic-prop-valor">' +
        valorPropiedadHtml(p) +
        "</span></div>",
    )
    .join("");
  return `<div class="mic-props">${filas}</div>`;
}

/**
 * Nota completa → HTML: tarjeta de propiedades + markdown del CUERPO. Es lo que
 * deben usar la vista de lectura/dividida, el visor de la barra lateral, el
 * preview vinculado y la exportación a PDF; `renderMarkdown` a secas queda para
 * fragmentos que no son una nota entera (una tabla, un ejemplo de estilos).
 *
 * Pasarle el cuerpo y no el texto completo es lo que hace desaparecer la regla
 * horizontal del primer `---` y el `<h2>` fantasma que generaba el segundo.
 */
export function renderNota(texto: string, conLineas = false): string {
  // Los saltos, como los cuenta el editor (CodeMirror los normaliza a `\n`):
  // si no, en un archivo CRLF la posición de una casilla de tarea
  // (`data-task-pos`) se correría un carácter por línea.
  if (texto.includes("\r")) texto = texto.replace(/\r\n?/g, "\n");
  const fm = separarFrontmatter(texto);
  const cuerpo = cuerpoDe(texto, fm);
  offsetDeCaracteres = texto.length - cuerpo.length;
  try {
    if (!conLineas) return tarjetaPropiedadesHtml(texto) + renderMarkdown(cuerpo);

    // `DEF-055`: los bloques salen marcados con su línea del DOCUMENTO, no del
    // cuerpo, para que el editor pueda buscarlas tal como las numera él.
    offsetDeLineas = fm.cuerpoDesde;
    return tarjetaPropiedadesHtml(texto) + String(processorConLineas.processSync(cuerpo));
  } finally {
    offsetDeLineas = 0;
    offsetDeCaracteres = 0;
  }
}
