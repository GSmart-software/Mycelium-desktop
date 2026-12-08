/**
 * Lo que se puede hacer con un archivo que Mycelium lista pero no indexa
 * (`FUN-S-27`): una imagen, un PDF, código, cualquier extensión. Son las
 * acciones del clic derecho de su fila en el explorador.
 *
 * No pasan por el índice —estos archivos no tienen fila en `notas`— sino directo
 * por los comandos de disco del vault (`vault_fs.rs`). El árbol se entera solo:
 * el watcher manda el cambio y `vaultStore.aplicarCambios` lo dibuja al instante
 * (`FUN-M-42`). Lo único que hay que acompañar a mano son las pestañas abiertas
 * del archivo, que se identifican por su ruta (`tabIdDeArchivo`).
 */
import {
  borrarAPapelera,
  borrarDefinitivo,
  copiarArchivo,
  moverRuta,
  sanearNombre,
  unir,
} from "@/lib/db/vaultFs";
import { avisoCaracteresReemplazados } from "@/lib/db/nombres";
import { avisarRecarga } from "@/lib/eventos";
import { refreshAllLiveViews } from "@/lib/editor/refrescoVivo";
import { exportarArchivo } from "@/lib/exportarConAviso";
import { vaciarGuardadosPendientes } from "@/lib/guardadoPendiente";
import { tabIdDeArchivo, urlDeArchivo, type OtroArchivo } from "@/lib/otrosArchivos";
import { repararReferenciasEnVault } from "@/lib/repararReferencias";
import { avisarCambioDeRuta } from "@/lib/seguirRutas";
import { avisar } from "@/stores/avisosStore";
import { useTabsStore } from "@/stores/tabsStore";
import { useVaultStore } from "@/stores/vaultStore";

/** Nombre sin la extensión (`captura.png` → `captura`; sin punto, entero). */
export function nombreSinExtension(otro: Pick<OtroArchivo, "nombre" | "extension">): string {
  return otro.extension ? otro.nombre.slice(0, -(otro.extension.length + 1)) : otro.nombre;
}

/** `.png`, o vacío si el archivo no tiene extensión. */
function sufijo(otro: Pick<OtroArchivo, "extension" | "nombre">): string {
  return otro.extension ? otro.nombre.slice(otro.nombre.length - otro.extension.length - 1) : "";
}

/** ¿Hay ya un archivo (nota u otro) con esa ruta, sin distinguir mayúsculas? */
function ocupada(ruta: string): boolean {
  const r = ruta.toLowerCase();
  const { otros, notas } = useVaultStore.getState();
  return otros.some((o) => o.ruta.toLowerCase() === r) || notas.some((n) => n.id.toLowerCase() === r);
}

/**
 * Cambia la ruta del archivo y acompaña a todo lo que la conoce: sus pestañas,
 * los fijados del tablero, el árbol y las notas que lo muestran o lo enlazan
 * (`FUN-S-56`). Que una nota no se pueda actualizar no deshace el traslado: se
 * avisa.
 */
async function trasladar(vault: string, otro: OtroArchivo, destino: string): Promise<void> {
  // Lo que se está escribiendo se guarda antes: si no, la nota abierta que usa
  // el archivo guardaría después su texto viejo.
  await vaciarGuardadosPendientes();
  const otrosAntes = useVaultStore.getState().otros.map((o) => o.ruta);
  const notasAntes = useVaultStore.getState().notas.map((n) => n.id);
  await moverRuta(vault, otro.ruta, destino);
  useTabsStore.getState().remapNota(tabIdDeArchivo(otro.ruta), tabIdDeArchivo(destino));
  const corte = destino.lastIndexOf("/");
  const movido: OtroArchivo = {
    ...otro,
    ruta: destino,
    nombre: destino.slice(corte + 1),
    carpetaId: corte === -1 ? null : destino.slice(0, corte),
  };
  const { otros, setOtros } = useVaultStore.getState();
  // El watcher también lo avisa; así las notas abiertas ya lo encuentran.
  setOtros([...otros.filter((o) => o.ruta !== otro.ruta && o.ruta !== destino), movido]);
  avisarCambioDeRuta("nota", otro.ruta, destino);
  let fallidas = 0;
  let reescritas = 0;
  try {
    const r = await repararReferenciasEnVault(new Map([[otro.ruta, destino]]), notasAntes, otrosAntes);
    avisarRecarga(r.reescritas);
    fallidas = r.fallidas.length;
    reescritas = r.reescritas.length;
  } catch (e) {
    console.warn("[referencias] no se pudieron revisar las notas:", e);
    avisar(`«${movido.nombre}» cambió de lugar, pero no se pudieron revisar las notas que lo usan.`);
    return;
  } finally {
    refreshAllLiveViews();
  }
  const notas = (n: number) => (n === 1 ? "1 nota" : `${n} notas`);
  if (fallidas > 0) avisar(`No se pudo actualizar ${notas(fallidas)} que ${fallidas === 1 ? "usa" : "usan"} «${movido.nombre}».`);
  else if (reescritas > 0) avisar(`Se actualizó «${movido.nombre}» en ${notas(reescritas)}.`);
}

