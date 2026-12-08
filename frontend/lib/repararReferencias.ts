/**
 * Reparar las notas y los lienzos que usan un archivo que no es nota cuando ese
 * archivo se mueve o se renombra (`FUN-S-56`). Qué se reescribe lo decide
 * `lib/referenciasArchivo.ts` (puro y probado); acá se buscan las notas y se
 * guardan.
 *
 * El índice no sabe quién usa una imagen —no es una nota, no tiene
 * retroenlaces—, así que se leen los textos del vault de una pasada
 * (`leer_archivos`, en tandas) y se miran solo los que nombran el archivo.
 */
import { api } from "@/lib/api";
import { avisarRecarga } from "@/lib/eventos";
import { indexarArchivos } from "@/lib/imagenes";
import { repararLienzo, repararReferencias, type Traslado } from "@/lib/referenciasArchivo";
import { useVaultStore } from "@/stores/vaultStore";

const TANDA = 200;

export async function repararReferenciasEnVault(
  vault: string,
  de: string,
  a: string,
  rutasAntes: readonly string[],
): Promise<{ reescritas: string[]; fallidas: string[] }> {
  const traslado: Traslado = {
    de,
    a,
    antes: indexarArchivos(rutasAntes),
    despues: indexarArchivos(rutasAntes.map((r) => (r === de ? a : r))),
  };
  const arreglar = (id: string, texto: string) => {
    if (id.toLowerCase().endsWith(".canvas")) return repararLienzo(texto, de, a);
    const corte = id.lastIndexOf("/");
    return repararReferencias(texto, corte === -1 ? null : id.slice(0, corte), traslado);
  };
  // Al mover puede cambiar también a quién lleva un nombre repetido: se miran
  // las notas que nombran el archivo con el nombre de antes o con el nuevo.
  const nombres = new Set<string>();
  for (const ruta of [de, a]) {
    const nombre = ruta.slice(ruta.lastIndexOf("/") + 1).toLowerCase();
    nombres.add(nombre);
    nombres.add(encodeURI(nombre).toLowerCase());
    nombres.add(nombre.replace(/ /g, "%20"));
  }
  const ids = useVaultStore
    .getState()
    .notas.filter((n) => n.tipo === "markdown" || n.tipo === "canvas")
    .map((n) => n.id);
  const { invoke } = await import("@tauri-apps/api/core");
  const reescritas: string[] = [];
  const fallidas: string[] = [];
  for (let i = 0; i < ids.length; i += TANDA) {
    const leidas = await invoke<{ ruta_relativa: string; contenido: string }[]>("leer_archivos", {
      origen: vault,
      rutas: ids.slice(i, i + TANDA),
    });
    for (const { ruta_relativa: id, contenido } of leidas) {
      const bajo = contenido.toLowerCase();
      if (![...nombres].some((n) => bajo.includes(n)) || arreglar(id, contenido).cambios === 0) continue;
      const ruta = `/notas/${encodeURIComponent(id)}/contenido`;
      try {
        const actual = (await api<{ contenido: string | null }>(ruta)).contenido ?? "";
        const r = arreglar(id, actual);
        if (r.cambios === 0) continue;
        // `esperado`: si alguien la cambió entre medio, no se pisa (409).
        await api(ruta, { method: "PUT", body: { contenido: r.texto, esperado: actual } });
        reescritas.push(id);
      } catch (e) {
        console.warn(`[referencias] no se pudo actualizar ${id}:`, e);
        fallidas.push(id);
      }
    }
  }
  avisarRecarga(reescritas);
  return { reescritas, fallidas };
}
