/**
 * «Llevar al vault» del tablero del panel de Claude (`FUN-XL-06`, spec § 5.4) y
 * «Exportar» el tablero a una nota (§ 5.6, § 10): el puente entre la memoria de
 * trabajo de la sesión y la memoria de largo plazo, que es el vault.
 *
 * «Escribirla tal cual» la escribe **Mycelium**, sin tokens: con la Espora de
 * decisión o de aprendizaje si el vault la tiene (si no, una plantilla mínima),
 * enlazando las notas que la sesión tocó, y la agrega al mapa de su carpeta si
 * hay uno. «Que la escriba Claude» es otra cosa: una orden `/vault-recordar`
 * a la sesión (la manda el componente).
 */
import { api, ApiError } from "@/lib/api";
import { refreshAllLiveViews } from "@/lib/editor/refrescoVivo";
import { sustituirVariables } from "@/lib/esporas";
import { asegurarCarpeta, leerEspora, listarEsporas } from "@/lib/esporasVault";
import { todosLosPasos, type VistaSesion } from "@/lib/ia/sesion/modelo";
import type { Anotacion, Decision, Pendiente, TableroSesion } from "@/lib/ia/sesion/tablero";
import { useAuthStore } from "@/stores/authStore";
import { useGraphStore } from "@/stores/graphStore";
import { useVaultStore } from "@/stores/vaultStore";

const token = () => useAuthStore.getState().accessToken;

export type Llevable = Decision | Anotacion;

const fecha = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** El título de una nota del vault por su ruta (el del árbol, o el nombre sin extensión). */
export function tituloDe(ruta: string): string {
  const n = useVaultStore.getState().notas.find((x) => x.id === ruta);
  if (n) return n.titulo;
  const base = ruta.slice(ruta.lastIndexOf("/") + 1);
  const punto = base.lastIndexOf(".");
  return punto > 0 ? base.slice(0, punto) : base;
}

/** Las notas `.md` que la sesión editó o creó (para enlazarlas), sin repetir. */
export function notasTocadas(vista: VistaSesion | undefined): string[] {
  if (!vista) return [];
  const notas = useVaultStore.getState().notas;
  const rutas = new Set<string>();
  for (const p of todosLosPasos(vista.pasos).sort((a, b) => a.inicio - b.inicio)) {
    if ((p.clase !== "editar" && p.clase !== "escribir") || !p.objeto) continue;
    const r = p.objeto.replace(/\\/g, "/");
    if (notas.some((n) => n.id === r && n.tipo === "markdown")) rutas.add(r);
  }
  return [...rutas];
}

/** Un título corto a partir del texto: la primera frase, sin lo que no puede ir en un nombre. */
export function tituloPropuesto(texto: string): string {
  const frase = texto.split(/(?<=[.:;!?])\s|\n/)[0] ?? texto;
  const limpio = frase.replace(/[.:;!?]+$/, "").replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim();
  if (limpio.length <= 70) return limpio;
  const corte = limpio.slice(0, 70);
  return corte.slice(0, corte.lastIndexOf(" ") > 30 ? corte.lastIndexOf(" ") : 70).trim();
}

/**
 * La carpeta propuesta: una decisión va a `docs/decisiones/` (o cualquier
 * `decisiones/`); una anotación, a la carpeta de aprendizajes si existe. Si no
 * hay, la raíz (`""`).
 */
export function carpetaPropuesta(tipo: Llevable["tipo"]): string {
  const carpetas = useVaultStore.getState().carpetas.map((c) => c.id);
  const patron = tipo === "decision" ? /(^|\/)decisiones$/i : /(^|\/)aprendizajes?$/i;
  const preferida = tipo === "decision" ? "docs/decisiones" : "docs/aprendizajes";
  if (carpetas.includes(preferida)) return preferida;
  return carpetas.filter((c) => patron.test(c)).sort((a, b) => a.length - b.length)[0] ?? "";
}

/** La primera línea de la vista previa: «Decisión del 2026-11-28, tomada en la sesión «…».». */
export function lineaOrigen(item: Llevable, tituloSesion: string): string {
  return item.tipo === "decision"
    ? `Decisión del ${fecha(item.creado)}, tomada en la sesión «${tituloSesion}».`
    : `Anotación del ${fecha(item.creado)}, de la sesión «${tituloSesion}».`;
}

