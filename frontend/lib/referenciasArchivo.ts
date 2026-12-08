/**
 * Las referencias de una nota a los archivos que no son Markdown —imágenes, PDF,
 * dibujos, diagramas…— cuando cambian de ruta ellos, la nota o su carpeta (`FUN-S-56`): `![[foto.png]]`,
 * `![](Adjuntos/foto.png)`, `[el informe](informe.pdf)`, y las tarjetas de un
 * lienzo. Módulo **puro**; leer y escribir las notas es de
 * `lib/repararReferencias.ts`.
 *
 * La regla es una: cada referencia tiene que llevar **al mismo archivo que
 * antes**. Se resuelve contra el vault de antes y contra el de después, y solo
 * se reescribe la que cambiaría de destino. Así `![[foto.png]]`, que busca por
 * nombre, no se toca al mover la foto; y si al moverla empieza a ganarle a otra
 * del mismo nombre, la referencia a la otra pasa a llevar su ruta.
 */
import {
  esUrlExterna,
  indexarArchivos,
  limpiarRutaMarkdown,
  resolverEmbedImagen,
  resolverRutaImagen,
  type IndiceImagenes,
} from "./imagenes";

type AntesYDespues = { antes: IndiceImagenes; despues: IndiceImagenes };

export type Traslado = {
  /** Ruta de antes → ruta de ahora, de todo lo que se movió (notas incluidas). */
  movidos: ReadonlyMap<string, string>;
  /** Lo que busca `[[…]]`: los archivos que no se indexan. Los enlaces a notas, dibujos y lienzos los repara `repararEnlaces.ts`. */
  wiki: AntesYDespues;
  /** Lo que busca `[](…)`: todo lo que no es Markdown. */
  rutas: AntesYDespues;
};

const esMarkdown = (ruta: string) => ruta.toLowerCase().endsWith(".md");
const carpetaDe = (ruta: string) => (ruta.includes("/") ? ruta.slice(0, ruta.lastIndexOf("/")) : null);

/** `otros` y `notas`: las rutas del vault **antes** del cambio. */
export function crearTraslado(
  movidos: ReadonlyMap<string, string>,
  otros: readonly string[],
  notas: readonly string[],
): Traslado {
  const par = (rutas: readonly string[]): AntesYDespues => ({
    antes: indexarArchivos(rutas),
    despues: indexarArchivos(rutas.map((r) => movidos.get(r) ?? r)),
  });
  return { movidos, wiki: par(otros), rutas: par([...otros, ...notas.filter((n) => !esMarkdown(n))]) };
}

/** Lo que cambia de ruta cuando `de` (un archivo, o una carpeta con todo lo suyo) pasa a `a`. */
export function rutasMovidas(de: string, a: string, rutas: Iterable<string>): Map<string, string> {
  const mapa = new Map<string, string>();
  for (const r of rutas) {
    if (r === de) mapa.set(r, a);
    else if (r.startsWith(`${de}/`)) mapa.set(r, a + r.slice(de.length));
  }
  return mapa;
}

/**
 * Qué archivos de texto hay que mirar: si se movió algo que no es Markdown,
 * cualquiera puede usarlo; si solo se movieron notas, bastan ellas (sus rutas
 * relativas) y los lienzos (sus tarjetas). Así mover una nota no lee el vault.
 */
export function porRevisar(movidos: ReadonlyMap<string, string>, notas: readonly string[]): string[] {
  const todas = [...movidos.keys()].some((r) => !esMarkdown(r));
  return notas.filter((n) => n.toLowerCase().endsWith(".canvas") || (esMarkdown(n) && (todas || movidos.has(n))));
}

/** Repara el texto de `id` (su ruta de **antes**), nota o lienzo. */
export function repararArchivo(id: string, texto: string, t: Traslado): { texto: string; cambios: number } {
  const antes = carpetaDe(id);
  const despues = carpetaDe(t.movidos.get(id) ?? id);
  return id.toLowerCase().endsWith(".canvas")
    ? repararLienzo(texto, antes, despues, t)
    : repararReferencias(texto, antes, despues, t);
}

const nombreDe = (ruta: string) => ruta.slice(ruta.lastIndexOf("/") + 1);

