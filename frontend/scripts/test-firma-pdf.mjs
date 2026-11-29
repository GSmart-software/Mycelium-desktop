// Test headless de `tieneFirmaPdf` (`lib/firmaPdf.ts`): el visor de PDF solo
// muestra lo que lleva la firma `%PDF-` en el primer KB.
//
//   node --test scripts/test-firma-pdf.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const fuente = await readFile(fileURLToPath(new URL("../lib/firmaPdf.ts", import.meta.url)), "utf8");
const { outputText } = ts.transpileModule(fuente, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { tieneFirmaPdf } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);

const bytes = (texto) => new TextEncoder().encode(texto);

test("un PDF de verdad pasa, con la firma al principio o tras basura en el primer KB", () => {
  assert.equal(tieneFirmaPdf(bytes("%PDF-1.7\n%âãÏÓ\n1 0 obj")), true);
  assert.equal(tieneFirmaPdf(bytes(" ".repeat(500) + "%PDF-1.4")), true);
  assert.equal(tieneFirmaPdf(bytes("%PDF-")), true);
});

test("HTML, vacío o la firma fuera del primer KB no pasan", () => {
  assert.equal(tieneFirmaPdf(bytes("<!DOCTYPE html><title>x</title>")), false);
  assert.equal(tieneFirmaPdf(bytes("")), false);
  assert.equal(tieneFirmaPdf(bytes("%PDF")), false);
  assert.equal(tieneFirmaPdf(bytes("%pdf-1.7")), false);
  assert.equal(tieneFirmaPdf(bytes(" ".repeat(1020) + "%PDF-1.4")), false);
});
