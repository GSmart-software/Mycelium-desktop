/**
 * Papelera (HU-23 CA6–10). Portado de `VaultRepository` + `VaultEndpoints`:
 * enviar a papelera con ruta original, listar (con purga de expiradas), recuperar
 * (al directorio original o a la raíz si ya no existe) y borrar permanentemente.
 * El archivo vive en `.mycelium/.trash/` mientras está en la papelera; la fila de
 * `notas` se conserva (con su id = ruta original) para poder recuperarlo.
 */
import { execute, select } from "./client";
import { ftsBorrar } from "./ftsIndice";
import { reResolverTitulos } from "./enlacesIndice";
import { respaldarPapelera } from "./estadoVault";
import { DbError } from "./errors";
import type { PapeleraResponse } from "./types";
import { ahoraIso, buildRutaLookup, nuevoId, rutaDe } from "./util";
import { getVaultActual } from "./vaultContext";
import { indexarNotaADemanda, tituloDeRuta } from "./indexer";
import {
  basenameDe,
  borrarAPapelera,
  borrarDefinitivo,
  extDe,
  nombreNotaLibre,
  rekeyIndice,
  restaurarDePapelera,
  rutaOcupada,
  unir,
} from "./vaultFs";

/** Días que una nota permanece en la papelera antes de purgarse (HU-23 CA7). */
const RETENCION_DIAS = 30;

/** `DELETE /notas/{id}` → papelera. */
export async function borrarNota(id: string): Promise<void> {
  const notas = await select<{ vault_id: string; carpeta_id: string | null; titulo: string }>(
    "SELECT vault_id, carpeta_id, titulo FROM notas WHERE id = ?",
    [id],
  );
  if (notas.length === 0) throw new DbError(404, "La nota no existe.");

  const yaEn = await select<{ nota_id: string }>(
    "SELECT nota_id FROM papelera WHERE nota_id = ?",
    [id],
  );
  if (yaEn.length > 0) throw new DbError(400, "La nota ya está en la papelera.");

  const { vault_id, carpeta_id } = notas[0];
  const carpetas = await select<{ id: string; padre_id: string | null; nombre: string }>(
    "SELECT id, padre_id, nombre FROM carpetas WHERE vault_id = ?",
    [vault_id],
  );
  const rutas = buildRutaLookup(carpetas);
  const now = ahoraIso();

  // Mover el archivo a la papelera de disco (`.mycelium/.trash`) y guardar en
  // `ruta_papelera` dónde quedó para poder restaurarlo. La fila `notas` del índice
  // SE CONSERVA (con su id = ruta original) para poder recuperarla.
  const vault = getVaultActual();
  const rutaPapelera = await borrarAPapelera(vault, id);
  await execute(
    "INSERT INTO papelera (id, nota_id, ruta_original, carpeta_original_id, eliminado_en, ruta_papelera) VALUES (?, ?, ?, ?, ?, ?)",
    [nuevoId(), id, rutaDe(rutas, carpeta_id), carpeta_id, now, rutaPapelera],
  );
  // Los enlaces que llegaban a ella pasan a su homónima, si hay, o a rotos
  // (`FUN-L-25`): una nota en la papelera no es destino, como antes en el grafo.
  await reResolverTitulos([notas[0].titulo], [id]);
  // El registro también va a `.mycelium/papelera.json` (`DEF-107`): sin él,
  // reconstruir el índice deja el archivo en `.trash` sin forma de recuperarlo.
  await respaldarPapelera();
}

/** `GET /vaults/{id}/papelera` (purga expiradas primero). */
export async function listarPapelera(vaultId: string): Promise<PapeleraResponse> {
  await purgarExpiradas(vaultId);
  const items = await select<{
    nota_id: string;
    titulo: string;
    ruta_original: string;
    eliminado_en: string;
  }>(
    `SELECT p.nota_id, n.titulo, p.ruta_original, p.eliminado_en
     FROM papelera p JOIN notas n ON n.id = p.nota_id
     WHERE n.vault_id = ?
     ORDER BY p.eliminado_en DESC`,
    [vaultId],
  );
  return { items };
}

/**
 * `POST /notas/{id}/recuperar`. Restaura al directorio original o a la raíz (CA8)
 * y devuelve la ruta donde quedó.
 *
 * Nunca reemplaza lo que ocupa el destino: si el índice ya tiene otra nota ahí
 * (la homónima de la raíz), se elige un nombre libre antes; y si lo ocupado es
 * solo el disco (un archivo creado por otro programa en la ruta original
 * mientras esta estaba en la papelera), Rust lo detecta al restaurar y deja lo
 * restaurado con el primer nombre libre.
 */