/** Los tramos de código, cercado o en línea: ahí una referencia es un ejemplo. */
function tramosDeCodigo(texto: string): [number, number][] {
  const tramos: [number, number][] = [];
  const re = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[^\n]*$|(?![\s\S]))|(`+)[^`\n]+?\2(?!`)/gm;
  for (let m = re.exec(texto); m !== null; m = re.exec(texto)) tramos.push([m.index, m.index + m[0].length]);
  return tramos;
}

/** A qué archivo tiene que seguir llevando, o `null` si no hay que tocarla. */
function destinoPerdido(antes: string | null, despues: string | null, t: Traslado): string | null {
  if (antes === null) return null;
  const esperado = t.movidos.get(antes) ?? antes;
  return despues === esperado ? null : esperado;
}

/** Prueba la referencia entera y, si no lleva a nada, sin su `#ancla` (`informe.pdf#page=2`). */
function conAncla(ref: string, hacer: (base: string) => string | null): string | null {
  const directo = hacer(ref);
  if (directo !== null) return directo;
  const i = ref.indexOf("#");
  if (i <= 0) return null;
  const r = hacer(ref.slice(0, i));
  return r === null ? null : r + ref.slice(i);
}

/** La ruta de `destino` vista desde `carpeta` (`null` = la raíz del vault). */
function rutaRelativa(carpeta: string | null, destino: string): string {
  const desde = carpeta ? carpeta.split("/") : [];
  const hasta = destino.split("/");
  let i = 0;
  while (i < desde.length && i < hasta.length - 1 && desde[i] === hasta[i]) i++;
  return [...desde.slice(i).map(() => ".."), ...hasta.slice(i)].join("/");
}

/** Una ruta escrita para ir entre los paréntesis de `[](…)`. */
function escribirUrl(ruta: string, entreAngulos: boolean): string {
  if (entreAngulos || /[()]/.test(ruta)) return `<${ruta}>`;
  // Solo lo que rompería el enlace o se leería como un escape: `á` y `ñ` quedan.
  return ruta.replace(/%/g, "%25").replace(/ /g, "%20");
}

/** Reescribe las referencias de una nota Markdown, que estaba en `carpetaAntes` y ahora está en `carpeta`. */
export function repararReferencias(
  texto: string,
  carpetaAntes: string | null,
  carpeta: string | null,
  t: Traslado,
): { texto: string; cambios: number } {
  let cambios = 0;
  const reemplazar = (entrada: string, re: RegExp, hacer: (m: RegExpMatchArray) => string | null): string => {
    // Recién al encontrar algo que cambiar: se miran muchas notas y casi ninguna cambia.
    let codigo: [number, number][] | null = null;
    let salida = "";
    let ultimo = 0;
    for (const m of entrada.matchAll(re)) {
      const i = m.index ?? 0;
      const nuevo = hacer(m);
      if (nuevo === null) continue;
      codigo ??= tramosDeCodigo(entrada);
      if (codigo.some(([a, b]) => i >= a && i < b)) continue;
      cambios++;
      salida += entrada.slice(ultimo, i) + nuevo;
      ultimo = i + m[0].length;
    }
    return salida + entrada.slice(ultimo);
  };

  // `![[destino|300]]`, `[[destino]]`.
  let r = reemplazar(texto, /(!?)\[\[([^[\]\n]+)\]\]/g, (m) => {
    const sep = /\\?\|/.exec(m[2]);
    const destino = sep ? m[2].slice(0, sep.index) : m[2];
    const nuevo = conAncla(destino.trim(), (base) => {
      const esperado = destinoPerdido(resolverEmbedImagen(base, t.wiki.antes), resolverEmbedImagen(base, t.wiki.despues), t);
      if (esperado === null) return null;
      const nombre = nombreDe(esperado);
      return !base.includes("/") && resolverEmbedImagen(nombre, t.wiki.despues) === esperado ? nombre : esperado;
    });
    return nuevo === null ? null : `${m[1]}[[${nuevo}${sep ? m[2].slice(sep.index) : ""}]]`;
  });

  // `![alt](ruta "título")`, `[texto](ruta)`.
  r = reemplazar(r, /(!?\[[^\]\n]*\]\()(<[^>\n]+>|[^)\s]+)((?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\))/g, (m) => {
    const angulos = m[2].startsWith("<");
    const url = angulos ? m[2].slice(1, -1) : m[2];
    if (esUrlExterna(url)) return null;
    let ancla = "";
    const ruta = conAncla(url, (base) => {
      const esperado = destinoPerdido(
        resolverRutaImagen(base, carpetaAntes, t.rutas.antes),
        resolverRutaImagen(base, carpeta, t.rutas.despues),
        t,
      );
      if (esperado === null) return null;
      if (base !== url) ancla = url.slice(base.length);
      if (limpiarRutaMarkdown(base).startsWith("/")) return `/${esperado}`;
      const relativa = rutaRelativa(carpeta, esperado);
      return resolverRutaImagen(escribirUrl(relativa, false), carpeta, t.rutas.despues) === esperado ? relativa : `/${esperado}`;
    });
    if (ruta === null) return null;
    const limpia = ancla ? ruta.slice(0, -ancla.length) : ruta;
    const escrita = escribirUrl(limpia, angulos);
    const conSuAncla = ancla === "" ? escrita : escrita.startsWith("<") ? `${escrita.slice(0, -1)}${ancla}>` : escrita + ancla;
    return m[1] + conSuAncla + m[3];
  });
  return { texto: r, cambios };
}

/**
 * Un `.canvas`: las tarjetas de archivo (`"file": "ruta"`, también las de notas)
 * y lo que muestran sus tarjetas de texto. Se cambia solo ese valor en el
 * texto, sin volver a escribir el JSON, para no tocar su formato.
 */
function repararLienzo(
  texto: string,
  carpetaAntes: string | null,
  carpeta: string | null,
  t: Traslado,
): { texto: string; cambios: number } {
  let cambios = 0;
  const r = texto.replace(/("(file|text)"\s*:\s*)("(?:[^"\\]|\\.)*")/g, (todo, clave: string, campo: string, crudo: string) => {
    let valor: string;
    try {
      valor = JSON.parse(crudo) as string;
    } catch {
      // esperado: un lienzo a medio escribir. Se deja como está.
      return todo;
    }
    const nuevo = campo === "file" ? (t.movidos.get(valor) ?? valor) : repararReferencias(valor, carpetaAntes, carpeta, t).texto;
    if (nuevo === valor) return todo;
    cambios++;
    return clave + JSON.stringify(nuevo);
  });
  return { texto: r, cambios };
}
