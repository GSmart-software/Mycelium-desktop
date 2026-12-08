/** Opciones de exportación a PDF (DEF-024). */
export type PdfPrintOpts = {
  /** Fondo blanco + texto negro (por defecto). Si es false, usa el fondo/tema de Mycelium. */
  fondoBlanco: boolean;
  /** Conservar los colores de acento de Mycelium en el texto/enlaces/etiquetas. */
  colores: boolean;
  /** Renderizar los callouts como cajas; si no, como cita simple. */
  callouts: boolean;
  /** Aplicar la tipografía/estilos de Mycelium; si no, documento plano y sobrio. */
  estilosMycelium: boolean;
};

/** Opciones por defecto: PDF profesional (blanco, texto negro, sin acentos). */
export const PDF_OPTS_DEFAULT: PdfPrintOpts = {
  fondoBlanco: true,
  colores: false,
  callouts: true,
  estilosMycelium: true,
};

/** CSS mínimo y sobrio (cuando NO se aplican los estilos de Mycelium). */
const PRINT_CSS_MINIMO = `
html, body { margin: 0; padding: 0; background: #ffffff; color: #141414; }
.mic-preview {
  font-family: Georgia, 'Times New Roman', serif;
  font-size: 12pt; line-height: 1.5; color: #141414; background: #ffffff;
}
.mic-preview h1, .mic-preview h2, .mic-preview h3,
.mic-preview h4, .mic-preview h5, .mic-preview h6 {
  font-weight: 700; line-height: 1.25; margin: 1.1em 0 0.4em; page-break-after: avoid;
}
.mic-preview h1 { font-size: 1.7em; } .mic-preview h2 { font-size: 1.4em; }
.mic-preview h3 { font-size: 1.2em; }
.mic-preview p { margin: 0.6em 0; }
.mic-preview a { color: #141414; text-decoration: underline; }
.mic-preview img, .mic-preview svg { max-width: 100%; height: auto; }
.mic-preview ul, .mic-preview ol { padding-left: 1.4em; margin: 0.5em 0; }
.mic-preview blockquote { margin: 0.8em 0; padding: 0.3em 1em; border-left: 3px solid #bbb; color: #333; page-break-inside: avoid; }
.mic-preview pre { background: #f4f4f4; border-radius: 4px; padding: 0.8em 1em; overflow: auto; page-break-inside: avoid; }
.mic-preview code { font-family: Consolas, monospace; font-size: 0.9em; }
.mic-preview :not(pre) > code { background: #f0f0f0; padding: 0.1em 0.3em; border-radius: 3px; }
.mic-preview table { border-collapse: collapse; width: 100%; margin: 0.8em 0; page-break-inside: avoid; }
.mic-preview th, .mic-preview td { border: 1px solid #999; padding: 0.4em 0.6em; text-align: left; }
.mic-preview th { background: #f2f2f2; }
.mic-preview hr { border: none; border-top: 1px solid #ccc; margin: 1.2em 0; }
.mic-preview .mic-callout { border-left: 3px solid #bbb; background: #f7f7f7; border-radius: 4px; padding: 0.6em 0.9em; margin: 0.8em 0; page-break-inside: avoid; }
.mic-preview .mic-excalidraw-block, .mic-preview .mermaid { page-break-inside: avoid; text-align: center; }
.mic-preview .mic-props { margin: 0 0 1.1em; padding: 0.5em 0.8em; border: 1px solid #ddd; border-radius: 4px; font-size: 0.9em; page-break-inside: avoid; }
.mic-preview .mic-prop { display: flex; gap: 0.8em; padding: 0.15em 0; }
.mic-preview .mic-prop-clave { flex: 0 0 30%; color: #555; font-weight: 600; }
.mic-preview .mic-prop-icono { display: inline-block; width: 1.2em; opacity: 0.7; }
.mic-preview .mic-props-aviso { color: #555; font-style: italic; margin: 0 0 0.4em; }
.mic-preview mark.mic-resaltado { background: #fff1a8; color: inherit; }
`;

