// La mención `@` del compositor del panel de Claude (`DEF-241`).
//
//   node --test scripts/test-mencion.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const texto = await readFile(fileURLToPath(new URL("../lib/ia/sesion/mencion.ts", import.meta.url)), "utf8");
const { outputText } = ts.transpileModule(texto, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
const { mencionEn } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

test("de corrido, con y sin espacios", () => {
  assert.deepEqual(mencionEn("@"), { consulta: "", desde: 0, dudosa: false });
  assert.deepEqual(mencionEn("mira @plan"), { consulta: "plan", desde: 5, dudosa: false });
  assert.deepEqual(mencionEn("mira @plan de rie"), { consulta: "plan de rie", desde: 5, dudosa: true });
  assert.deepEqual(mencionEn("uno\n@dos"), { consulta: "dos", desde: 4, dudosa: false });
});

test("entre comillas: abiertas y cerradas", () => {
  assert.deepEqual(mencionEn('@"'), { consulta: "", desde: 0, dudosa: false });
  assert.deepEqual(mencionEn('mira @"plan de rie'), { consulta: "plan de rie", desde: 5, dudosa: false });
  assert.deepEqual(mencionEn('mira @"plan de riego"'), { consulta: "plan de riego", desde: 5, dudosa: false });
});

test("lo que no es una mención", () => {
  for (const t of ["", "ana@correo.com", "@ hola", "@plan\nde", '@"plan" y', "@" + "a b".repeat(40)]) assert.equal(mencionEn(t), null, t);
  // La última arroba es la que vale.
  assert.equal(mencionEn("@uno y @dos").consulta, "dos");
});
