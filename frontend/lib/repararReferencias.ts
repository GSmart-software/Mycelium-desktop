/**
 * Reparar las notas y los lienzos que usan un archivo que no es Markdown cuando
 * cambian de ruta él, la nota o la carpeta de cualquiera de los dos
 * (`FUN-S-56`, `DEF-247`). Qué se reescribe lo decide `lib/referenciasArchivo.ts`
 * (puro y probado); acá se leen las notas y se guardan.
 *
 * El índice no sabe quién usa una imagen —no es una nota, no tiene
 * retroenlaces—, así que se leen los textos de una pasada (`leer_archivos`, en
 * tandas). Sin store a propósito: lo importa `vaultStore`.
 */
import { api } from "@/lib/api";
import { getVaultActual } from "@/lib/db/vaultContext";
import { crearTraslado, porRevisar, repararArchivo } from "@/lib/referenciasArchivo";

const TANDA = 200;

/** Ids de después del cambio (de antes, si se simula). */
export type ReferenciasReparadas = { reescritas: string[]; fallidas: string[] };

/**
 * `notas` y `otros`: las rutas del vault **antes** del cambio. Con `simular` no
 * escribe, y lee las notas donde están: es el alcance que decide si la IA
 * pregunta. Sin él, el cambio ya ocurrió y se leen donde quedaron.
 */
export async function repararReferenciasEnVault(
  movidos: ReadonlyMap<string, string>,
  notas: readonly string[],
  otros: readonly string[],
  simular = false,
): Promise<ReferenciasReparadas> {
  const reescritas: string[] = [];
  const fallidas: string[] = [];
  const enTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const revisar = porRevisar(movidos, notas);
  if (!enTauri || movidos.size === 0 || revisar.length === 0) return { reescritas, fallidas };
  const traslado = crearTraslado(movidos, otros, notas);
  const vault = getVaultActual();
  // Dónde está ahora → dónde estaba.
  const deAntes = new Map(revisar.map((id) => [simular ? id : (movidos.get(id) ?? id), id]));
  const ids = [...deAntes.keys()];
  const { invoke } = await import("@tauri-apps/api/core");
  for (let i = 0; i < ids.length; i += TANDA) {
    const leidas = await invoke<{ ruta_relativa: string; contenido: string }[]>("leer_archivos", {
      origen: vault,
      rutas: ids.slice(i, i + TANDA),
    });
    for (const { ruta_relativa: id, contenido } of leidas) {
      const antes = deAntes.get(id) ?? id;
      if (repararArchivo(antes, contenido, traslado).cambios === 0) continue;
      if (simular) {
        reescritas.push(id);
        continue;
      }
      const ruta = `/notas/${encodeURIComponent(id)}/contenido`;
      try {
        const actual = (await api<{ contenido: string | null }>(ruta)).contenido ?? "";
        const r = repararArchivo(antes, actual, traslado);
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
  return { reescritas, fallidas };
}