/** El cuerpo que se escribe: origen, texto, el porqué y los enlaces a lo tocado. */
export function cuerpoDe(item: Llevable, tituloSesion: string, tocadas: readonly string[]): string {
  const l = [`> [!info] ${lineaOrigen(item, tituloSesion)}`, "", item.texto];
  if (item.tipo === "decision" && item.porque) l.push("", `**Por qué:** ${item.porque}`);
  if (tocadas.length > 0) {
    l.push("", "## Relacionadas", "");
    for (const r of tocadas) l.push(`- [[${tituloDe(r)}]]`);
  }
  return l.join("\n");
}

/** La Espora del vault para ese tipo, si hay: «Decisión…» o «Aprendizaje…». */
function esporaPara(tipo: Llevable["tipo"]) {
  const patron = tipo === "decision" ? /^decisi[oó]n/i : /^aprendizaje/i;
  return listarEsporas().find((e) => patron.test(e.titulo)) ?? null;
}

async function escribirContenido(id: string, contenido: string): Promise<void> {
  await api(`/notas/${encodeURIComponent(id)}/contenido`, { method: "PUT", token: token(), body: { contenido } });
}

/**
 * Agrega a una nota que ya existe sin pisar lo que haya en disco: lee el
 * archivo tal como está ahora (no la copia del índice, que va detrás del
 * watcher) y escribe con esa base como `esperado`, la huella con la que el
 * resto de la app no pisa cambios de afuera. Si el archivo cambió en el medio
 * (409), vuelve a leer e intenta una vez más; si vuelve a cambiar, falla con
 * un mensaje para el usuario. `cambio` devuelve el texto nuevo, o `null` si no
 * hay nada que agregar.
 */
async function agregarSinPisar(id: string, cambio: (previo: string) => string | null): Promise<void> {
  for (let intento = 0; intento < 2; intento++) {
    const r = await api<{ contenido: string | null }>(`/notas/${encodeURIComponent(id)}/contenido?origen=disco`, { token: token() });
    if (r.contenido === null || r.contenido === undefined) throw new Error("La nota ya no está en el vault.");
    const nuevo = cambio(r.contenido);
    if (nuevo === null) return;
    try {
      await api(`/notas/${encodeURIComponent(id)}/contenido`, {
        method: "PUT",
        token: token(),
        body: { contenido: nuevo, esperado: r.contenido },
      });
      return;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
    }
  }
  throw new Error("La nota cambió mientras se agregaba (alguien la está editando). Vuelve a intentarlo en un momento.");
}

/** Agrega `[[titulo]]` al mapa de la carpeta (una nota «Mapa…», «Índice…» o «… MOC»), si hay y no lo tiene. */
async function agregarAlMapa(carpeta: string, idNota: string, titulo: string): Promise<string | null> {
  const mapa = useVaultStore
    .getState()
    .notas.find(
      (n) =>
        n.id !== idNota &&
        n.tipo === "markdown" &&
        (n.carpetaId ?? "") === carpeta &&
        (/^(mapa|índice|indice)\b/i.test(n.titulo) || /\bMOC$/i.test(n.titulo)),
    );
  if (!mapa) return null;
  await agregarSinPisar(mapa.id, (texto) =>
    texto.includes(`[[${titulo}]]`) || texto.includes(`[[${titulo}|`) ? null : `${texto.replace(/\s*$/, "")}\n- [[${titulo}]]\n`,
  );
  return mapa.id;
}

function despuesDeEscribir() {
  useGraphStore.getState().markStale();
  refreshAllLiveViews();
}

/**
 * «Escribirla tal cual» como nota nueva. Devuelve la ruta de la nota creada
 * (para la marca «En el vault») y si se agregó a un mapa.
 */
export async function escribirNotaNueva(
  item: Llevable,
  titulo: string,
  carpeta: string,
  tituloSesion: string,
  tocadas: readonly string[],
): Promise<{ ruta: string; mapa: string | null }> {
  let destino = carpeta.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  // `asegurarCarpeta` devuelve la ruta real: la carpeta que ya existe, si solo
  // cambian las mayúsculas.
  if (destino) destino = await asegurarCarpeta(destino);
  const id = await useVaultStore.getState().createNota(destino || null, "markdown", titulo.trim() || tituloPropuesto(item.texto));
  const final = useVaultStore.getState().notas.find((n) => n.id === id)?.titulo ?? tituloDe(id);
  const espora = esporaPara(item.tipo);
  const cuerpo = cuerpoDe(item, tituloSesion, tocadas);
  const contenido = espora
    ? `${sustituirVariables(await leerEspora(espora.id), { titulo: final }).replace(/\s*$/, "")}\n\n${cuerpo}\n`
    : `${cuerpo}\n`;
  await escribirContenido(id, contenido);
  const mapa = await agregarAlMapa(destino, id, final).catch(() => null);
  despuesDeEscribir();
  return { ruta: id, mapa };
}

