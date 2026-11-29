import { invoke } from "@tauri-apps/api/core";

/**
 * Ctrl+V con una imagen o con archivos en el portapapeles (`FUN-S-48`): en la
 * consola escribe su ruta, como al soltar (`FUN-S-43`); en el compositor del
 * panel de Claude la agrega como adjunto. El texto se pega como siempre: esto
 * solo entra cuando el pegado **no** trae texto.
 *
 * - **Archivos copiados en el Explorador** (`CF_HDROP`): sus rutas, que lee
 *   Rust del portapapeles (`portapapeles_archivos`; la página no las conoce).
 *   Van primero: si se copió un `.png` en el Explorador, interesa ese archivo,
 *   no una copia de su imagen.
 * - **Una imagen** (Win+Shift+S, Impr Pant, Paint, el navegador): WebView2 la
 *   entrega en el evento como un PNG. Rust (`pegar_imagen`, `src/pegar.rs`)
 *   busca la captura de Recortes con los mismos píxeles y, si no la hay,
 *   guarda una copia en `.mycelium/pegados/`. Devuelve la ruta.
 */

/** La fecha y hora local como nombre de archivo: `AAAA-MM-DD_HH-MM-SS`. */
export function selloDeFecha(d: Date = new Date()): string {
  const dos = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}_${dos(d.getHours())}-${dos(d.getMinutes())}-${dos(d.getSeconds())}`;
}

/** Si una ruta es de una imagen (por la extensión): el chip la muestra distinto. */
export function esRutaDeImagen(ruta: string): boolean {
  return /\.(png|jpe?g|gif|webp|bmp)$/i.test(ruta);
}

/**
 * Atiende un `paste` si no trae texto. Devuelve `null` si trae texto (que el
 * pegado siga como siempre); si no, cancela el pegado del navegador y devuelve
 * la promesa con las rutas absolutas (vacía si no había nada que pegar).
 *
 * La imagen se toma del evento **ya**: al terminar el evento, `clipboardData`
 * se vacía.
 */
export function rutasDelPegado(ev: ClipboardEvent): Promise<string[]> | null {
  const datos = ev.clipboardData;
  if (!datos) return null;
  const texto = datos.getData("text");
  if (texto !== "") return null;
  ev.preventDefault();
  ev.stopPropagation();
  let imagen: File | null = null;
  for (const item of Array.from(datos.items)) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      imagen = item.getAsFile();
      if (imagen) break;
    }
  }
  return resolverPegado(imagen);
}

async function resolverPegado(imagen: File | null): Promise<string[]> {
  const archivos = await invoke<string[]>("portapapeles_archivos").catch(() => [] as string[]);
  if (archivos.length > 0) return archivos;
  if (!imagen) return [];
  const bytes = new Uint8Array(await imagen.arrayBuffer());
  const ruta = await invoke<string>("pegar_imagen", bytes, { headers: { "x-sello": selloDeFecha() } });
  return [ruta];
}