/**
 * Lo que hace falta para imprimir **encima de los estilos de la app** (`DEF-116`).
 *
 * El PDF se arma con el CSS real de la ventana —el mismo de la vista de lectura—,
 * no con la copia reducida que había antes, que se había quedado atrás: sin los
 * colores de los títulos, los callouts por tipo ni las etiquetas en píldora. Así
 * el PDF se parece a lo que se ve, y no vuelve a desfasarse con el próximo
 * cambio de diseño.
 *
 * Ese CSS es el de una app de escritorio —una hoja con ancho máximo y márgenes
 * de pantalla— y hay que soltarlo para el papel; el alto lo suelta
 * `SOLTAR_ALTO_DE_LA_APP`. Más los saltos de página.
 */
const PRINT_SOBRE_APP = `
.mic-preview { max-width: none !important; padding: 0 !important; margin: 0 !important; }
.mic-preview h1, .mic-preview h2, .mic-preview h3,
.mic-preview h4, .mic-preview h5, .mic-preview h6 { break-after: avoid; page-break-after: avoid; }
.mic-preview pre, .mic-preview table, .mic-preview blockquote, .mic-preview .mic-callout,
.mic-preview .mic-props, .mic-preview .mermaid, .mic-preview .mic-excalidraw-block,
.mic-preview .mic-drawio-block, .mic-preview .mic-canvas-block, .mic-preview .mic-base-block {
  break-inside: avoid; page-break-inside: avoid;
}
.mic-preview img, .mic-preview svg { max-width: 100%; height: auto; }
`;

/**
 * Suelta el alto de la ventana para que el documento fluya en páginas. Va con el
 * CSS de la app **siempre**, con o sin «Estilos de Mycelium» (`DEF-170`): el
 * `html, body { height: 100%; overflow-x: hidden }` de `globals.css` hace del
 * `body` una caja con desplazamiento del alto del papel, y Chromium imprimía
 * solo esa caja —una página, lo que entraba en el scroll—. Antes vivía en
 * `PRINT_SOBRE_APP`, así que sin los estilos de Mycelium nadie lo soltaba.
 */
const SOLTAR_ALTO_DE_LA_APP = `
html, body { height: auto !important; max-width: none !important; overflow: visible !important; margin: 0 !important; }
.mic-preview { height: auto !important; overflow: visible !important; }
`;

/**
 * CSS de impresión según las opciones (DEF-024).
 *
 * El documento ya trae el CSS real de la ventana y el tema en sus atributos
 * (`DEF-116`): esto solo agrega lo del papel más las capas de las opciones.
 *
 * El `@page` va aparte, en quien arma el documento: `margin` da los márgenes por
 * página.
 */
export function buildPrintCss(o: PdfPrintOpts): string {
  const partes: string[] = [
    // Imprimir los colores TAL CUAL (`DEF-116`). Sin esto, Chromium —el motor de
    // la ventana de Mycelium— imprime en modo ahorro: no dibuja ningún fondo y
    // oscurece los colores claros del texto. Así ninguna opción de estilo se
    // veía en el PDF: el fondo del tema, la caja de los callouts, el bloque de
    // código y los colores de acento salían en blanco y negro. Las opciones de
    // `DEF-024` dependían en silencio de que el usuario tildara «Gráficos de
    // fondo» en el diálogo de impresión.
    "html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }",
  ];
  partes.push(SOLTAR_ALTO_DE_LA_APP, o.estilosMycelium ? PRINT_SOBRE_APP : PRINT_CSS_MINIMO);

  if (o.fondoBlanco) {
    if (o.estilosMycelium) {
      // El documento va con el tema CLARO (quien lo arma no pone `data-dark`):
      // el texto ya es oscuro y los estilos se leen sobre claro. Solo falta que el
      // papel sea blanco y no el crema del lienzo.
      partes.push(`html, body, .mic-preview { background: #ffffff !important; }`);
    } else {
      partes.push(`
        html, body, .mic-preview { background: #ffffff !important; color: #141414 !important; }
        .mic-preview h1, .mic-preview h2, .mic-preview h3,
        .mic-preview h4, .mic-preview h5, .mic-preview h6 { color: #141414 !important; }
        .mic-preview th { background: #f2f2f2 !important; }
        .mic-preview pre { background: #f4f4f4 !important; color: #141414 !important; }
        .mic-preview :not(pre) > code { background: #f0f0f0 !important; color: #141414 !important; }
        .mic-preview blockquote { color: #333 !important; }
      `);
    }
  }

  if (!o.colores) {
    // Sin colores DEL TEXTO: todo en la tinta. Los bordes y fondos de los
    // callouts no son texto: los decide «Estilar callouts».
    const texto = o.fondoBlanco ? "#141414" : "var(--mic-text-primary)";
    // `-webkit-text-fill-color`: los títulos en degradado (el H1 de lectura de
    // la atmósfera Aurora, `FUN-M-54`, y el de los temas con forma) pintan el
    // texto con el fondo recortado y el relleno transparente; sin esto el
    // `color` de arriba no los alcanzaba y salían en color.
    partes.push(`
      .mic-preview, .mic-preview * { color: ${texto} !important; -webkit-text-fill-color: currentColor !important; }
      .mic-preview a, .mic-preview .mic-wikilink { text-decoration: underline; }
      .mic-preview blockquote { border-left-color: #999 !important; }
    `);
  }

  if (!o.callouts) {
    partes.push(`
      .mic-preview .mic-callout {
        border: none !important; border-left: 3px solid #ccc !important;
        background: transparent !important; border-radius: 0 !important;
        padding: 0.3em 1em !important; box-shadow: none !important;
      }
    `);
  }

  return partes.join("\n");
}

