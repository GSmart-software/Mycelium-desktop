// La barra de consumo del panel de Claude (`FUN-XL-06`, spec § 6): cuánto falta
// para cada reinicio, corto (`DEF-227`: «reinicio 14:30 · 1m»). Prueba las
// funciones puras de `lib/claude/estado.ts` (`faltaParaReinicio`,
// `reinicioDeLimite`), sin React: minutos, horas y minutos, días y horas, menos
// de un día, menos de un minuto («1m»), el reinicio ya pasado y los redondeos
// (por minutos de reloj, nunca hacia arriba), y los textos al 80 % y al 100 %.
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

test("minutos, horas y minutos, días y horas, cortos y sin «en» (DEF-227)", () => {
  assert.equal(falta(49 * MIN), "49m");
  assert.equal(falta(45 * MIN), "45m");
  assert.equal(falta(59 * MIN), "59m");
  assert.equal(falta(60 * MIN), "1h");
  assert.equal(falta(2 * H + 10 * MIN), "2h 10m");
  assert.equal(falta(4 * H + 59 * MIN), "4h 59m");
  // Menos de un día: horas y minutos, también para la semana.
  assert.equal(falta(5 * H + 20 * MIN), "5h 20m");
  assert.equal(falta(23 * H + 59 * MIN), "23h 59m");
  // Un día o más: días y horas (los minutos se descartan).
  assert.equal(falta(D), "1d");
  assert.equal(falta(D + 2 * H), "1d 2h");
  assert.equal(falta(3 * D + 4 * H + 37 * MIN), "3d 4h");
  assert.equal(falta(6 * D + 59 * MIN), "6d");
});

test("menos de 1 min y el reinicio ya pasado son «1m»: nunca un número negativo ni un cero", () => {
  assert.equal(falta(30_000), "1m");
  assert.equal(falta(1), "1m");
  assert.equal(falta(0), "1m");
  assert.equal(falta(-5 * MIN), "1m");
  assert.equal(falta(-3 * D), "1m");
  assert.equal(E.faltaParaReinicio(Number.NaN, AHORA), "1m");
  for (let ms = -2 * H; ms < 8 * D; ms += 7 * MIN + 13_000) {
    assert.doesNotMatch(falta(ms), /-|^0/);
    assert.doesNotMatch(falta(ms), /^en /);
  }
});

test("redondeo por minutos de reloj: cuadra con la hora que se lee, nunca hacia arriba", () => {
  // Son las 18:51:50 y se reinicia a las 19:40:00: quien lee cuenta 49 min.
  const ahora = AHORA + 50_000;
  const reinicio = new Date(2026, 10, 24, 19, 40, 0, 0).getTime();
  assert.equal(E.faltaParaReinicio(reinicio, ahora), "49m");
  // Reinicio con segundos: 19:40:59 sigue siendo «reinicio 19:40».
  assert.equal(E.faltaParaReinicio(reinicio + 59_000, ahora), "49m");
  // 19:39:30 desde las 19:39:10: mismo minuto de reloj, pero todavía por delante.
  const t = new Date(2026, 10, 24, 19, 39, 10).getTime();
  assert.equal(E.faltaParaReinicio(t + 20_000, t), "1m");
  // 2 h 59 min 59 s no se redondea a 3 h.
  assert.equal(falta(2 * H + 59 * MIN + 59_000), "2h 59m");
});

test("lo que dice la barra junto a cada límite (normal, 80 %, 100 %, sin hora)", () => {
  const hoy = new Date(2026, 10, 24, 19, 40).toISOString();
  const otroDia = new Date(2026, 11, 1, 22, 0).toISOString(); // martes 2026-12-01 22:00
  assert.deepEqual(E.reinicioDeLimite({ usado: 40, reinicia: hoy }, AHORA), {
    largo: "reinicio 19:40 · 49m",
    corto: "↻ 19:40 · 49m",
  });
  assert.deepEqual(E.reinicioDeLimite({ usado: 85, reinicia: hoy }, AHORA), {
    largo: "queda poco · reinicio 19:40 · 49m",
    corto: "↻ 19:40 · 49m",
  });
  assert.deepEqual(E.reinicioDeLimite({ usado: 100, reinicia: hoy }, AHORA), {
    largo: "alcanzado · vuelve 19:40 · 49m",
    corto: "hasta 19:40 · 49m",
  });
  // La semana: otro día, días y horas.
  assert.deepEqual(E.reinicioDeLimite({ usado: 12, reinicia: otroDia }, AHORA), {
    largo: "reinicio mar 22:00 · 7d 3h",
    corto: "↻ mar · 7d 3h",
  });
  // El ejemplo del pedido: el martes a las 19:00, dentro de 1 d 2 h.
  const mar19 = new Date(2026, 10, 24, 19, 0).getTime() + 7 * D;
  assert.equal(E.reinicioDeLimite({ usado: 10, reinicia: new Date(mar19).toISOString() }, mar19 - D - 2 * H).largo, "reinicio mar 19:00 · 1d 2h");
  // Sin hora de reinicio: solo «alcanzado» si se alcanzó.
  assert.deepEqual(E.reinicioDeLimite({ usado: 30 }, AHORA), { largo: "", corto: "" });
  assert.deepEqual(E.reinicioDeLimite({ usado: 100 }, AHORA), { largo: "alcanzado", corto: "alcanzado" });
  // Ya pasó, sin lectura nueva todavía.
  assert.equal(
    E.reinicioDeLimite({ usado: 100, reinicia: new Date(2026, 10, 24, 18, 0).toISOString() }, AHORA).largo,
    "alcanzado · vuelve 18:00 · 1m",
  );
});
