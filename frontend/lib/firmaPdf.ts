/**
 * ¿Los bytes son de un PDF? Lo pregunta el visor (`VisorPdf`) antes de
 * mostrar un archivo con extensión `.pdf`: si el contenido es otra cosa (HTML,
 * por ejemplo), no lo muestra y avisa «no es un PDF válido».
 *
 * La firma `%PDF-` puede venir tras algo de basura al principio —los lectores
 * la buscan en el primer KB—, así que se busca ahí y no solo en el byte 0.
 * Sin imports: lo prueba `scripts/test-firma-pdf.mjs` sin navegador.
 */
export function tieneFirmaPdf(bytes: Uint8Array): boolean {
  const firma = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
  const tope = Math.min(bytes.length, 1024) - firma.length;
  for (let i = 0; i <= tope; i++) {
    let ok = true;
    for (let j = 0; j < firma.length && ok; j++) ok = bytes[i + j] === firma[j];
    if (ok) return true;
  }
  return false;
}
