/**
 * Diferencias de líneas para el panel de Claude (`FUN-XL-06`): lo que el paso de
 * una edición muestra en su hoja. Sin dependencias: el módulo corre en el entorno
 * de los hooks de Claude Code, sin Node.
 *
 * La forma es la `Diferencia` de `lib/ia/sesion/protocolo.ts`: líneas con su marca
 * (`+`, `-`, ` `), el número de línea (del archivo nuevo, o del viejo si se quitó)
 * y los totales exactos aunque la lista se recorte.
 */

/** Líneas de contexto alrededor de cada cambio. */
const CONTEXTO = 3;
/** Tope de líneas que viajan en el evento (los totales siguen siendo exactos). */
const TOPE_LINEAS = 400;
/** Por encima de este producto de líneas no se busca la subsecuencia común: se reemplaza todo. */
const TOPE_CELDAS = 2_000_000;

/** Parte un texto en líneas, sin los `\r` del final ni la línea vacía tras el último salto. */
export function dividirLineas(texto) {
  if (texto === null || texto === undefined || texto === "") return [];
  const lineas = String(texto).replace(/^﻿/, "").split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  if (lineas.length > 0 && lineas[lineas.length - 1] === "") lineas.pop();
  return lineas;
}

/** Normaliza los finales de línea a `\n` (las ediciones de Claude llegan así). */
export function normalizarFinales(texto) {
  return texto === null || texto === undefined ? texto : String(texto).replace(/\r\n/g, "\n");
}

/**
 * Operaciones de la parte que difiere: la subsecuencia común más larga por
 * programación dinámica (las ediciones de Claude son chicas). Si el tramo es muy
 * grande, todo lo viejo sale y todo lo nuevo entra.
 */
function operaciones(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((texto) => ({ tipo: "+", texto }));
  if (m === 0) return a.map((texto) => ({ tipo: "-", texto }));
  if (n * m > TOPE_CELDAS) {
    return [...a.map((texto) => ({ tipo: "-", texto })), ...b.map((texto) => ({ tipo: "+", texto }))];
  }
  // largo[i][j] = LCS de a[i..] y b[j..], en un arreglo plano.
  const ancho = m + 1;
  const largo = new Uint32Array((n + 1) * ancho);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      largo[i * ancho + j] = a[i] === b[j]
        ? largo[(i + 1) * ancho + j + 1] + 1
        : Math.max(largo[(i + 1) * ancho + j], largo[i * ancho + j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ tipo: " ", texto: a[i] });
      i++;
      j++;
    } else if (largo[(i + 1) * ancho + j] >= largo[i * ancho + j + 1]) {
      ops.push({ tipo: "-", texto: a[i++] });
    } else {
      ops.push({ tipo: "+", texto: b[j++] });
    }
  }
  while (i < n) ops.push({ tipo: "-", texto: a[i++] });
  while (j < m) ops.push({ tipo: "+", texto: b[j++] });
  return ops;
}

/**
 * La diferencia entre dos contenidos de un archivo. `viejo` en `null` es un
 * archivo nuevo. Devuelve `null` si no hay cambios.
 */
export function diferenciaDeTextos(ruta, viejo, nuevo) {
  const a = dividirLineas(normalizarFinales(viejo));
  const b = dividirLineas(normalizarFinales(nuevo));

  // Prefijo y sufijo comunes: lo que no cambió no entra en la cuenta cara.
  let prefijo = 0;
  while (prefijo < a.length && prefijo < b.length && a[prefijo] === b[prefijo]) prefijo++;
  let sufijo = 0;
  while (
    sufijo < a.length - prefijo &&
    sufijo < b.length - prefijo &&
    a[a.length - 1 - sufijo] === b[b.length - 1 - sufijo]
  ) sufijo++;

  const ops = operaciones(a.slice(prefijo, a.length - sufijo), b.slice(prefijo, b.length - sufijo));
  if (!ops.some((o) => o.tipo !== " ")) return null;

  // Todas las líneas con su número: las del prefijo y el sufijo solo hacen falta
  // como contexto, así que se toman las `CONTEXTO` más cercanas.
  const todas = [];
  for (let k = Math.max(0, prefijo - CONTEXTO); k < prefijo; k++) {
    todas.push({ tipo: " ", texto: a[k], viejo: k + 1, nuevo: k + 1 });
  }
  let nv = prefijo;
  let nn = prefijo;
  for (const op of ops) {
    if (op.tipo === " ") todas.push({ tipo: " ", texto: op.texto, viejo: ++nv, nuevo: ++nn });
    else if (op.tipo === "-") todas.push({ tipo: "-", texto: op.texto, viejo: ++nv });
    else todas.push({ tipo: "+", texto: op.texto, nuevo: ++nn });
  }
  for (let k = 0; k < Math.min(CONTEXTO, sufijo); k++) {
    todas.push({ tipo: " ", texto: a[a.length - sufijo + k], viejo: ++nv, nuevo: ++nn });
  }

  // Se queda con los cambios y `CONTEXTO` líneas alrededor de cada uno.
  const conservar = new Uint8Array(todas.length);
  todas.forEach((l, idx) => {
    if (l.tipo === " ") return;
    for (let d = Math.max(0, idx - CONTEXTO); d <= Math.min(todas.length - 1, idx + CONTEXTO); d++) conservar[d] = 1;
  });

  let agregadas = 0;
  let quitadas = 0;
  const lineas = [];
  todas.forEach((l, idx) => {
    if (l.tipo === "+") agregadas++;
    if (l.tipo === "-") quitadas++;
    if (!conservar[idx] || lineas.length >= TOPE_LINEAS) return;
    lineas.push({ tipo: l.tipo, texto: l.texto, numero: l.tipo === "-" ? l.viejo : l.nuevo });
  });

  // `total`: cuántas líneas tendría la hoja sin el tope, para decir «se muestran 400 de N».
  let total = 0;
  for (const c of conservar) total += c;
  return { ruta, lineas, agregadas, quitadas, ...(total > lineas.length ? { total } : {}) };
}

/**
 * El contenido que dejaría una edición, para mostrar la diferencia propuesta en
 * un permiso (antes de que la herramienta corra). `null` si no se puede saber.
 */
export function aplicarEdicion(viejo, ediciones) {
  if (viejo === null || viejo === undefined) return null;
  let texto = normalizarFinales(viejo);
  for (const ed of ediciones) {
    const antes = normalizarFinales(ed.old_string ?? "");
    const despues = normalizarFinales(ed.new_string ?? "");
    if (antes === "") {
      if (texto !== "") return null;
      texto = despues;
      continue;
    }
    if (!texto.includes(antes)) return null;
    texto = ed.replace_all ? texto.split(antes).join(despues) : texto.replace(antes, () => despues);
  }
  return texto;
}
