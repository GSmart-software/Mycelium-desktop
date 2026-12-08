/**
 * Las referencias de una nota a los archivos que no son notas —imágenes, PDF…—
 * cuando uno de ellos cambia de ruta (`FUN-S-56`): `![[foto.png]]`,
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
  limpiarRutaMarkdown,
  resolverEmbedImagen,
  resolverRutaImagen,
  type IndiceImagenes,
} from "./imagenes";

export type Traslado = {
  de: string;
  a: string;
  /** Los archivos del vault, antes y después (`indexarArchivos`). */
  antes: IndiceImagenes;
  despues: IndiceImagenes;
};

const nombreDe = (ruta: string) => ruta.slice(ruta.lastIndexOf("/") + 1);

/** Los tramos de código, cercado o en línea: ahí una referencia es un ejemplo. */
function tramosDeCodigo(texto: string): [number, number][] {
  const tramos: [number, number][] = [];
  const re = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[^\n]*$|(?![\s\S]))|(`+)[^`\n]+?\2(?!`)/gm;
  for (let m = re.exec(texto); m !== null; m = re.exec(texto)) tramos.push([m.index, m.index + m[0].length]);
  return tramos;
}

/** A qué archivo tiene que seguir llevando, o `null` si no hay que tocarla. */
function destinoPerdido(resolver: (i: IndiceImagenes) => string | null, t: Traslado): string | null {
  const antes = resolver(t.antes);
  if (antes === null) return null;
  const esperado = antes === t.de ? t.a : antes;
  return resolver(t.despues) === esperado ? null : esperado;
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

/** Reescribe las referencias de una nota Markdown. `carpeta` es la de la nota. */
export function repararReferencias(
  texto: string,
  carpeta: string | null,
  t: Traslado,
): { texto: string; cambios: number } {
  let cambios = 0;
  const reemplazar = (entrada: string, re: RegExp, hacer: (m: RegExpMatchArray) => string | null): string => {
    const codigo = tramosDeCodigo(entrada);
    let salida = "";
    let ultimo = 0;
    for (const m of entrada.matchAll(re)) {
      const i = m.index ?? 0;
      if (codigo.some(([a, b]) => i >= a && i < b)) continue;
      const nuevo = hacer(m);
      if (nuevo === null) continue;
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
      const esperado = destinoPerdido((i) => resolverEmbedImagen(base, i), t);
      if (esperado === null) return null;
      const nombre = nombreDe(esperado);
      return !base.includes("/") && resolverEmbedImagen(nombre, t.despues) === esperado ? nombre : esperado;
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
      const esperado = destinoPerdido((i) => resolverRutaImagen(base, carpeta, i), t);
      if (esperado === null) return null;
      if (base !== url) ancla = url.slice(base.length);
      if (limpiarRutaMarkdown(base).startsWith("/")) return `/${esperado}`;
      const relativa = rutaRelativa(carpeta, esperado);
      return resolverRutaImagen(escribirUrl(relativa, false), carpeta, t.despues) === esperado ? relativa : `/${esperado}`;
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
 * Las tarjetas de archivo de un `.canvas`: `"file": "ruta"`. Se cambia solo ese
 * valor en el texto, sin volver a escribir el JSON, para no tocar su formato.
 */
export function repararLienzo(texto: string, de: string, a: string): { texto: string; cambios: number } {
  let cambios = 0;
  const r = texto.replace(/("file"\s*:\s*)("(?:[^"\\]|\\.)*")/g, (todo, clave: string, valor: string) => {
    let ruta: unknown;
    try {
      ruta = JSON.parse(valor);
    } catch {
      // esperado: un lienzo a medio escribir. Se deja como está.
      return todo;
    }
    if (ruta !== de) return todo;
    cambios++;
    return clave + JSON.stringify(a);
  });
  return { texto: r, cambios };
}