/**
 * Mueve el archivo a otra carpeta (`null` = la raíz), como una nota: con Ctrl+Z
 * vuelve (`recordar`). Devuelve la ruta nueva, o `null` si ya estaba ahí.
 */
export async function moverOtro(
  vault: string,
  otro: OtroArchivo,
  destinoId: string | null,
  recordar = true,
): Promise<string | null> {
  if (otro.carpetaId === destinoId) return null;
  const destino = unir(destinoId, otro.nombre);
  if (ocupada(destino)) throw new Error(`Ya existe «${otro.nombre}» en esa carpeta.`);
  await trasladar(vault, otro, destino);
  if (recordar) useVaultStore.setState({ lastMove: { type: "otro", id: destino, prevParentId: otro.carpetaId } });
  if (destinoId) useVaultStore.getState().expandirCarpetas([destinoId]);
  return destino;
}

/**
 * Renombra el archivo **conservando su extensión**: el campo edita solo el
 * nombre, como en Obsidian, así cambiar `captura` por `portada` no puede
 * convertir un PNG en un archivo sin tipo. Devuelve la ruta nueva, o `null` si
 * no hubo cambio.
 */
export async function renombrarOtro(vault: string, otro: OtroArchivo, nombreNuevo: string): Promise<string | null> {
  const limpio = sanearNombre(nombreNuevo, nombreSinExtension(otro));
  const destino = unir(otro.carpetaId, `${limpio}${sufijo(otro)}`);
  if (destino === otro.ruta) return null;
  // En Windows `Foto.png` y `foto.png` son el mismo archivo: cambiar solo las
  // mayúsculas se permite; chocar con OTRO archivo, no.
  if (destino.toLowerCase() !== otro.ruta.toLowerCase() && ocupada(destino)) {
    throw new Error(`Ya existe «${limpio}${sufijo(otro)}» en esa carpeta.`);
  }
  await trasladar(vault, otro, destino);
  // `DEF-150 m`: el saneo cambió `: ? * …` por `-`; decirlo.
  const reemplazo = avisoCaracteresReemplazados(nombreNuevo, `${limpio}${sufijo(otro)}`);
  if (reemplazo) avisar(reemplazo);
  return destino;
}

/** Duplica el archivo junto al original: `foto 1.png`, `foto 2.png`… */
export async function duplicarOtro(vault: string, otro: OtroArchivo): Promise<string> {
  const base = nombreSinExtension(otro);
  let n = 1;
  let destino = unir(otro.carpetaId, `${base} ${n}${sufijo(otro)}`);
  while (ocupada(destino)) {
    n += 1;
    destino = unir(otro.carpetaId, `${base} ${n}${sufijo(otro)}`);
  }
  await copiarArchivo(vault, otro.ruta, destino);
  return destino;
}

/**
 * «Guardar una copia…»: el exportar de un archivo que no es nota. Se guarda
 * tal cual —los bytes, sin conversión— por el mismo camino que «Exportar como
 * .md»: «Guardar como» y la tarjeta de exportación (`FUN-M-22`). Se leen por el
 * protocolo de archivos del vault, el mismo con el que el visor los muestra.
 */
export async function guardarCopiaOtro(vault: string, otro: OtroArchivo): Promise<void> {
  await exportarArchivo({
    nombre: otro.nombre,
    extension: otro.extension,
    descripcion: otro.extension ? `Archivo .${otro.extension}` : "Archivo",
    generar: async () => {
      const respuesta = await fetch(urlDeArchivo(vault, otro.ruta));
      if (!respuesta.ok) throw new Error(`No se pudo leer «${otro.nombre}» (${respuesta.status}).`);
      return respuesta.blob();
    },
  });
}

/**
 * Elimina el archivo mandándolo a la **papelera del sistema** (la de Windows),
 * de donde se recupera. No va a la papelera de Mycelium: esa lista notas del
 * índice, y un archivo que no es nota quedaría escondido en `.mycelium/.trash`
 * sin forma de verlo ni de traerlo de vuelta desde la app. Se pasa por la
 * papelera de Mycelium solo como escala, porque `borrar_definitivo` es el comando
 * que ya sabe entregar al sistema (y caer en un borrado definitivo si el sistema
 * no tiene papelera, `DEF-046`).
 */
export async function eliminarOtro(vault: string, otro: OtroArchivo): Promise<void> {
  const enPapelera = await borrarAPapelera(vault, otro.ruta);
  await borrarDefinitivo(vault, enPapelera);
  useTabsStore.getState().closeNotaEverywhere(tabIdDeArchivo(otro.ruta));
}
