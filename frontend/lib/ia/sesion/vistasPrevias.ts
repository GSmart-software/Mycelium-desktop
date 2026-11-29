/**
 * Las vistas previas de la conversación con Claude (`FUN-XL-06`): qué
 * imágenes y PDF del vault aparecen en un paso o en un globo, para mostrarlos
 * como miniatura bajo él.
 *
 * Módulo **puro** —sin store, sin DOM, sin Tauri— para poder probarlo sin
 * navegador (`scripts/test-vistas-previas.mjs`). Resuelve con las mismas
 * reglas que los embeds de una nota (`lib/imagenes.ts`, `DEF-126`): `![[x]]`
 * por nombre con pista de carpeta, `![](ruta)` desde la raíz del vault (el
 * globo no tiene carpeta) o por nombre si es un nombre suelto.
 *
 * > [!important] Solo archivos que existen y están DENTRO del vault
 * > Una ruta absoluta fuera del vault, o una relativa que sube por encima de
 * > él (`../`), no da vista previa: no se lee nada fuera de su carpeta (el
 * > protocolo `asset:` tampoco lo serviría). Lo que no existe en la lista de
 * > archivos del vault (`vaultStore.otros`) se queda como texto o enlace.
 */
import {
  normalizarRuta,
  resolverEmbedImagen,
  resolverRutaImagen,
  type IndiceImagenes,
} from "@/lib/imagenes";

/** Lo que se muestra como imagen. `svg` va dentro de un `<img>`/canvas: sin scripts. */
export const EXT_IMAGEN_PREVIA: ReadonlySet<string> = new Set([
  "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif",
]);

export type TipoPrevia = "imagen" | "pdf";

/** Una vista previa: un archivo del vault y de qué tipo es. */
export type Previa = { ruta: string; tipo: TipoPrevia };

/** Extensión en minúsculas y sin punto del último segmento. */
function extension(ruta: string): string {
  const nombre = ruta.slice(Math.max(ruta.lastIndexOf("/"), ruta.lastIndexOf("\\")) + 1);
  const punto = nombre.lastIndexOf(".");
  return punto <= 0 ? "" : nombre.slice(punto + 1).toLowerCase();
}

/** ¿Imagen, PDF o nada? Por la extensión. */
export function tipoDePrevia(ruta: string): TipoPrevia | null {
  const ext = extension(ruta.trim());
  if (ext === "pdf") return "pdf";
  return EXT_IMAGEN_PREVIA.has(ext) ? "imagen" : null;
}

/**
 * El índice de los archivos con vista previa del vault, con la misma forma
 * que el de las imágenes de las notas (así se reúsan sus resolutores). Se arma
 * con las rutas relativas POSIX de `vaultStore.otros`.
 */
export function indexarPrevias(rutas: readonly string[]): IndiceImagenes {
  const porRuta = new Map<string, string>();
  const porNombre = new Map<string, string[]>();
  for (const ruta of rutas) {
    if (tipoDePrevia(ruta) === null) continue;
    porRuta.set(ruta.toLowerCase(), ruta);
    const nombre = ruta.slice(ruta.lastIndexOf("/") + 1).toLowerCase();
    const lista = porNombre.get(nombre);
    if (lista) lista.push(ruta);
    else porNombre.set(nombre, [ruta]);
  }
  return { porRuta, porNombre };
}

/** ¿Una ruta absoluta (de Windows, UNC o POSIX) o un `file://`? */
function esAbsoluta(ruta: string): boolean {
  return /^(?:[a-z]:[\\/]|[\\/]|file:\/\/)/i.test(ruta);
}

/**
 * Una ruta como la escribe Claude (absoluta o relativa, con `\` o `/`) a ruta
 * relativa POSIX dentro del vault, o `null` si queda fuera. No mira si existe.
 *
 * `vault` es la carpeta del vault, absoluta. Las mayúsculas no cuentan (disco
 * de Windows).
 */