/** «Escribirla tal cual» agregándola al final de una nota existente. */
export async function agregarANota(item: Llevable, idNota: string, tituloSesion: string, tocadas: readonly string[]): Promise<string> {
  const encabezado = item.tipo === "decision" ? `## Decisión del ${fecha(item.creado)}` : `## Anotación del ${fecha(item.creado)}`;
  const agregado = `${encabezado}\n\n${cuerpoDe(item, tituloSesion, tocadas).replace("## Relacionadas", "**Relacionadas:**")}\n`;
  await agregarSinPisar(idNota, (previo) => `${previo.replace(/\s*$/, "")}\n\n${agregado}`);
  despuesDeEscribir();
  return idNota;
}

/** Busca una nota del vault por título o ruta (la de una propuesta de la IA). */
export function notaPorNombre(nombre: string): string | null {
  const n = nombre.replace(/^\[\[|\]\]$/g, "").split("|")[0].trim();
  const notas = useVaultStore.getState().notas;
  return (
    notas.find((x) => x.id === n)?.id ??
    notas.find((x) => x.titulo.toLowerCase() === n.toLowerCase() && x.tipo === "markdown")?.id ??
    null
  );
}

/**
 * Exporta el tablero a una nota nueva en la raíz (§ 5.6): «En curso», decisiones,
 * anotaciones, fijados, «Para comprobar», los pendientes abiertos y las notas tocadas, como
 * `[[enlaces]]`. Devuelve su ruta.
 */
export async function exportarTablero(
  t: TableroSesion,
  pendientes: readonly Pendiente[],
  tituloSesion: string,
  tocadas: readonly string[],
): Promise<string> {
  const vivo = <T extends { descartado?: number }>(x: T) => x.descartado === undefined;
  const hoy = fecha(Date.now());
  const l = [`> [!info] Tablero de la sesión «${tituloSesion}», exportado el ${hoy}.`, ""];
  const dec = t.decisiones.filter(vivo);
  const ano = t.anotaciones.filter(vivo);
  const fij = t.fijados.filter(vivo);
  if (t.enCurso) l.push("## En curso", "", t.enCurso.texto, "");
  if (dec.length) {
    l.push("## Decisiones", "");
    for (const d of dec) l.push(`- ${d.texto}${d.porque ? ` — porque: ${d.porque}` : ""}${d.enVault ? ` (en [[${tituloDe(d.enVault)}]])` : ""}`);
    l.push("");
  }
  if (ano.length) {
    l.push("## Anotaciones", "");
    for (const a of ano) l.push(`- ${a.texto}${a.enVault ? ` (en [[${tituloDe(a.enVault)}]])` : ""}`);
    l.push("");
  }
  if (fij.length) {
    l.push("## Fijados", "");
    for (const f of fij) {
      if (f.tipo === "fijado_nota") l.push(`- [[${tituloDe(f.ruta)}]]${f.motivo ? ` — ${f.motivo}` : ""}`);
      else l.push(`- > ${f.extracto.replace(/\n+/g, " ")}`);
    }
    l.push("");
  }
  const pc = (t.comprobaciones ?? []).filter(vivo);
  if (pc.length) {
    l.push("## Para comprobar", "");
    for (const c of pc) {
      const marca = c.resultado === "ok" ? "[x] ✓" : c.resultado === "falla" ? "[x] ✗" : "[ ]";
      l.push(`- ${marca} ${c.titulo ? `${c.titulo}: ` : ""}${c.texto}${c.comentario ? ` — ${c.comentario}` : ""}`);
    }
    l.push("");
  }
  const abiertos = pendientes.filter((p) => vivo(p) && !p.hecho);
  if (abiertos.length) {
    l.push("## Pendientes abiertos", "");
    for (const p of abiertos) l.push(`- [ ] ${p.texto}`);
    l.push("");
  }
  if (tocadas.length) {
    l.push("## Notas que tocó la sesión", "");
    for (const r of tocadas) l.push(`- [[${tituloDe(r)}]]`);
    l.push("");
  }
  const titulo = `Sesión ${tituloPropuesto(tituloSesion)} ${hoy}`;
  const id = await useVaultStore.getState().createNota(null, "markdown", titulo);
  await escribirContenido(id, l.join("\n"));
  despuesDeEscribir();
  return id;
}