/** Escapa un valor para un atributo HTML entre comillas dobles. */
const escaparAtributo = (v: string): string =>
  v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/**
 * CSS que se puede meter entre `<style>` y `</style>` de un documento armado
 * como texto (`DEF-164`).
 *
 * El parser de HTML corta un `<style>` en el primer `</style` que encuentre,
 * esté donde esté: dentro de un `content: "…"` o de un comentario también. Así
 * un snippet con `content: "</style><img src=x onerror=…>"` cerraba la hoja y
 * metía HTML propio en el documento de impresión. Se escapa **todo** `<` como
 * la secuencia `\3c ` (el escape de CSS de U+003C, con el espacio que lo termina): dentro de
 * una cadena o un `url()` es el mismo carácter, en un comentario no importa, y
 * fuera de ellos un `<` no es CSS válido de todos modos.
 */
export function cssParaHtml(css: string): string {
  return css.replace(/</g, "\\3c ");
}

/**
 * El documento completo que se imprime (`DEF-116`). Puro: recibe todo lo que
 * sale de la ventana —su CSS y los atributos de su `<html>`: el tema, la
 * atmósfera, las variables de las tipografías, las preferencias de fuente— y lo
 * arma, así se puede probar fuera de la app.
 *
 * Con «Fondo blanco» se imprime con el tema **claro** aunque la app esté en
 * oscuro: `data-dark` se descarta.
 */
export function armarDocumentoImpresion(p: {
  css: string;
  atributos: Record<string, string>;
  html: string;
  /**
   * Clases de `cssclasses` de la nota (`FUN-S-08`), ya saneadas con
   * `clasesCssDe`: van en el contenedor, como en la vista de lectura. Se
   * vuelven a filtrar acá porque terminan dentro de un atributo.
   */
  clases?: readonly string[];
  titulo: string;
  pageSize: "A4" | "Letter";
  opts: PdfPrintOpts;
}): string {
  const atributos = { ...p.atributos };
  if (p.opts.fondoBlanco) delete atributos["data-dark"];
  const attrs = Object.entries(atributos)
    .map(([k, v]) => ` ${k}="${escaparAtributo(v)}"`)
    .join("");
  return (
    `<!doctype html><html${attrs}><head><meta charset="utf-8">` +
    `<title>${escaparAtributo(p.titulo)}</title>` +
    `<style>${cssParaHtml(p.css)}</style>` +
    `<style>@page { size: ${p.pageSize}; margin: 16mm; } ${buildPrintCss(p.opts)}</style></head>` +
    `<body><div class="${["mic-preview", ...(p.clases ?? []).filter((c) => /^[A-Za-z0-9_-]+$/.test(c))].join(" ")}">${p.html}</div></body></html>`
  );
}
