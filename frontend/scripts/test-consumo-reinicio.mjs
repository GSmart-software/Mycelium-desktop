// La barra de consumo del panel de Claude (`FUN-XL-06`, spec § 6): cuánto falta
// para cada reinicio, en palabras. Prueba las funciones puras de
// `lib/claude/estado.ts` (`faltaParaReinicio`, `reinicioDeLimite`), sin React:
// minutos, horas y minutos, días y horas, menos de un día, «menos de 1 min»,
// el reinicio ya pasado y los redondeos (por minutos de reloj, nunca hacia
// arriba), y los textos al 80 % y al 100 %.
//
//   node --test scripts/test-consumo-reinicio.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

/** Un módulo TS como `data:` importable, con sus importaciones de `@/` cambiadas por otras `data:`. */
async function fuente(ruta, mapa = {}) {
  const codigo = await readFile(fileURLToPath(new URL(ruta, import.meta.url)), "utf8");
  let { outputText } = ts.transpileModule(codigo, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  for (const [especificador, url] of Object.entries(mapa)) outputText = outputText.split(`"${especificador}"`).join(`"${url}"`);
  return `data:text/javascript,${encodeURIComponent(outputText)}`;
}
const E = await import(await fuente("../lib/claude/estado.ts", { "@/lib/ia/sesion/formato": await fuente("../lib/ia/sesion/formato.ts") }));

const MIN = 60_000;
const H = 60 * MIN;
const D = 24 * H;
/** Una hora local fija: el martes 2026-11-24 a las 18:51:00. */
const AHORA = new Date(2026, 10, 24, 18, 51, 0, 0).getTime();
const falta = (ms, ahora = AHORA) => E.faltaParaReinicio(ahora + ms, ahora);

test("minutos, horas y minutos, días y horas", () => {
  assert.deepEqual(falta(49 * MIN), { largo: "en 49 min", corto: "49 min" });
  assert.deepEqual(falta(59 * MIN), { largo: "en 59 min", corto: "59 min" });
  assert.deepEqual(falta(60 * MIN), { largo: "en 1 h", corto: "1 h" });
  assert.deepEqual(falta(2 * H + 15 * MIN), { largo: "en 2 h 15 min", corto: "2 h 15 min" });
  assert.deepEqual(falta(4 * H + 59 * MIN), { largo: "en 4 h 59 min", corto: "4 h 59 min" });
  // Menos de un día: horas y minutos, también para la semana.
  assert.deepEqual(falta(5 * H + 20 * MIN), { largo: "en 5 h 20 min", corto: "5 h 20 min" });
  assert.deepEqual(falta(23 * H + 59 * MIN), { largo: "en 23 h 59 min", corto: "23 h 59 min" });
  // Un día o más: días y horas (los minutos se descartan).
  assert.deepEqual(falta(D), { largo: "en 1 d", corto: "1 d" });
  assert.deepEqual(falta(3 * D + 4 * H + 37 * MIN), { largo: "en 3 d 4 h", corto: "3 d 4 h" });
  assert.deepEqual(falta(6 * D + 59 * MIN), { largo: "en 6 d", corto: "6 d" });
});

test("menos de 1 min, el reinicio ya pasado y nunca un número negativo", () => {
  assert.deepEqual(falta(30_000), { largo: "en menos de 1 min", corto: "< 1 min" });
  assert.deepEqual(falta(1), { largo: "en menos de 1 min", corto: "< 1 min" });
  assert.deepEqual(falta(0), { largo: "en un momento", corto: "ahora" });
  assert.deepEqual(falta(-5 * MIN), { largo: "en un momento", corto: "ahora" });
  assert.deepEqual(falta(-3 * D), { largo: "en un momento", corto: "ahora" });
  assert.deepEqual(E.faltaParaReinicio(Number.NaN, AHORA), { largo: "en un momento", corto: "ahora" });
  for (let ms = -2 * H; ms < 8 * D; ms += 7 * MIN + 13_000) assert.doesNotMatch(falta(ms).largo, /-/);
});

test("redondeo por minutos de reloj: cuadra con la hora que se lee, nunca hacia arriba", () => {
  // Son las 18:51:50 y se reinicia a las 19:40:00: quien lee cuenta 49 min.
  const ahora = AHORA + 50_000;
  const reinicio = new Date(2026, 10, 24, 19, 40, 0, 0).getTime();
  assert.equal(E.faltaParaReinicio(reinicio, ahora).corto, "49 min");
  // Reinicio con segundos: 19:40:59 sigue siendo «a las 19:40».
  assert.equal(E.faltaParaReinicio(reinicio + 59_000, ahora).corto, "49 min");
  // 19:39:30 desde las 19:39:10: mismo minuto de reloj, pero todavía por delante.
  const t = new Date(2026, 10, 24, 19, 39, 10).getTime();
  assert.equal(E.faltaParaReinicio(t + 20_000, t).corto, "< 1 min");
  // 2 h 59 min 59 s no se redondea a 3 h.
  assert.equal(falta(2 * H + 59 * MIN + 59_000).corto, "2 h 59 min");
});

test("lo que dice la barra junto a cada límite (normal, 80 %, 100 %, sin hora)", () => {
  const hoy = new Date(2026, 10, 24, 19, 40).toISOString();
  const otroDia = new Date(2026, 11, 1, 22, 0).toISOString(); // martes 2026-12-01 22:00
  assert.deepEqual(E.reinicioDeLimite({ usado: 40, reinicia: hoy }, AHORA), {
    largo: "se reinicia a las 19:40 · en 49 min",
    corto: "↻ 19:40 · 49 min",
  });
  assert.deepEqual(E.reinicioDeLimite({ usado: 85, reinicia: hoy }, AHORA), {
    largo: "queda poco · se reinicia a las 19:40 · en 49 min",
    corto: "↻ 19:40 · 49 min",
  });
  assert.deepEqual(E.reinicioDeLimite({ usado: 100, reinicia: hoy }, AHORA), {
    largo: "alcanzado · vuelve a las 19:40 · en 49 min",
    corto: "hasta 19:40 · 49 min",
  });
  // La semana: otro día, días y horas.
  assert.deepEqual(E.reinicioDeLimite({ usado: 12, reinicia: otroDia }, AHORA), {
    largo: "se reinicia el mar 22:00 · en 7 d 3 h",
    corto: "↻ mar · 7 d 3 h",
  });
  // Sin hora de reinicio: solo «alcanzado» si se alcanzó.
  assert.deepEqual(E.reinicioDeLimite({ usado: 30 }, AHORA), { largo: "", corto: "" });
  assert.deepEqual(E.reinicioDeLimite({ usado: 100 }, AHORA), { largo: "alcanzado", corto: "alcanzado" });
  // Ya pasó, sin lectura nueva todavía.
  assert.equal(
    E.reinicioDeLimite({ usado: 100, reinicia: new Date(2026, 10, 24, 18, 0).toISOString() }, AHORA).largo,
    "alcanzado · vuelve a las 18:00 · en un momento",
  );
});