export async function recuperarNota(id: string): Promise<string> {
  const vault = getVaultActual();
  const entry = await select<{ carpeta_original_id: string | null; ruta_papelera: string | null }>(
    "SELECT carpeta_original_id, ruta_papelera FROM papelera WHERE nota_id = ?",
    [id],
  );
  if (entry.length === 0) throw new DbError(404, "La nota no está en la papelera.");

  let carpetaOriginal = entry[0].carpeta_original_id;
  if (carpetaOriginal !== null) {
    const existe = await select<{ id: string }>("SELECT id FROM carpetas WHERE id = ?", [
      carpetaOriginal,
    ]);
    if (existe.length === 0) carpetaOriginal = null;
  }

  // Reconstruir la ruta destino: carpeta original (si sigue existiendo) o raíz,
  // con el mismo nombre de archivo. Mover el archivo de la papelera de vuelta.
  let destino = unir(carpetaOriginal, basenameDe(id));
  if (destino !== id && (await rutaOcupada(destino, id))) {
    // La caída a la raíz choca con otra nota del índice: un nombre libre.
    const ext = extDe(destino);
    destino = (await nombreNotaLibre(carpetaOriginal, tituloDeRuta(destino), ext)).id;
  }
  let quedo = destino;
  if (entry[0].ruta_papelera) {
    quedo = await restaurarDePapelera(vault, entry[0].ruta_papelera, destino);
  }
  await execute("DELETE FROM papelera WHERE nota_id = ?", [id]);
  if (quedo !== id) {
    // La carpeta original ya no existe (va a la raíz) o el destino estaba
    // ocupado (va con otro nombre): su id (=ruta) cambia, hay que recodificarla.
    const fila = await select<{ titulo: string; tipo: string }>("SELECT titulo, tipo FROM notas WHERE id = ?", [id]);
    const mismoNombre = basenameDe(quedo) === basenameDe(id);
    await rekeyIndice(
      [],
      [
        {
          oldId: id,
          newId: quedo,
          newCarpetaId: carpetaOriginal,
          newTitulo: (mismoNombre ? fila[0]?.titulo : undefined) ?? tituloDeRuta(quedo),
        },
      ],
    );
    if (quedo !== destino) {
      // Rust encontró el destino ocupado en el disco. Mientras esta estaba en la
      // papelera, el watcher pudo volcar en su fila el contenido del archivo
      // nuevo (comparten ruta): se releen los dos desde el disco.
      const tipo = fila[0]?.tipo ?? "markdown";
      await indexarNotaADemanda(vault, quedo, tipo);
      if (destino === id) await indexarNotaADemanda(vault, id, tipo);
    }
  } else {
    await execute("UPDATE notas SET carpeta_id = ?, actualizado_en = ? WHERE id = ?", [
      carpetaOriginal,
      ahoraIso(),
      id,
    ]);
    // Vuelve a ser destino (`FUN-L-25`); por el camino de arriba lo hace `rekeyIndice`.
    const fila = await select<{ titulo: string }>("SELECT titulo FROM notas WHERE id = ?", [id]);
    if (fila.length > 0) await reResolverTitulos([fila[0].titulo], [id]);
  }
  await respaldarPapelera();
  return quedo;
}

/** `DELETE /notas/{id}/permanente`. */
export async function borrarPermanente(id: string): Promise<void> {
  const vault = getVaultActual();
  const entry = await select<{ ruta_papelera: string | null }>(
    "SELECT ruta_papelera FROM papelera WHERE nota_id = ?",
    [id],
  );
  if (entry.length === 0) {
    throw new DbError(400, "Solo se pueden eliminar permanentemente notas en la papelera.");
  }

  // Borrar de disco el archivo que está en `.mycelium/.trash`.
  if (entry[0].ruta_papelera) {
    await borrarDefinitivo(vault, entry[0].ruta_papelera);
  }

  await execute("DELETE FROM papelera WHERE nota_id = ?", [id]);
  await ftsBorrar([id]);
  // contenidos y propiedades se borran en cascada (FK ON DELETE CASCADE).
  await execute("DELETE FROM notas WHERE id = ?", [id]);
  await respaldarPapelera();
}

/** Purga permanente de notas con más de 30 días en la papelera (HU-23 CA7). */
export async function purgarExpiradas(vaultId: string): Promise<string[]> {
  const cutoff = new Date(Date.now() - RETENCION_DIAS * 24 * 60 * 60 * 1000).toISOString();
  const expiradas = await select<{ nota_id: string }>(
    `SELECT p.nota_id FROM papelera p JOIN notas n ON n.id = p.nota_id
     WHERE n.vault_id = ? AND p.eliminado_en < ?`,
    [vaultId, cutoff],
  );
  for (const { nota_id } of expiradas) {
    await borrarPermanente(nota_id);
  }
  return expiradas.map((e) => e.nota_id);
}