export function rutaRelativaAlVault(ruta: string, vault: string): string | null {
  let r = ruta.trim().replace(/\\/g, "/");
  if (r === "" || (/^[a-z][a-z0-9+.-]*:\/\//i.test(r) && !/^file:\/\//i.test(r))) return null;
  // La forma de Git Bash (`/c/Trabajo/…`) de una ruta de Windows, si el vault es de Windows.
  if (/^[a-z]:/i.test(vault.trim())) r = r.replace(/^\/([a-z])\//i, "$1:/");
  if (/^file:\/\//i.test(r)) {
    r = r.replace(/^file:\/\/(?:localhost)?\/?/i, "");
    try {
      r = decodeURIComponent(r);
    } catch {
      return null;
    }
    // `file:///C:/x` → `C:/x`; `file:///home/x` → `/home/x`.
    if (!/^[a-z]:\//i.test(r)) r = `/${r}`;
  }
  if (/^[a-z]:\//i.test(r) || r.startsWith("/")) {
    const base = vault.trim().replace(/\\/g, "/").replace(/\/+$/, "");
    if (base === "") return null;
    // Se normaliza ANTES de comparar: `C:/vault/../otro/x.png` no está adentro.
    const abs = normalizarAbsoluta(r);
    const raiz = normalizarAbsoluta(base);
    if (abs === null || raiz === null) return null;
    const a = abs.toLowerCase();
    const b = raiz.toLowerCase();
    if (!a.startsWith(`${b}/`)) return null;
    return normalizarRuta(abs.slice(raiz.length + 1));
  }
  return normalizarRuta(r.replace(/^\.\//, ""));
}

/** Resuelve `.` y `..` de una ruta absoluta conservando su raíz (`C:` o `/`). */
function normalizarAbsoluta(ruta: string): string | null {
  const m = /^([a-z]:)?\/+(.*)$/i.exec(ruta);
  if (!m) return null;
  const resto = m[2] === "" ? "" : normalizarRuta(m[2]);
  if (m[2] !== "" && resto === null) return null;
  return `${m[1] ?? ""}/${resto ?? ""}`.replace(/\/$/, "") || "/";
}

/** Una mención encontrada en un texto, antes de resolverla. */
export type Mencion = { forma: "wiki" | "md" | "ruta"; ref: string };

const EXT_RE = "(?:png|jpe?g|gif|webp|svg|bmp|avif|pdf)";

/**
 * Cuánto de un texto se mira para buscar menciones: las vistas previas son de
 * lo que Claude nombra al escribir, no de un volcado entero. Con el tope (y el
 * texto de un enlace acotado a 500 caracteres) la búsqueda tarda poco con
 * cualquier texto, por largo o raro que sea.
 */
export const TOPE_ESCANEO = 20_000;

/**
 * Las menciones a imágenes y PDF de un texto de Claude, en orden y sin
 * repetir: `![[x.png]]` y `[[x.pdf]]`, `![alt](ruta)` y `[texto](ruta)`, y las
 * rutas sueltas (también entre comillas invertidas, que admiten espacios).
 */
export function mencionesEnTexto(texto: string): Mencion[] {
  const salida: Mencion[] = [];
  const vistos = new Set<string>();
  const sumar = (forma: Mencion["forma"], ref: string) => {
    const limpio = ref.trim();
    if (!limpio || tipoDePrevia(limpio) === null) return;
    const clave = `${forma}\u0000${limpio.toLowerCase()}`;
    if (vistos.has(clave)) return;
    vistos.add(clave);
    salida.push({ forma, ref: limpio });
  };
  // Lo que ya se reconoció se tapa, para que la búsqueda de rutas sueltas no lo cuente dos veces.
  let resto = texto.length > TOPE_ESCANEO ? texto.slice(0, TOPE_ESCANEO) : texto;
  const tapar = (re: RegExp, alHallar: (m: RegExpExecArray) => void) => {
    resto = resto.replace(re, (...args) => {
      const m = args.slice(0, -2) as unknown as RegExpExecArray;
      alHallar(m);
      return " ".repeat((args[0] as string).length);
    });
  };
  // `![[x]]` y `[[x]]`: sin alias (`|…`) ni ancla (`#…`).
  tapar(/!?\[\[([^[\]\n]+)\]\]/g, (m) => sumar("wiki", m[1].split(/\\?\|/)[0].split("#")[0]));
  // `![alt](ruta)` y `[texto](ruta)`, con `<ruta con espacios>` y título opcional.
  // Las partes van acotadas y sin los caracteres que abren otro enlace: así un
  // texto con miles de `[` o `[a](` se recorre una vez, no una por cada uno.
  tapar(/!?\[[^[\]\n]{0,500}\]\((<[^<>\n]{1,1000}>|[^()[\]<\s]{1,1000})(?:\s+(?:"[^"]*"|'[^']*'))?\)/g, (m) => {
    const ref = m[1].startsWith("<") ? m[1].slice(1, -1) : m[1];
    sumar("md", ref);
  });
  // Entre comillas invertidas: puede tener espacios.
  tapar(new RegExp("`([^`\\n]+\\." + EXT_RE + ")`", "gi"), (m) => sumar("ruta", m[1]));
  // Rutas sueltas: sin espacios, terminadas en una extensión conocida.
  const suelta = new RegExp(
    "(?:^|[\\s(\"'«“])((?:[a-z]:)?[^\\s()<>\"'«»“”`|*?]*\\." + EXT_RE + ")(?=$|[\\s)\"'»”.,;:!?])",
    "gi",
  );
  for (let m = suelta.exec(resto); m !== null; m = suelta.exec(resto)) sumar("ruta", m[1]);
  return salida;
}

/**
 * Una mención resuelta contra el vault: la ruta relativa del archivo que
 * existe, o `null`. Una URL de afuera (`http(s)://`, `data:`) no cuenta: no es
 * un archivo del vault.
 */
export function resolverMencion(m: Mencion, vault: string, indice: IndiceImagenes): string | null {
  if (/^(?:https?:|data:|blob:|asset:)/i.test(m.ref.trim())) return null;
  if (m.forma === "wiki") {
    // Un `[[C:\…]]` no es la forma de Mycelium: se trata como ruta.
    if (esAbsoluta(m.ref)) return resolverMencion({ forma: "ruta", ref: m.ref }, vault, indice);
    return resolverEmbedImagen(m.ref, indice);
  }
  let ref = m.ref;
  if (m.forma === "md") {
    try {
      ref = decodeURI(ref);
    } catch {
      // Un `%` suelto es parte del nombre.
    }
  }
  const rel = rutaRelativaAlVault(ref, vault);
  if (rel === null) {
    // En un enlace markdown, `/x.png` es desde la raíz del vault (como en una nota).
    if (m.forma === "md" && /^\/(?!\/)/.test(ref) && !/^\/[a-z]\//i.test(ref)) return resolverRutaImagen(ref, null, indice);
    return null;
  }
  // Absoluta: o está en esa ruta exacta, o no es este archivo.
  if (esAbsoluta(ref)) return indice.porRuta.get(rel.toLowerCase()) ?? null;
  return resolverRutaImagen(rel, null, indice);
}

/** Las vistas previas de un texto de Claude, resueltas y sin repetir. */
export function previasDeTexto(texto: string, vault: string, indice: IndiceImagenes): Previa[] {
  const salida: Previa[] = [];
  const vistos = new Set<string>();
  for (const m of mencionesEnTexto(texto)) {
    const ruta = resolverMencion(m, vault, indice);
    if (ruta === null || vistos.has(ruta)) continue;
    vistos.add(ruta);
    salida.push({ ruta, tipo: tipoDePrevia(ruta)! });
  }
  return salida;
}

/** Lo de un paso que importa para su vista previa (subconjunto de `Paso`). */
export type PasoPrevia = {
  clase: string;
  objeto?: string;
  salida?: string;
  estado: string;
  especial?: string;
};

/**
 * Las vistas previas de un paso del rastro:
 * - **leer / editar / escribir**: el archivo que es su objeto;
 * - **ejecutar**: las rutas **con carpeta** que el comando o su salida nombran
 *   (`--out Adjuntos/grafico.png`, «Guardado en C:\…\x.png»). Un nombre suelto
 *   no cuenta: un `ls` lista nombres de todo el vault y daría ruido.
 * Un paso negado, con error o en curso no tiene (el archivo puede no estar aún).
 */
export function previasDePaso(p: PasoPrevia, vault: string, indice: IndiceImagenes): Previa[] {
  if (p.especial || p.estado !== "ok") return [];
  if (p.clase === "leer" || p.clase === "editar" || p.clase === "escribir") {
    if (!p.objeto || tipoDePrevia(p.objeto) === null) return [];
    const ruta = resolverMencion({ forma: "ruta", ref: p.objeto }, vault, indice);
    // El objeto de un paso es una ruta, no un nombre a buscar: sin carpeta, solo en la raíz.
    if (ruta === null) return [];
    if (!/[\\/]/.test(p.objeto) && ruta.includes("/")) return [];
    return [{ ruta, tipo: tipoDePrevia(ruta)! }];
  }
  if (p.clase === "ejecutar") {
    const texto = `${p.objeto ?? ""}\n${p.salida ?? ""}`;
    const salida: Previa[] = [];
    const vistos = new Set<string>();
    for (const m of mencionesEnTexto(texto)) {
      if (m.forma !== "ruta" || !/[\\/]/.test(m.ref)) continue;
      const ruta = resolverMencion(m, vault, indice);
      if (ruta === null || vistos.has(ruta)) continue;
      vistos.add(ruta);
      salida.push({ ruta, tipo: tipoDePrevia(ruta)! });
    }
    return salida;
  }
  return [];
}

/**
 * Cuántas páginas tiene un PDF, leyendo su texto crudo (latin1): el mayor
 * `/Count` de un nodo `/Type /Pages` o, si no hay, cuántos `/Type /Page`.
 * `null` si no se puede saber (los objetos van comprimidos en un flujo).
 *
 * Un solo recorrido, en orden: cada `<<` abre un diccionario y cada `>>` lo
 * cierra; un `/Type /Pages` y su `/Count` cuentan si están en el mismo. Tarda
 * lo mismo con cualquier contenido (corre en el hilo de la ventana con hasta
 * `MAX_BYTES_PDF` de texto), y solo mira los primeros `TOPE_PDF` caracteres.
 */
export function paginasDePdf(crudoEntero: string): number | null {
  const crudo = crudoEntero.length > TOPE_PDF ? crudoEntero.slice(0, TOPE_PDF) : crudoEntero;
  let max = 0;
  let hojas = 0;
  const pila: { pages: boolean; count: number }[] = [];
  let hondos = 0; // los `<<` más allá del tope de la pila
  const marca = /<<|>>|\/Type\s{0,16}\/Page(s?)(?![a-zA-Z])|\/Count\s{1,16}(\d{1,9})/g;
  for (let m = marca.exec(crudo); m !== null; m = marca.exec(crudo)) {
    const t = m[0];
    if (t === "<<") {
      // Un PDF roto (o un flujo binario) puede abrir sin cerrar: la pila no crece sin fin.
      if (pila.length >= 256) hondos++;
      else pila.push({ pages: false, count: 0 });
    } else if (t === ">>") {
      if (hondos > 0) {
        hondos--;
        continue;
      }
      const d = pila.pop();
      if (d?.pages && d.count > max) max = d.count;
    } else if (m[2] !== undefined) {
      const tope = hondos ? undefined : pila[pila.length - 1];
      if (tope) tope.count = Number(m[2]);
    } else if (m[1] === "s") {
      const tope = hondos ? undefined : pila[pila.length - 1];
      if (tope) tope.pages = true;
    } else {
      hojas++;
    }
  }
  if (max > 0) return max;
  return hojas > 0 ? hojas : null;
}

/** Hasta dónde se lee el texto de un PDF para contar sus páginas. */
export const TOPE_PDF = 4 * 1024 * 1024;
