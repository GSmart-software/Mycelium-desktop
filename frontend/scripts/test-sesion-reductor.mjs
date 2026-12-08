// El reductor de sesiones del panel de Claude (`FUN-XL-06`): cada evento del
// protocolo se aplica a la vista de la sesión (globos, rastro, compuertas,
// agentes, plan, consumo y la línea de actividad), sin efectos.
//
//   node --test scripts/test-sesion-reductor.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const aUrl = (codigo) => `data:text/javascript,${encodeURIComponent(codigo)}`;

async function fuente(ruta, mapa = {}) {
  const texto = await readFile(fileURLToPath(new URL(ruta, import.meta.url)), "utf8");
  let { outputText } = ts.transpileModule(texto, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  for (const [especificador, url] of Object.entries(mapa)) {
    outputText = outputText.split(`"${especificador}"`).join(`"${url}"`);
  }
  return aUrl(outputText);
}

const formatoUrl = await fuente("../lib/ia/sesion/formato.ts");
const modeloUrl = await fuente("../lib/ia/sesion/modelo.ts");
const F = await import(formatoUrl);
const { vistaVacia, pasoDe, todosLosPasos } = await import(modeloUrl);
const R = await import(await fuente("../lib/ia/sesion/reductor.ts", { "./modelo": modeloUrl, "./formato": formatoUrl }));
const { sesionDemo } = await import(await fuente("../lib/ia/sesion/demo.ts"));

const T0 = Date.UTC(2026, 10, 28, 17, 20, 0);
const nueva = (id = "s1") => vistaVacia(id, T0);
const hola = (sesion = "s1", ts = T0) => ({
  tipo: "hola", sesion, ts, protocolo: "1.0.0", servicio: "claude-code", version_adaptador: "1.0.0",
  capacidades: ["conversacion", "herramientas", "permisos"], modelo: "Opus 4.5", titulo: "Prueba",
});
const aplicar = (eventos, v = nueva()) => R.reducirTodos(v, eventos);

test("la sesión de demostración se reduce entera, con todo en su lugar", () => {
  const v = aplicar(sesionDemo("s1", T0));
  assert.equal(v.titulo, "Procesar la bandeja");
  assert.equal(v.modelo, "Opus 4.5");
  assert.equal(v.estado, "esperando_permiso");
  assert.equal(v.actividad.clase, "permiso");
  assert.equal(v.actividad.verbo, "Esperando tu permiso");
  assert.match(v.actividad.objeto, /git commit/);
  assert.deepEqual(v.permisosPendientes, ["perm1"]);
  const tipos = v.elementos.map((e) => e.tipo);
  assert.deepEqual(tipos.slice(0, 3), ["marca", "usuario", "pasos"]); // día, usuario, «Pensó»
  assert.ok(tipos.includes("ia"));
  assert.equal(tipos[tipos.length - 1], "permiso");
  // Los pasos del agente no van a la conversación principal.
  const enConversacion = v.elementos.filter((e) => e.tipo === "pasos").flatMap((e) => e.pasos);
  assert.ok(!enConversacion.includes("a1p1"));
  assert.ok(pasoDe(v.pasos, "a1p1"));
  assert.equal(v.agentes.a1.estado, "terminado");
  assert.equal(v.agentes.a1.pasos, 4);
  assert.deepEqual(pasoDe(v.pasos, "p3").agentes, ["a1", "a2"]);
  // El plan, con su paso en el rastro.
  assert.equal(v.plan.length, 3);
  const pPlan = todosLosPasos(v.pasos).find((p) => p.especial === "plan");
  assert.deepEqual(pPlan.plan, { total: 3, posicion: 2, primero: true });
  // El consumo.
  assert.equal(v.consumo.contexto, 38);
  // La edición, en «Cambios».
  assert.deepEqual(R.cambiosDeSesion(v).map((c) => [c.ruta, c.agregadas, c.quitadas]), [["docs/Bugs_errores_y_defectos.md", 3, 0]]);
});

test("un evento de otra sesión no cambia nada (ni la identidad)", () => {
  const v = aplicar([hola()]);
  const otra = R.reducir(v, { ...hola("otra"), titulo: "Otra" });
  assert.equal(otra, v);
});

test("paso_fin sin inicio se ignora sin romper", () => {
  const v = aplicar([hola(), { tipo: "paso_fin", sesion: "s1", ts: T0 + 5, turno: "t1", paso: "x", ok: true }]);
  assert.equal(pasoDe(v.pasos, "x"), undefined);
  assert.equal(v.elementos.length, 0);
  assert.equal(v.estado, "quieta");
});

test("un texto en varios deltas es un solo globo que crece; la línea dice «Escribiendo»", () => {
  let v = aplicar([
    hola(),
    { tipo: "mensaje_usuario", sesion: "s1", ts: T0 + 1, turno: "t1", texto: "Hola" },
    { tipo: "turno_inicio", sesion: "s1", ts: T0 + 2, turno: "t1" },
    { tipo: "texto", sesion: "s1", ts: T0 + 3, turno: "t1", bloque: "b1", delta: "Uno, " },
    { tipo: "texto", sesion: "s1", ts: T0 + 4, turno: "t1", bloque: "b1", delta: "dos" },
  ]);
  const globos = v.elementos.filter((e) => e.tipo === "ia");
  assert.equal(globos.length, 1);
  assert.equal(globos[0].texto, "Uno, dos");
  assert.equal(globos[0].completo, false);
  assert.equal(v.estado, "escribiendo");
  assert.equal(v.actividad.clase, "escribiendo");
  assert.equal(v.actividad.desde, T0 + 3); // desde el primer delta, no el último
  const antes = v.elementos[0];
  v = R.reducir(v, { tipo: "texto", sesion: "s1", ts: T0 + 5, turno: "t1", bloque: "b1", delta: ".", fin: true });
  assert.equal(v.elementos.find((e) => e.tipo === "ia").texto, "Uno, dos.");
  assert.equal(v.elementos.find((e) => e.tipo === "ia").completo, true);
  assert.equal(v.elementos[0], antes, "lo que no cambió conserva su identidad");
  assert.equal(v.estado, "pensando");
});

test("pasos seguidos forman un rastro; un globo lo corta", () => {
  const v = aplicar([
    hola(),
    { tipo: "turno_inicio", sesion: "s1", ts: T0, turno: "t1" },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 1, turno: "t1", paso: "p1", herramienta: "Read", clase: "leer", objeto: "a.md" },
    { tipo: "paso_fin", sesion: "s1", ts: T0 + 2, turno: "t1", paso: "p1", ok: true },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 3, turno: "t1", paso: "p2", herramienta: "Read", clase: "leer", objeto: "b.md" },
    { tipo: "texto", sesion: "s1", ts: T0 + 4, turno: "t1", bloque: "b", delta: "Hola", fin: true },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 5, turno: "t1", paso: "p3", herramienta: "Bash", clase: "ejecutar", objeto: "npm test" },
  ]);
  const rastros = v.elementos.filter((e) => e.tipo === "pasos");
  assert.deepEqual(rastros.map((r) => r.pasos), [["p1", "p2"], ["p3"]]);
  assert.equal(v.estado, "ejecutando");
  assert.equal(v.actividad.verbo, "Ejecutando");
  assert.equal(v.actividad.objeto, "npm test");
  assert.equal(v.actividad.desde, T0 + 5);
  assert.deepEqual(v.actividad.destino, { tipo: "paso", id: "p3" });
  assert.equal(F.textoActividad(v.actividad), "Ejecutando npm test");
});

test("un permiso resuelto vuelve la línea a lo que estaba y deja la compuerta respondida", () => {
  let v = aplicar([
    hola(),
    { tipo: "turno_inicio", sesion: "s1", ts: T0, turno: "t1" },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 1, turno: "t1", paso: "p1", herramienta: "Bash", clase: "ejecutar", objeto: "git commit" },
    { tipo: "permiso_pedido", sesion: "s1", ts: T0 + 2, turno: "t1", permiso: "k1", paso: "p1", pedido: { herramienta: "Bash", clase: "ejecutar", resumen: "git commit" } },
  ]);
  assert.equal(v.estado, "esperando_permiso");
  assert.equal(v.actividad.tono, "aviso");
  v = R.reducir(v, { tipo: "permiso_resuelto", sesion: "s1", ts: T0 + 3, permiso: "k1", decision: "permitir", por: "usuario" });
  assert.deepEqual(v.permisosPendientes, []);
  const c = v.elementos.find((e) => e.tipo === "permiso");
  assert.equal(c.estado, "permitido");
  assert.equal(c.por, "usuario");
  assert.equal(v.estado, "ejecutando");
  assert.equal(v.actividad.desde, T0 + 1);
});

test("un agente: sus eventos van a él; la línea espera a los agentes; al terminar, vuelve", () => {
  let v = aplicar([
    hola(),
    { tipo: "turno_inicio", sesion: "s1", ts: T0, turno: "t1" },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 1, turno: "t1", paso: "task", herramienta: "Task", clase: "agente" },
    { tipo: "agente_inicio", sesion: "s1", ts: T0 + 2, agente: "a1", padre_paso: "task", tipo_agente: "Explore", tarea: "Buscar" },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 3, turno: "t1", paso: "ap", herramienta: "Read", clase: "leer", objeto: "docs/X.md", agente: "a1" },
    { tipo: "texto", sesion: "s1", ts: T0 + 4, turno: "t1", bloque: "b", delta: "del agente", fin: true, agente: "a1" },
  ]);
  assert.equal(v.elementos.filter((e) => e.tipo === "ia").length, 0, "el texto del agente no va a la sesión");
  assert.equal(v.agentes.a1.elementos.filter((e) => e.tipo === "ia").length, 1);
  assert.equal(v.agentes.a1.pasos, 1);
  assert.equal(v.estado, "esperando_agentes");
  assert.equal(v.actividad.verbo, "Esperando a 1 agente");
  assert.equal(v.actividad.desde, T0 + 2);
  v = R.reducir(v, { tipo: "paso_inicio", sesion: "s1", ts: T0 + 5, turno: "t1", paso: "ap2", herramienta: "Read", clase: "leer", objeto: "docs/Y.md", agente: "a1" });
  assert.equal(v.actividad.agente.tipo, "Explore");
  assert.equal(F.textoActividad(v.actividad), "Esperando a 1 agente · Explore está leyendo Y");
  v = R.reducir(v, { tipo: "agente_fin", sesion: "s1", ts: T0 + 9000, agente: "a1", ok: true, pasos: 4, duracion_ms: 9000 });
  assert.equal(v.agentes.a1.estado, "terminado");
  assert.equal(v.agentes.a1.actividad.verbo, "Terminó");
  assert.equal(v.agentes.a1.elementos.at(-1).texto, "Devolvió el resultado a la sesión · 4 pasos · 9 s");
  assert.equal(v.estado, "ejecutando", "vuelve al paso Task en curso");
  // Terminado, queda en la conversación donde terminó (DEF-222): un paso del rastro.
  const fin = pasoDe(v.pasos, "fin-agente:a1:" + (T0 + 9000));
  assert.equal(fin.especial, "agente_fin");
  assert.deepEqual(fin.agentes, ["a1"]);
  assert.equal(fin.texto, "Explore");
  assert.equal(fin.objeto, "Buscar");
  assert.equal(fin.resumen, "4 pasos · 9 s");
  assert.equal(fin.turno, "t1");
  const ultimo = v.elementos.at(-1);
  assert.equal(ultimo.tipo, "pasos");
  assert.deepEqual(ultimo.pasos, ["task", fin.id], "en el rastro del turno, después de lo que ya estaba");
  assert.ok(!v.elementos.some((e) => e.tipo === "pasos" && e.pasos.includes("ap")), "los pasos del agente siguen fuera");
});

test("un agente que termina con la sesión quieta, o dos veces (retomado), queda donde terminó cada vez (DEF-222)", () => {
  let v = aplicar([
    hola(),
    { tipo: "mensaje_usuario", sesion: "s1", ts: T0, turno: "t1", texto: "Lanza uno en segundo plano" },
    { tipo: "turno_inicio", sesion: "s1", ts: T0, turno: "t1" },
    { tipo: "agente_inicio", sesion: "s1", ts: T0 + 1, agente: "a1", tipo_agente: "general-purpose", tarea: "Atlas" },
    { tipo: "turno_fin", sesion: "s1", ts: T0 + 2, turno: "t1", motivo: "terminado" },
    { tipo: "agente_fin", sesion: "s1", ts: T0 + 5000, agente: "a1", ok: false, pasos: 1 },
  ]);
  const ult = v.elementos.at(-1);
  assert.equal(ult.tipo, "pasos", "después de la marca del fin del turno");
  assert.equal(v.elementos.at(-2).tipo, "marca");
  const p = pasoDe(v.pasos, ult.pasos[0]);
  assert.equal(p.estado, "error");
  assert.equal(p.resumen, "1 paso · 5 s");
  assert.equal(p.turno, "t1");
  v = aplicar(
    [
      { tipo: "agente_inicio", sesion: "s1", ts: T0 + 6000, agente: "a1", tipo_agente: "general-purpose", tarea: "Atlas" },
      { tipo: "agente_fin", sesion: "s1", ts: T0 + 9000, agente: "a1", ok: true, pasos: 3 },
      // Repetido (el mismo evento dos veces): no se duplica.
      { tipo: "agente_fin", sesion: "s1", ts: T0 + 9000, agente: "a1", ok: true, pasos: 3 },
    ],
    v,
  );
  const fines = todosLosPasos(v.pasos).filter((x) => x.especial === "agente_fin");
  assert.equal(fines.length, 2);
});

test("un turno interrumpido deja la marca y corta lo que estaba en curso", () => {
  const v = aplicar([
    hola(),
    { tipo: "turno_inicio", sesion: "s1", ts: T0, turno: "t1" },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 1, turno: "t1", paso: "p1", herramienta: "Bash", clase: "ejecutar", objeto: "npm test" },
    { tipo: "turno_fin", sesion: "s1", ts: T0 + 2000, turno: "t1", motivo: "interrumpido" },
  ]);
  const m = v.elementos.at(-1);
  assert.equal(m.tipo, "marca");
  assert.equal(m.clase, "interrumpido");
  assert.equal(m.texto, "Interrumpido por ti");
  assert.equal(pasoDe(v.pasos, "p1").cortado, true);
  assert.equal(v.estado, "quieta");
  assert.equal(v.actividad.verbo, "Interrumpido por ti");
});

test("«Enviar ahora» hace que la marca diga para qué se interrumpió", () => {
  const v = aplicar([
    hola(),
    { tipo: "turno_inicio", sesion: "s1", ts: T0, turno: "t1" },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 1, turno: "t1", paso: "p1", herramienta: "Bash", clase: "ejecutar", objeto: "npm test" },
    { tipo: "local_enviar_ahora", sesion: "s1", ts: T0 + 2 },
    { tipo: "turno_fin", sesion: "s1", ts: T0 + 3, turno: "t1", motivo: "interrumpido" },
  ]);
  assert.equal(v.elementos.at(-1).clase, "interrumpido_enviar");
  assert.equal(pasoDe(v.pasos, "p1").paraEnviar, true);
});

test("un turno terminado deja «Turno terminado · 48 s» y la línea queda «Lista»", () => {
  const v = aplicar([
    hola(),
    { tipo: "turno_inicio", sesion: "s1", ts: T0, turno: "t1" },
    { tipo: "pensando", sesion: "s1", ts: T0 + 10, turno: "t1" },
    { tipo: "turno_fin", sesion: "s1", ts: T0 + 48_000, turno: "t1", motivo: "terminado" },
  ]);
  assert.equal(v.elementos.at(-1).texto, "Turno terminado · 48 s");
  const pensar = todosLosPasos(v.pasos).find((p) => p.especial === "pensar");
  assert.equal(pensar.estado, "ok");
  assert.equal(v.actividad.verbo, "Lista");
  assert.equal(v.actividad.detalle, "el último turno tardó 48 s");
});

test("consumo sin lectura: los límites vacíos no inventan nada", () => {
  const v = aplicar([hola(), { tipo: "consumo", sesion: "s1", ts: T0 + 1, consumo: { limites: [] } }]);
  assert.deepEqual(v.consumo, { limites: [] });
  assert.equal(v.limite, undefined);
  assert.equal(v.estado, "quieta");
});

test("un límite al 100 % deja el mensaje del sistema y el estado; al bajar, se levanta", () => {
  let v = aplicar([
    hola(),
    { tipo: "consumo", sesion: "s1", ts: T0 + 1, consumo: { limites: [{ ventana: "cinco_horas", usado: 100, reinicia: "2026-11-28T20:00:00Z" }] } },
  ]);
  assert.equal(v.estado, "limite");
  assert.equal(v.actividad.verbo, "Límite de 5 horas alcanzado");
  assert.equal(v.actividad.hora, Date.parse("2026-11-28T20:00:00Z"));
  assert.equal(v.elementos.at(-1).clase, "limite");
  v = R.reducir(v, { tipo: "consumo", sesion: "s1", ts: T0 + 2, consumo: { limites: [{ ventana: "cinco_horas", usado: 3 }] } });
  assert.equal(v.estado, "quieta");
});

test("reintento, error y espera en la terminal", () => {
  let v = aplicar([
    hola(),
    { tipo: "turno_inicio", sesion: "s1", ts: T0, turno: "t1" },
    { tipo: "reintento", sesion: "s1", ts: T0 + 1, intento: 2, maximo: 10, a_las: T0 + 10_000, motivo: "la API está sobrecargada" },
  ]);
  assert.equal(v.estado, "reintentando");
  assert.equal(v.actividad.verbo, "Reintento 2 de 10");
  assert.equal(v.actividad.hora, T0 + 10_000);
  v = R.reducir(v, { tipo: "error", sesion: "s1", ts: T0 + 2, mensaje: "overloaded_error", codigo: "529" });
  v = R.reducir(v, { tipo: "turno_fin", sesion: "s1", ts: T0 + 3, turno: "t1", motivo: "error" });
  assert.equal(v.estado, "error");
  assert.equal(v.actividad.verbo, "El turno falló");
  assert.equal(v.elementos.filter((e) => e.tipo === "sistema" && e.clase === "error").length, 1);
  v = R.reducir(v, { tipo: "mensaje_usuario", sesion: "s1", ts: T0 + 4, turno: "t2", texto: "otra vez" });
  assert.equal(v.estado, "quieta");
  v = R.reducir(v, { tipo: "turno_inicio", sesion: "s1", ts: T0 + 5, turno: "t2" });
  v = R.reducir(v, { tipo: "espera_terminal", sesion: "s1", ts: T0 + 6 });
  assert.equal(v.estado, "esperando_terminal");
  v = R.reducir(v, { tipo: "texto", sesion: "s1", ts: T0 + 7, turno: "t2", bloque: "b", delta: "sigo" });
  assert.equal(v.estado, "escribiendo");
  assert.equal(v.elementos.find((e) => e.clase === "terminal").resuelto, true);
});

test("un aviso sin interrumpir: visto, o «no lo vio» si el turno terminó antes", () => {
  let v = aplicar([
    hola(),
    { tipo: "turno_inicio", sesion: "s1", ts: T0, turno: "t1" },
    { tipo: "local_aviso", sesion: "s1", ts: T0 + 1, aviso: "av1", texto: "el archivo está en X" },
  ]);
  assert.equal(pasoDe(v.pasos, "aviso:av1").aviso.estado, "pendiente");
  const visto = R.reducir(v, { tipo: "aviso_visto", sesion: "s1", ts: T0 + 2, aviso: "av1" });
  assert.equal(pasoDe(visto.pasos, "aviso:av1").aviso.estado, "visto");
  v = R.reducir(v, { tipo: "turno_fin", sesion: "s1", ts: T0 + 3, turno: "t1", motivo: "terminado" });
  assert.equal(pasoDe(v.pasos, "aviso:av1").aviso.estado, "no_visto");
});

test("cambiar el modelo deja la marca; la sesión que termina queda «Terminada»", () => {
  let v = aplicar([hola(), { tipo: "modelo", sesion: "s1", ts: T0 + 1, modelo: "Sonnet 4.5" }]);
  assert.equal(v.elementos.at(-1).texto, "Modelo cambiado a Sonnet 4.5 · /model");
  v = R.reducir(v, { tipo: "chau", sesion: "s1", ts: T0 + 2 });
  assert.equal(v.estado, "terminada");
  assert.equal(v.elementos.at(-1).clase, "terminada");
});

test("el modo de permisos (FUN-S-52): el primero no deja marca; cada cambio, sí; no corta la espera en la terminal", () => {
  let v = aplicar([hola(), { tipo: "modo_permisos", sesion: "s1", ts: T0 + 1, modo: "default" }]);
  assert.equal(v.modoPermisos, "default");
  const n = v.elementos.length;
  v = R.reducir(v, { tipo: "modo_permisos", sesion: "s1", ts: T0 + 2, modo: "plan" });
  assert.equal(v.modoPermisos, "plan");
  assert.equal(v.elementos.length, n + 1);
  assert.equal(v.elementos.at(-1).texto, "Modo de permisos: Plan");
  assert.equal(v.elementos.at(-1).clase, "modo");
  // El mismo modo otra vez no repite la marca.
  v = R.reducir(v, { tipo: "modo_permisos", sesion: "s1", ts: T0 + 3, modo: "plan" });
  assert.equal(v.elementos.length, n + 1);
  // Uno que esta versión no conoce se muestra tal cual.
  v = R.reducir(v, { tipo: "modo_permisos", sesion: "s1", ts: T0 + 4, modo: "bypassPermissions" });
  assert.equal(v.elementos.at(-1).texto, "Modo de permisos: Omitir permisos");
  // Es informativo: no termina la espera en la terminal.
  v = R.reducir(v, { tipo: "espera_terminal", sesion: "s1", ts: T0 + 5, detalle: "x" });
  const espera = v.esperaTerminal;
  v = R.reducir(v, { tipo: "modo_permisos", sesion: "s1", ts: T0 + 6, modo: "default" });
  assert.equal(v.esperaTerminal, espera);
});

test("un evento desconocido (de un adaptador más nuevo) se ignora", () => {
  const v = aplicar([hola()]);
  const w = R.reducir(v, { tipo: "algo_nuevo", sesion: "s1", ts: T0 + 9 });
  assert.equal(w.elementos, v.elementos);
  assert.equal(w.estado, "quieta");
});

test("la vista de un subagente reduce su transcripción como una sesión", () => {
  const sesion = aplicar(sesionDemo("s1", T0));
  const trans = [
    { tipo: "mensaje_usuario", sesion: "s1", ts: T0, turno: "x", texto: "Busca DEF-189" },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 1, turno: "x", paso: "q1", herramienta: "Grep", clase: "buscar", objeto: "DEF-189", agente: "a1" },
    { tipo: "paso_fin", sesion: "s1", ts: T0 + 2, turno: "x", paso: "q1", ok: true, agente: "a1" },
  ];
  const va = R.vistaDeAgente(sesion, "a1", trans);
  assert.deepEqual(va.elementos.map((e) => e.tipo), ["marca", "usuario", "pasos"]);
  // Sin transcripción, la conversación en vivo.
  const vivo = R.vistaDeAgente(sesion, "a1", []);
  assert.ok(vivo.elementos.length > 0);
});

test("formatos: duraciones y frases", () => {
  assert.equal(F.duracion(400), "0,4 s");
  assert.equal(F.duracion(14_000), "14 s");
  assert.equal(F.duracion(72_000), "1 min 12 s");
  assert.equal(F.esNotaDelVault("docs/Bandeja de entrada.md"), true);
  assert.equal(F.esNotaDelVault("C:/x/y.md"), false);
  assert.equal(F.esNotaDelVault("npm test"), false);
  assert.equal(F.tituloDeRuta("docs/Bandeja de entrada.md"), "Bandeja de entrada");
});

// ── Identidad y costo: el reductor es lineal (auditoría de eficiencia, 2026-11-28) ──

const B = await import(await fuente("../components/claude/conversacion/bloques.ts", { "@/lib/ia/sesion/modelo": modeloUrl }));

/** Una sesión con dos turnos terminados, un agente y un turno en curso escribiendo. */
const sesionLarga = () => [
  hola(),
  { tipo: "mensaje_usuario", sesion: "s1", ts: T0 + 1, turno: "t1", texto: "Uno" },
  { tipo: "turno_inicio", sesion: "s1", ts: T0 + 2, turno: "t1" },
  { tipo: "pensando", sesion: "s1", ts: T0 + 3, turno: "t1" },
  { tipo: "paso_inicio", sesion: "s1", ts: T0 + 4, turno: "t1", paso: "p1", herramienta: "Read", clase: "leer", objeto: "a.md" },
  { tipo: "paso_fin", sesion: "s1", ts: T0 + 5, turno: "t1", paso: "p1", ok: true },
  { tipo: "paso_inicio", sesion: "s1", ts: T0 + 6, turno: "t1", paso: "p2", herramienta: "Task", clase: "agente" },
  { tipo: "agente_inicio", sesion: "s1", ts: T0 + 7, agente: "a1", tipo_agente: "Explore", tarea: "buscar", padre_paso: "p2" },
  { tipo: "paso_inicio", sesion: "s1", ts: T0 + 8, turno: "t1", paso: "ap1", herramienta: "Read", clase: "leer", objeto: "b.md", agente: "a1" },
  { tipo: "agente_fin", sesion: "s1", ts: T0 + 9, agente: "a1", ok: true },
  { tipo: "paso_fin", sesion: "s1", ts: T0 + 10, turno: "t1", paso: "p2", ok: true },
  { tipo: "texto", sesion: "s1", ts: T0 + 11, turno: "t1", bloque: "b1", delta: "Listo", fin: true },
  { tipo: "turno_fin", sesion: "s1", ts: T0 + 12, turno: "t1", motivo: "terminado" },
  { tipo: "mensaje_usuario", sesion: "s1", ts: T0 + 13, turno: "t2", texto: "Dos" },
  { tipo: "turno_inicio", sesion: "s1", ts: T0 + 14, turno: "t2" },
  { tipo: "paso_inicio", sesion: "s1", ts: T0 + 15, turno: "t2", paso: "p3", herramienta: "Bash", clase: "ejecutar", objeto: "ls" },
  { tipo: "paso_fin", sesion: "s1", ts: T0 + 16, turno: "t2", paso: "p3", ok: true },
  { tipo: "texto", sesion: "s1", ts: T0 + 17, turno: "t2", bloque: "b2", delta: "Escri" },
];

test("un delta de texto no cambia la referencia de pasos, agentes ni de los elementos anteriores", () => {
  const v = aplicar(sesionLarga());
  const w = R.reducir(v, { tipo: "texto", sesion: "s1", ts: T0 + 18, turno: "t2", bloque: "b2", delta: "biendo" });
  assert.equal(w.pasos, v.pasos, "un texto no toca los pasos");
  assert.equal(w.agentes, v.agentes);
  assert.equal(w.ordenAgentes, v.ordenAgentes);
  assert.equal(w.permisosPendientes, v.permisosPendientes);
  assert.notEqual(w.elementos, v.elementos, "la lista cambia: React tiene que enterarse");
  const ultimo = w.elementos.length - 1;
  for (let i = 0; i < ultimo; i++) assert.equal(w.elementos[i], v.elementos[i], `el elemento ${i} conserva su identidad`);
  assert.equal(w.elementos[ultimo].texto, "Escribiendo");
  // Y la vista de antes queda como estaba.
  assert.equal(v.elementos[ultimo].texto, "Escri");
});

test("un paso_fin reemplaza solo su paso; los demás conservan la identidad", () => {
  const v = aplicar(sesionLarga().slice(0, -2));
  const w = R.reducir(v, { tipo: "paso_fin", sesion: "s1", ts: T0 + 16, turno: "t2", paso: "p3", ok: true });
  assert.notEqual(w.pasos, v.pasos);
  assert.notEqual(pasoDe(w.pasos, "p3"), pasoDe(v.pasos, "p3"));
  for (const id of ["p1", "p2", "ap1"]) assert.equal(pasoDe(w.pasos, id), pasoDe(v.pasos, id), id);
  assert.equal(w.elementos, v.elementos, "terminar un paso no cambia la conversación");
});

test("reducirTodos da lo mismo que reducir evento por evento, y no toca la vista que entra", () => {
  for (const eventos of [sesionDemo("s1", T0), sesionLarga()]) {
    const base = nueva();
    const foto = JSON.stringify(base);
    let uno = base;
    for (const e of eventos) uno = R.reducir(uno, e);
    const todos = R.reducirTodos(base, eventos);
    assert.deepEqual(todos, uno);
    assert.equal(JSON.stringify(base), foto);
    // Una mitad, y después la otra sobre esa: igual.
    const mitad = R.reducirTodos(base, eventos.slice(0, 10));
    const fotoMitad = JSON.stringify(mitad);
    assert.deepEqual(R.reducirTodos(mitad, eventos.slice(10)), uno);
    assert.equal(JSON.stringify(mitad), fotoMitad, "la vista intermedia no se modificó");
  }
});

test("reducir dos veces la misma vista vieja (una rama) da lo correcto en las dos", () => {
  const v = aplicar(sesionLarga());
  const a = R.reducir(v, { tipo: "texto", sesion: "s1", ts: T0 + 18, turno: "t2", bloque: "b2", delta: "!", fin: true });
  const b = R.reducir(v, { tipo: "paso_inicio", sesion: "s1", ts: T0 + 18, turno: "t2", paso: "p4", herramienta: "Read", clase: "leer", objeto: "c.md" });
  assert.equal(a.elementos.at(-1).texto, "Escri!");
  assert.equal(a.elementos.at(-1).completo, true);
  assert.equal(b.elementos.at(-2).completo, true, "el paso cierra el globo abierto de su rama");
  assert.equal(b.estado, "ejecutando");
  assert.equal(v.elementos.at(-1).completo, false, "la vista vieja sigue igual");
  // Y seguir la rama `a` después de haber reducido `b` sigue bien.
  const a2 = R.reducir(a, { tipo: "turno_fin", sesion: "s1", ts: T0 + 19, turno: "t2", motivo: "terminado" });
  assert.equal(a2.estado, "quieta");
  assert.equal(pasoDe(a2.pasos, "p4"), undefined);
});

test("una vista armada a mano (spread de otra) se sigue reduciendo bien", () => {
  const v = aplicar(sesionLarga());
  const copia = { ...v, extra: [{ id: "m" }] };
  const w = R.reducir(copia, { tipo: "turno_fin", sesion: "s1", ts: T0 + 19, turno: "t2", motivo: "terminado" });
  assert.equal(w.elementos.filter((e) => e.tipo === "ia" && !e.completo).length, 0);
  assert.equal(w.estado, "quieta");
  assert.equal(w.extra, copia.extra);
});

test("los bloques: un delta solo cambia el bloque del turno en curso", () => {
  const v = aplicar(sesionLarga());
  const antes = B.enBloques(v.elementos, v.pasos);
  const w = R.reducir(v, { tipo: "texto", sesion: "s1", ts: T0 + 18, turno: "t2", bloque: "b2", delta: "biendo" });
  const despues = B.enBloques(w.elementos, w.pasos);
  assert.equal(despues.length, antes.length);
  const ctx = { abrir: () => {}, primerasEdiciones: new Set() };
  const props = (vista, bloque) => ({ bloque, vista, ctx, acciones: ctx, clase: "" });
  for (let i = 0; i < despues.length - 1; i++) {
    assert.equal(despues[i], antes[i], `el bloque ${i} es el mismo objeto`);
    if (despues[i].tipo === "turno") assert.ok(B.turnoIgual(props(v, antes[i]), props(w, despues[i])), `el turno ${i} no se redibuja`);
  }
  const ultimo = despues.length - 1;
  assert.notEqual(despues[ultimo], antes[ultimo]);
  assert.ok(!B.turnoIgual(props(v, antes[ultimo]), props(w, despues[ultimo])), "el turno en curso sí");
  // Un agente que cambia redibuja el turno que lo lanzó, no los demás.
  const x = R.reducir(w, { tipo: "agente_inicio", sesion: "s1", ts: T0 + 20, agente: "a1", tipo_agente: "Explore", tarea: "otra vez" });
  const bx = B.enBloques(x.elementos, x.pasos);
  const iT1 = bx.findIndex((b) => b.tipo === "turno" && b.turno === "t1" && b.elementos.some((e) => e.tipo === "pasos"));
  assert.equal(bx[iT1], despues[iT1]);
  assert.ok(!B.turnoIgual(props(w, despues[iT1]), props(x, bx[iT1])), "el rastro muestra el agente: se redibuja");
});

// ── La interfaz de los otros mods (`ui_mod`, spec § 10.1) ───────────────────

const fixtureMods = async (nombre) =>
  JSON.parse(await readFile(fileURLToPath(new URL(`./fixtures/mods/${nombre}.json`, import.meta.url)), "utf8"));

test("ui_mod no toca la vista de la sesión: ni la identidad ni la actividad", async () => {
  const v = aplicar([hola(), { tipo: "espera_terminal", sesion: "s1", ts: T0 + 1 }]);
  const banda = await fixtureMods("banda-120col");
  const v2 = R.reducir(v, banda);
  assert.equal(v2, v);
  assert.ok(v2.esperaTerminal, "un dibujo de un mod no resuelve la espera en la terminal");
});

test("reducirMods arma la franja con los árboles reales y conserva lo que no cambió", async () => {
  const banda = await fixtureMods("banda-120col");
  const m1 = R.reducirMods(undefined, banda);
  assert.deepEqual(m1.banda.map((f) => f.mod), banda.orden);
  assert.equal(m1.columnasBanda, banda.columnas);
  // Solo cambia una fila: la otra conserva su identidad.
  const [primera, segunda] = banda.orden;
  const m2 = R.reducirMods(m1, { tipo: "ui_mod", sesion: "s1", ts: T0 + 5, sitio: "banda", orden: banda.orden, filas: [{ mod: primera, arbol: "nuevo" }], columnas: banda.columnas });
  assert.equal(m2.banda[0].arbol, "nuevo");
  assert.equal(m2.banda[1], m1.banda[1]);
  // Sin cambios, el mismo objeto.
  assert.equal(R.reducirMods(m2, { tipo: "ui_mod", sesion: "s1", ts: T0 + 6, sitio: "banda", orden: banda.orden, filas: [], columnas: banda.columnas }), m2);
  // Un mod que deja la franja se quita.
  const m3 = R.reducirMods(m2, { tipo: "ui_mod", sesion: "s1", ts: T0 + 7, sitio: "banda", orden: [segunda], filas: [] });
  assert.deepEqual(m3.banda.map((f) => f.mod), [segunda]);
  // Otros eventos no lo tocan.
  assert.equal(R.reducirMods(m3, hola()), m3);
});

test("reducirMods: un panel a la vista a la vez, su último dibujo se conserva y chau lo saca de la vista", async () => {
  const progreso = await fixtureMods("panel-progreso");
  const config = await fixtureMods("panel-mods-config");
  let m = R.reducirMods(undefined, { ...progreso, a_la_vista: true, comando: { nombre: "progreso", argumentos: "tablero" } });
  assert.equal(m.paneles.length, 1);
  assert.equal(m.paneles[0].aLaVista, true);
  assert.deepEqual(m.paneles[0].comando, { nombre: "progreso", argumentos: "tablero" });
  m = R.reducirMods(m, { ...config, a_la_vista: true });
  assert.deepEqual(m.paneles.map((p) => [p.id, p.aLaVista]), [["progreso", false], ["mods-config", true]]);
  assert.ok(m.paneles[0].arbol, "el panel que dejó la vista conserva su último dibujo");
  // Un cambio de estado sin árbol conserva el árbol y el comando.
  const arbolConfig = m.paneles[1].arbol;
  m = R.reducirMods(m, { tipo: "ui_mod", sesion: "s1", ts: T0 + 9, sitio: "panel", panel: "mods-config", mod: "mods-config", a_la_vista: false, cerrado: true });
  assert.equal(m.paneles[1].arbol, arbolConfig);
  assert.equal(m.paneles[1].cerrado, true);
  assert.equal(m.paneles[1].aLaVista, false);
  m = R.reducirMods(m, { ...progreso, ts: T0 + 10, a_la_vista: true });
  assert.equal(m.paneles[0].aLaVista, true);
  assert.deepEqual(m.paneles[0].comando, { nombre: "progreso", argumentos: "tablero" });
  m = R.reducirMods(m, { tipo: "chau", sesion: "s1", ts: T0 + 11 });
  assert.ok(m.paneles.every((p) => !p.aLaVista));
});

test("un comando de la pestaña: lo escrito y su salida, sin repetir su error; la espera en la terminal se va al terminar", () => {
  let v = aplicar([hola()]);
  const identidadPrevia = v.elementos;
  v = R.reducir(v, { tipo: "comando_inicio", sesion: "s1", ts: T0 + 1, comando: "cmd:o1", nombre: "context", orden: "o1" });
  assert.notEqual(v.elementos, identidadPrevia);
  const tipos = v.elementos.map((e) => e.tipo);
  assert.deepEqual(tipos, ["marca", "comando"]); // día y el comando
  const antes = v.elementos[1];
  assert.equal(antes.estado, "corriendo");
  // Repetido: no se duplica.
  v = R.reducir(v, { tipo: "comando_inicio", sesion: "s1", ts: T0 + 1, comando: "cmd:o1", nombre: "context", orden: "o1" });
  assert.equal(v.elementos.filter((e) => e.tipo === "comando").length, 1);
  const dia = v.elementos[0];
  v = R.reducir(v, { tipo: "comando_fin", sesion: "s1", ts: T0 + 2, comando: "cmd:o1", ok: true, salida: "## Context Usage" });
  assert.equal(v.elementos[1].estado, "ok");
  assert.equal(v.elementos[1].salida, "## Context Usage");
  assert.equal(v.elementos[0], dia, "lo que no cambió conserva su identidad");
  assert.equal(v.estado, "quieta");

  // Su orden falla: el error ya está en el comando, no se repite.
  v = R.reducir(v, { tipo: "comando_inicio", sesion: "s1", ts: T0 + 3, comando: "cmd:o2", nombre: "config", orden: "o2" });
  v = R.reducir(v, { tipo: "espera_terminal", sesion: "s1", ts: T0 + 4, detalle: "El comando /config espera…" });
  assert.equal(v.estado, "esperando_terminal");
  v = R.reducir(v, { tipo: "comando_fin", sesion: "s1", ts: T0 + 5, comando: "cmd:o2", ok: false, error: "falló" });
  assert.equal(v.estado, "quieta");
  const n = v.elementos.length;
  v = R.reducir(v, { tipo: "local_orden_fallida", sesion: "s1", ts: T0 + 6, orden: "o2", error: "falló" });
  assert.equal(v.elementos.length, n);
  // Una orden sin comando (un `/model` rechazado, un mensaje que no salió): mensaje del sistema.
  v = R.reducir(v, { tipo: "local_orden_fallida", sesion: "s1", ts: T0 + 7, orden: "o3", error: "No existe el comando /x." });
  const ultimo = v.elementos[v.elementos.length - 1];
  assert.equal(ultimo.tipo, "sistema");
  assert.equal(ultimo.nivel, "error");
  assert.match(ultimo.texto, /No existe el comando \/x/);

  // Un comando sin terminar cuando la sesión se cierra queda como no terminado.
  v = R.reducir(v, { tipo: "comando_inicio", sesion: "s1", ts: T0 + 8, comando: "cmd:o4", nombre: "permissions" });
  v = R.reducir(v, { tipo: "chau", sesion: "s1", ts: T0 + 9 });
  assert.equal(v.elementos.find((e) => e.id === "cmd:o4").estado, "error");

  // Redibujar desde el registro da lo mismo que evento a evento.
  const eventos = [
    hola(),
    { tipo: "comando_inicio", sesion: "s1", ts: T0 + 1, comando: "c1", nombre: "progreso", argumentos: "tablero" },
    { tipo: "comando_fin", sesion: "s1", ts: T0 + 2, comando: "c1", ok: true, salida: "Abrí el tablero." },
  ];
  const deUna = aplicar(eventos);
  const deAUna = eventos.reduce((x, e) => R.reducir(x, e), nueva());
  assert.deepEqual(deUna.elementos, deAUna.elementos);
  assert.equal(deUna.elementos[1].argumentos, "tablero");
  // En la conversación es un elemento suelto (no va en la hifa de un turno).
  const bloques = B.enBloques(deUna.elementos, deUna.pasos);
  assert.deepEqual(bloques.map((b) => b.tipo), ["suelto", "suelto"]);
});

test("el modo !: qué texto del compositor es un comando de consola y cuándo se corre", async () => {
  const Bash = await import(await fuente("../lib/ia/sesion/bash.ts"));
  assert.deepEqual(Bash.textoBash("!git status"), { comando: "git status" });
  assert.deepEqual(Bash.textoBash("  ! echo \"a; b\" 'c'  "), { comando: "echo \"a; b\" 'c'" });
  // No es un `!`: se envía como siempre.
  for (const t of ["git status", "hola !x", "!", "!   "]) assert.equal(Bash.textoBash(t), null, t);
  assert.equal(Bash.textoBash("!ls", ["Notas/a.md"]), null, "con adjuntos es un mensaje");
  assert.match(Bash.textoBash("!ls\nrm x").error, /una sola línea/);
  assert.match(Bash.textoBash("!echo \u001b[2J").error, /control/);
  assert.match(Bash.textoBash("!" + "x".repeat(Bash.TOPE_COMANDO_BASH + 1)).error, /largo/);
  const v = { capacidades: ["escribir", "bash"], estado: "quieta" };
  assert.equal(Bash.bashNoAhora(v, []), null);
  assert.match(Bash.bashNoAhora({ ...v, estado: "trabajando" }, []), /sesión quieta/);
  assert.match(Bash.bashNoAhora(v, [{}]), /sesión quieta/);
  assert.equal(Bash.bashNoAhora(v, [{ noEnviado: true }]), null, "lo que no se envió no cuenta");
  assert.match(Bash.bashNoAhora({ ...v, capacidades: ["escribir"] }, []), /sesión nueva/);
});

test("un ! se ve como se escribió, con su salida, y su error no se repite", () => {
  let v = vistaVacia("s1");
  v = R.reducirTodos(v, [
    { tipo: "comando_inicio", sesion: "s1", ts: 1, comando: "bash:o1", nombre: "git status", clase: "bash", orden: "o1" },
    { tipo: "comando_fin", sesion: "s1", ts: 2, comando: "bash:o1", ok: true, salida: "On branch main" },
    { tipo: "local_orden_fallida", sesion: "s1", ts: 3, orden: "o1", error: "x" },
  ]);
  const cmds = v.elementos.filter((e) => e.tipo === "comando");
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].bash, true);
  assert.equal(cmds[0].nombre, "git status");
  assert.equal(cmds[0].salida, "On branch main");
  assert.equal(v.elementos.filter((e) => e.tipo === "sistema").length, 0);
});

test("una anterior de Claude Code (DEF-215): su conversación traducida, y después lo del panel que la retomó", () => {
  const s = "s1";
  // Lo que arma `proyectos::traducir_sesion` (Rust) con la transcripción.
  const historia = [
    { tipo: "mensaje_usuario", sesion: s, ts: T0, turno: "cc-u1", texto: "Lee a.md" },
    { tipo: "turno_inicio", sesion: s, ts: T0, turno: "cc-u1" },
    { tipo: "paso_inicio", sesion: s, ts: T0 + 1000, turno: "cc-u1", paso: "toolu_1", herramienta: "Read", clase: "leer", objeto: "a.md" },
    { tipo: "paso_fin", sesion: s, ts: T0 + 2000, turno: "cc-u1", paso: "toolu_1", ok: true, salida: "azul" },
    { tipo: "texto", sesion: s, ts: T0 + 3000, turno: "cc-u1", bloque: "msg_2-u3-0", delta: "Es azul.", fin: true },
    { tipo: "turno_fin", sesion: s, ts: T0 + 3000, turno: "cc-u1", motivo: "terminado" },
  ];
  let v = aplicar(historia);
  assert.deepEqual(v.elementos.map((e) => e.tipo), ["marca", "usuario", "pasos", "ia", "marca"]);
  assert.equal(pasoDe(v.pasos, "toolu_1").estado, "ok");
  assert.equal(v.elementos.find((e) => e.tipo === "ia").texto, "Es azul.");
  assert.equal(v.turnoActual, undefined);
  // El registro del panel que la retomó: el saludo y un turno nuevo, al final.
  v = aplicar(
    [
      hola(s, T0 + 60_000),
      { tipo: "mensaje_usuario", sesion: s, ts: T0 + 61_000, turno: "t2", texto: "¿Y el color?" },
      { tipo: "turno_inicio", sesion: s, ts: T0 + 61_000, turno: "t2" },
      { tipo: "texto", sesion: s, ts: T0 + 62_000, turno: "t2", bloque: "b", delta: "Azul.", fin: true },
      { tipo: "turno_fin", sesion: s, ts: T0 + 62_000, turno: "t2", motivo: "terminado" },
    ],
    v,
  );
  const usuario = v.elementos.filter((e) => e.tipo === "usuario").map((e) => e.texto);
  assert.deepEqual(usuario, ["Lee a.md", "¿Y el color?"]);
  assert.deepEqual(v.elementos.filter((e) => e.tipo === "ia").map((e) => e.texto), ["Es azul.", "Azul."]);
});

test("el aviso del motor de que terminó un subagente no es un globo del usuario (DEF-223)", () => {
  const s = "s1";
  const aviso =
    "<task-notification>\n<task-id>a65d</task-id>\n<status>completed</status>\n<summary>Agent \"Atlas\" finished</summary>\n</task-notification>";
  const v = aplicar([
    hola(s),
    { tipo: "mensaje_usuario", sesion: s, ts: T0 + 1, turno: "t1", texto: "Reparte el trabajo" },
    { tipo: "turno_inicio", sesion: s, ts: T0 + 1, turno: "t1" },
    { tipo: "agente_inicio", sesion: s, ts: T0 + 2, agente: "a1", tipo_agente: "Explore", tarea: "Atlas" },
    { tipo: "agente_fin", sesion: s, ts: T0 + 9000, agente: "a1", ok: true, pasos: 3 },
    // Llega dentro del turno en curso (prompt.submit con turnId) …
    { tipo: "mensaje_usuario", sesion: s, ts: T0 + 9001, turno: "t1", texto: aviso },
    { tipo: "turno_fin", sesion: s, ts: T0 + 9500, turno: "t1", motivo: "terminado" },
    // … o abre un turno propio, con la sesión quieta.
    { tipo: "mensaje_usuario", sesion: s, ts: T0 + 10_000, turno: "t2", texto: `  ${aviso}` },
    { tipo: "turno_inicio", sesion: s, ts: T0 + 10_000, turno: "t2" },
    { tipo: "texto", sesion: s, ts: T0 + 10_500, turno: "t2", bloque: "b", delta: "Listo.", fin: true },
  ]);
  assert.deepEqual(v.elementos.filter((e) => e.tipo === "usuario").map((e) => e.texto), ["Reparte el trabajo"]);
  assert.equal(v.agentes.a1.estado, "terminado");
  assert.equal(v.elementos.at(-1).tipo, "ia");
  assert.equal(R.esAvisoDeTarea("Revisa <task-notification>"), false);
});

// ── Lo que cuesta un lote en la pestaña (DEF-221) ───────────────────────────

const AE = await import(await fuente("../components/claude/conversacion/accionesEstables.ts"));
const E = await import(await fuente("../lib/claude/estado.ts", { "@/lib/ia/sesion/formato": formatoUrl }));

test("«pensando» de un subagente que ya piensa no cambia nada: ni la identidad, ni el «desde» (DEF-221)", () => {
  const v = aplicar([
    ...sesionLarga().slice(0, 7),
    { tipo: "agente_inicio", sesion: "s1", ts: T0 + 7, agente: "a2", tipo_agente: "Explore", tarea: "otra", padre_paso: "p2" },
    { tipo: "pensando", sesion: "s1", ts: T0 + 8, turno: "t1", agente: "a2" },
  ]);
  assert.equal(v.agentes.a2.actividad.clase, "pensando");
  const desde = v.agentes.a2.actividad.desde;
  const repetido = { tipo: "pensando", sesion: "s1", ts: T0 + 50, turno: "t1", agente: "a2" };
  assert.equal(R.reducir(v, repetido), v, "la misma vista");
  assert.equal(R.reducirTodos(v, [repetido, repetido]), v);
  // Con otro evento en el mismo lote, la vista cambia, pero el «desde» del agente no.
  const w = R.reducirTodos(v, [repetido, { tipo: "consumo", sesion: "s1", ts: T0 + 51, consumo: { limites: [] } }]);
  assert.notEqual(w, v);
  assert.equal(w.agentes, v.agentes, "el agente no se tocó");
  assert.equal(w.agentes.a2.actividad.desde, desde);
  // Si el agente estaba en otra cosa, «pensando» sí lo cambia.
  const x = R.reducir(R.reducir(v, { tipo: "paso_inicio", sesion: "s1", ts: T0 + 60, turno: "t1", paso: "ap9", herramienta: "Read", clase: "leer", objeto: "c.md", agente: "a2" }), { ...repetido, ts: T0 + 61 });
  assert.equal(x.agentes.a2.actividad.clase, "pensando");
  assert.equal(x.agentes.a2.actividad.desde, T0 + 61);
  // Un agente que todavía no existe se crea igual.
  assert.ok(R.reducir(v, { ...repetido, agente: "nuevo" }).agentes.nuevo);
});

test("versionCambios sube solo con los pasos de editar o escribir (DEF-221)", () => {
  const v = aplicar(sesionLarga());
  const base = v.versionCambios ?? 0;
  const leer = R.reducir(v, { tipo: "paso_inicio", sesion: "s1", ts: T0 + 20, turno: "t2", paso: "l1", herramienta: "Read", clase: "leer", objeto: "x.md" });
  assert.equal(leer.versionCambios ?? 0, base, "leer no cuenta");
  const editar = R.reducir(leer, { tipo: "paso_inicio", sesion: "s1", ts: T0 + 21, turno: "t2", paso: "e1", herramienta: "Edit", clase: "editar", objeto: "x.md" });
  assert.ok(editar.versionCambios > base);
  const fin = R.reducir(editar, { tipo: "paso_fin", sesion: "s1", ts: T0 + 22, turno: "t2", paso: "e1", ok: true, diferencia: { ruta: "x.md", agregadas: 2, quitadas: 1 } });
  assert.ok(fin.versionCambios > editar.versionCambios, "terminar la edición también");
  assert.deepEqual(R.cambiosDeSesion(fin).map((c) => [c.ruta, c.agregadas]), [["x.md", 2]]);
  const texto = R.reducir(fin, { tipo: "texto", sesion: "s1", ts: T0 + 23, turno: "t2", bloque: "b2", delta: "." });
  assert.equal(texto.versionCambios, fin.versionCambios);
});

test("las acciones del hilo conservan su identidad entre dos lotes aunque lleguen en línea (DEF-221)", () => {
  const estables = AE.crearAccionesEstables();
  const llamadas = [];
  // Lo que arma `Conversacion` en cada dibujo: funciones nuevas cada vez.
  const delDibujo = (n) => ({
    abrir: () => llamadas.push(`abrir ${n}`),
    onAbrirAgente: (a) => llamadas.push(`agente ${a} ${n}`),
    onResponderPermiso: () => {},
    onEnviarAviso: (t) => llamadas.push(`aviso ${t} ${n}`),
  });
  // Lote 1.
  const v1 = aplicar(sesionLarga());
  const a1 = estables.fijar(delDibujo(1));
  const b1 = B.enBloques(v1.elementos, v1.pasos);
  // Lote 2: un delta de texto y otro dibujo.
  const v2 = R.reducir(v1, { tipo: "texto", sesion: "s1", ts: T0 + 18, turno: "t2", bloque: "b2", delta: "biendo" });
  const a2 = estables.fijar(delDibujo(2));
  const b2 = B.enBloques(v2.elementos, v2.pasos);
  assert.equal(a2, a1, "el mismo objeto de acciones");
  assert.equal(a2.onAbrirAgente, a1.onAbrirAgente);
  // Llaman a lo último que llegó.
  a1.onAbrirAgente("x");
  a1.onEnviarAviso("hola");
  assert.deepEqual(llamadas, ["agente x 2", "aviso hola 2"]);
  // Y por eso el turno terminado no se vuelve a dibujar.
  const ctx = (vista, acc) => ({ vista, abrir: acc.abrir, onAbrirAgente: acc.onAbrirAgente, onEnviarAviso: acc.onEnviarAviso, primerasEdiciones: new Set() });
  const comun = ctx(v1, a1);
  const props = (vista, bloque, acc) => ({ bloque, vista, ctx: { ...comun, vista }, acciones: acc, clase: "" });
  const t1 = b1.findIndex((b) => b.tipo === "turno" && b.turno === "t1");
  assert.ok(B.turnoIgual(props(v1, b1[t1], a1), props(v2, b2[t1], a2)), "el turno 1 no se redibuja");
  // Sin estables (funciones nuevas en cada dibujo), sí se redibujaría: es lo que pasaba.
  assert.ok(!B.turnoIgual(props(v1, b1[t1], delDibujo(1)), props(v2, b2[t1], delDibujo(2))));
  // Cambia el objeto solo si cambia qué acciones hay (un botón aparece o desaparece).
  const a3 = estables.fijar({ ...delDibujo(3), onReintentar: () => {} });
  assert.notEqual(a3, a2);
  assert.equal(typeof a3.onReintentar, "function");
  assert.equal(a3.onAbrirAgente, a2.onAbrirAgente, "las envolturas se reusan");
  assert.equal(estables.fijar({ ...delDibujo(4), onReintentar: () => {} }), a3);
  assert.equal("onTerminalCruda" in a3, false, "lo que no llegó no aparece");
});

test("las filas de las sesiones conservan su identidad mientras no cambie lo que dicen (DEF-221)", () => {
  // El primer delta después del que abrió el globo es la primera novedad de
  // esa actividad (`FUN-M-64`): la fila cambia esa vez; después, solo al minuto.
  const v = aplicar([...sesionLarga(), { tipo: "texto", sesion: "s1", ts: T0 + 18, turno: "t2", bloque: "b2", delta: "" }]);
  const f1 = E.filasDe({}, { s1: v });
  assert.equal(f1.s1.estado, "escribiendo");
  assert.equal(f1.s1.titulo, "Prueba");
  assert.equal(f1.s1.hace, undefined);
  // Un delta de texto: la vista cambia, la fila no (ni el objeto de filas).
  const w = R.reducir(v, { tipo: "texto", sesion: "s1", ts: T0 + 18, turno: "t2", bloque: "b2", delta: "biendo" });
  assert.notEqual(w, v);
  assert.equal(E.filasDe(f1, { s1: w }), f1);
  // Una lectura de consumo, tampoco.
  const c = R.reducir(w, { tipo: "consumo", sesion: "s1", ts: T0 + 19, consumo: { limites: [{ ventana: "cinco_horas", usado: 10 }] } });
  assert.equal(E.filasDe(f1, { s1: c }), f1);
  // Terminar el turno sí: la fila dice «Lista · hace X» desde el último evento.
  const q = R.reducir(c, { tipo: "turno_fin", sesion: "s1", ts: T0 + 90_000, turno: "t2", motivo: "terminado" });
  const f2 = E.filasDe(f1, { s1: q });
  assert.notEqual(f2, f1);
  assert.equal(f2.s1.estado, "quieta");
  assert.equal(f2.s1.conHace, true);
  assert.equal(f2.s1.hace, T0 + 90_000);
  assert.equal(E.lineaDeFila(f2.s1, T0 + 90_000 + 5 * 60_000), "Lista · hace 5 min");
  // Otra sesión que aparece no cambia la fila de la primera.
  const otra = aplicar([hola("s2")], nueva("s2"));
  const f3 = E.filasDe(f2, { s1: q, s2: otra });
  assert.equal(f3.s1, f2.s1);
  assert.equal(E.filasDe(f3, { s1: q }).s2, undefined, "una que se olvida sale");
  // Lo que dicen el rail y la barra de estado.
  const permiso = R.reducir(otra, { tipo: "permiso_pedido", sesion: "s2", ts: T0 + 5, turno: "t9", permiso: "k", pedido: { herramienta: "Bash", clase: "ejecutar", resumen: "ls" } });
  const f4 = E.filasDe(f3, { s1: q, s2: permiso });
  assert.deepEqual(Object.values(f4).filter(E.filaEspera).map((f) => f.id), ["s2"]);
  assert.equal(E.resumenDeSesiones(Object.values(f4)).texto, "Claude · Prueba espera tu permiso");
  assert.equal(E.resumenDeSesiones([f2.s1]).texto, "Claude · Lista");
});

// ── Montar solo los últimos turnos (DEF-221, `ventanaHilo.ts`) ──────────────

const VH = await import(await fuente("../components/claude/conversacion/ventanaHilo.ts"));

/** Una sesión de `n` turnos: mensaje, pasos, globo y «Turno terminado» cada uno. */
const sesionDeTurnos = (n) => {
  const ev = [hola()];
  for (let i = 1; i <= n; i++) {
    const t = `t${i}`;
    const ts = T0 + i * 100;
    ev.push(
      { tipo: "mensaje_usuario", sesion: "s1", ts, turno: t, texto: `Pedido ${i}` },
      { tipo: "turno_inicio", sesion: "s1", ts: ts + 1, turno: t },
      { tipo: "paso_inicio", sesion: "s1", ts: ts + 2, turno: t, paso: `p${i}`, herramienta: "Read", clase: "leer", objeto: `n${i}.md` },
      { tipo: "paso_fin", sesion: "s1", ts: ts + 3, turno: t, paso: `p${i}`, ok: true },
      { tipo: "texto", sesion: "s1", ts: ts + 4, turno: t, bloque: "b", delta: `Respuesta ${i}`, fin: true },
      { tipo: "turno_fin", sesion: "s1", ts: ts + 5, turno: t, motivo: "terminado" },
    );
  }
  return aplicar(ev);
};

test("la ventana del hilo: los últimos turnos, con el mensaje que los abre (DEF-221)", () => {
  const v = sesionDeTurnos(30);
  const bloques = B.enBloques(v.elementos, v.pasos);
  const i = VH.inicioDeVentana(bloques, 20);
  const montados = bloques.slice(i);
  assert.equal(montados.filter((b) => b.tipo === "turno").length, 20);
  // Empieza con lo suelto que precede al turno (el «Turno terminado» del anterior, el mensaje).
  assert.equal(montados[0].tipo, "suelto");
  assert.ok(montados.some((b) => b.tipo === "suelto" && b.el.tipo === "usuario" && b.el.texto === "Pedido 11"));
  assert.ok(!montados.some((b) => b.tipo === "suelto" && b.el.tipo === "usuario" && b.el.texto === "Pedido 10"));
  // Cargar más desde ahí: otros tantos turnos antes; y si no hay tantos, desde el principio.
  const j = VH.inicioDeVentana(bloques, 5, i);
  assert.equal(bloques.slice(j, i).filter((b) => b.tipo === "turno").length, 5);
  assert.equal(VH.inicioDeVentana(bloques, 50, i), 0);
  assert.equal(VH.inicioDeVentana(B.enBloques(sesionDeTurnos(3).elementos, sesionDeTurnos(3).pasos), 20), 0, "una sesión corta, entera");
  assert.equal(VH.inicioDeVentana([], 20), 0);
});

test("la ventana del hilo: dónde está un paso, un globo, una compuerta (DEF-221)", () => {
  let v = sesionDeTurnos(30);
  v = R.reducirTodos(v, [
    { tipo: "mensaje_usuario", sesion: "s1", ts: T0 + 9000, turno: "tp", texto: "Con permiso" },
    { tipo: "turno_inicio", sesion: "s1", ts: T0 + 9001, turno: "tp" },
    { tipo: "permiso_pedido", sesion: "s1", ts: T0 + 9002, turno: "tp", permiso: "k1", pedido: { herramienta: "Bash", clase: "ejecutar", resumen: "ls" } },
  ]);
  const bloques = B.enBloques(v.elementos, v.pasos);
  const deP3 = VH.bloqueDe(bloques, { paso: "p3" });
  assert.ok(deP3 >= 0);
  assert.ok(bloques[deP3].elementos.some((e) => e.tipo === "pasos" && e.pasos.includes("p3")));
  const globo = v.elementos.find((e) => e.tipo === "ia" && e.turno === "t2");
  assert.equal(bloques[VH.bloqueDe(bloques, { globo: globo.id })].turno, "t2");
  assert.equal(bloques[VH.bloqueDe(bloques, { compuerta: "k1" })].turno, "tp");
  assert.equal(VH.bloqueDe(bloques, { paso: "k1" }), VH.bloqueDe(bloques, { compuerta: "k1" }), "la compuerta también es un paso de la línea");
  assert.equal(VH.bloqueDe(bloques, { paso: "no-existe" }), -1);
  assert.equal(VH.bloqueDe(bloques, { todo: true }), 0);
  assert.ok(VH.bloqueDe(bloques, { paso: "p3" }) < VH.inicioDeVentana(bloques, 20), "un paso viejo queda fuera de lo montado");
});

// ── Los pasos en cubetas y la versión por turno (DEF-221) ───────────────────

const M = await import(modeloUrl);

test("los pasos en cubetas: cambiar un paso copia solo su cubeta (DEF-221)", () => {
  const v = aplicar(sesionLarga().slice(0, -2));
  assert.equal(v.pasos.total, M.todosLosPasos(v.pasos).length);
  assert.equal(v.pasos.cubetas.length, M.CUBETAS_PASOS);
  const w = R.reducir(v, { tipo: "paso_fin", sesion: "s1", ts: T0 + 16, turno: "t2", paso: "p3", ok: true });
  const k = M.cubetaDe("p3");
  for (let i = 0; i < M.CUBETAS_PASOS; i++) {
    if (i === k) assert.notEqual(w.pasos.cubetas[i], v.pasos.cubetas[i], "la cubeta del paso es otra");
    else assert.equal(w.pasos.cubetas[i], v.pasos.cubetas[i], `la cubeta ${i} es la misma`);
  }
  assert.equal(w.pasos.total, v.pasos.total, "reemplazar no suma");
  assert.equal(M.pasoDe(v.pasos, "p3").estado, "en_curso", "la vista de antes no cambió");
  // Uno nuevo suma; un id raro no rompe nada.
  const x = R.reducir(w, { tipo: "paso_inicio", sesion: "s1", ts: T0 + 17, turno: "t2", paso: "__proto__", herramienta: "Read", clase: "leer", objeto: "c.md" });
  assert.equal(x.pasos.total, w.pasos.total + 1);
  assert.equal(M.pasoDe(x.pasos, "__proto__").objeto, "c.md");
  assert.equal(M.pasoDe(w.pasos, "constructor"), undefined);
  assert.equal(M.pasoDe(M.pasosVacios(), "p1"), undefined);
  const armado = M.mapaDePasos(M.todosLosPasos(x.pasos));
  assert.equal(armado.total, x.pasos.total);
  for (const p of M.todosLosPasos(x.pasos)) assert.equal(M.pasoDe(armado, p.id), p);
});

test("la versión de cada rastro: sube con sus pasos y sus subagentes, no con los de otro (DEF-221)", () => {
  const v = aplicar(sesionLarga().slice(0, -2));
  // El rastro donde se ve un paso, y su versión.
  const rastro = (vista, paso) => vista.elementos.find((e) => e.tipo === "pasos" && e.pasos.includes(paso)).id;
  const ver = (vista, paso) => vista.versionesRastro?.[rastro(vista, paso)] ?? 0;
  // Un texto no cambia ningún paso.
  const w = R.reducir(v, { tipo: "texto", sesion: "s1", ts: T0 + 17, turno: "t2", bloque: "b2", delta: "Escri" });
  assert.equal(w.versionesRastro, v.versionesRastro);
  // Terminar p3 (t2) sube su rastro, no el de t1.
  const x = R.reducir(v, { tipo: "paso_fin", sesion: "s1", ts: T0 + 16, turno: "t2", paso: "p3", ok: true });
  assert.ok(ver(x, "p3") > ver(v, "p3"));
  assert.equal(ver(x, "p1"), ver(v, "p1"));
  // El subagente a1 se ve en el rastro de t1 (lo lanzó p2 y terminó ahí): cambiarlo lo sube.
  const y = R.reducir(x, { tipo: "agente_inicio", sesion: "s1", ts: T0 + 20, agente: "a1", tipo_agente: "Explore", tarea: "otra vez" });
  assert.ok(ver(y, "p1") > ver(x, "p1"));
  assert.equal(ver(y, "p3"), ver(x, "p3"));
  // Los pasos de un subagente van a su conversación, no a un rastro de la sesión: no suben nada.
  const z = R.reducir(y, { tipo: "paso_fin", sesion: "s1", ts: T0 + 21, turno: "t1", paso: "ap1", ok: true, agente: "a1" });
  assert.equal(ver(z, "p3"), ver(y, "p3"));
  // Y el comparador del turno lo usa: t1 igual ante un paso de t2, distinto ante su agente.
  const ctx = { abrir: () => {}, primerasEdiciones: new Set() };
  const props = (vista) => {
    const bs = B.enBloques(vista.elementos, vista.pasos);
    return { bloque: bs.find((b) => b.tipo === "turno" && b.turno === "t1" && b.elementos.some((e) => e.tipo === "pasos")), vista, ctx, acciones: ctx, clase: "" };
  };
  assert.ok(B.turnoIgual(props(v), props(x)), "un paso de t2 no redibuja t1");
  assert.ok(!B.turnoIgual(props(x), props(y)), "su agente sí");
});

/** ¿Dice el comparador «igual» cuando paso por paso no lo es? Sería un turno que no se redibuja y debía. */
function versionesSonSeguras(eventos) {
  const ctx = { abrir: () => {}, primerasEdiciones: new Set() };
  const sinVersiones = (vista) => ({ ...vista, versionesRastro: undefined });
  let v = nueva();
  let comparados = 0;
  for (const e of eventos) {
    const w = R.reducir(v, e);
    const antes = B.enBloques(v.elementos, v.pasos);
    const despues = B.enBloques(w.elementos, w.pasos);
    for (const b of despues) {
      if (b.tipo !== "turno") continue;
      const a = antes.find((x) => x.tipo === "turno" && x.id === b.id);
      if (!a || a !== b) continue; // el bloque cambió: se redibuja igual
      const p = (vista, bloque) => ({ bloque, vista, ctx, acciones: ctx, clase: "" });
      const conV = B.turnoIgual(p(v, a), p(w, b));
      const sinV = B.turnoIgual(p(sinVersiones(v), a), p(sinVersiones(w), b));
      if (conV && !sinV) return `después de ${JSON.stringify(e)}, el turno ${b.turno} quedaría sin redibujar`;
      comparados++;
    }
    v = w;
  }
  return comparados;
}

test("la versión por turno nunca deja sin redibujar un turno que cambió (DEF-221)", () => {
  for (const eventos of [sesionDemo("s1", T0), sesionLarga()]) {
    const r = versionesSonSeguras(eventos);
    assert.equal(typeof r, "number", r);
    assert.ok(r > 0);
  }
  // Agentes que terminan en otro turno, permisos de agentes, chau y reintentos.
  const s = "s1";
  const r = versionesSonSeguras([
    hola(s),
    { tipo: "mensaje_usuario", sesion: s, ts: T0 + 1, turno: "t1", texto: "Uno" },
    { tipo: "turno_inicio", sesion: s, ts: T0 + 2, turno: "t1" },
    { tipo: "paso_inicio", sesion: s, ts: T0 + 3, turno: "t1", paso: "task", herramienta: "Task", clase: "agente" },
    { tipo: "agente_inicio", sesion: s, ts: T0 + 4, agente: "a1", tipo_agente: "Explore", tarea: "x", padre_paso: "task" },
    { tipo: "pensando", sesion: s, ts: T0 + 5, turno: "t1", agente: "a1" },
    { tipo: "permiso_pedido", sesion: s, ts: T0 + 6, turno: "t1", permiso: "k", agente: "a1", pedido: { herramienta: "Bash", clase: "ejecutar", resumen: "ls" } },
    { tipo: "permiso_resuelto", sesion: s, ts: T0 + 7, permiso: "k", decision: "permitir", por: "usuario" },
    { tipo: "paso_fin", sesion: s, ts: T0 + 8, turno: "t1", paso: "task", ok: true },
    { tipo: "texto", sesion: s, ts: T0 + 9, turno: "t1", bloque: "b", delta: "Sigue en segundo plano", fin: true },
    { tipo: "turno_fin", sesion: s, ts: T0 + 10, turno: "t1", motivo: "terminado" },
    { tipo: "mensaje_usuario", sesion: s, ts: T0 + 11, turno: "t2", texto: "Dos" },
    { tipo: "turno_inicio", sesion: s, ts: T0 + 12, turno: "t2" },
    { tipo: "reintento", sesion: s, ts: T0 + 13, intento: 1, maximo: 3, motivo: "sobrecarga" },
    { tipo: "pensando", sesion: s, ts: T0 + 14, turno: "t2" },
    { tipo: "paso_inicio", sesion: s, ts: T0 + 15, turno: "t2", paso: "ap", herramienta: "Read", clase: "leer", objeto: "a.md", agente: "a1" },
    { tipo: "agente_fin", sesion: s, ts: T0 + 16, agente: "a1", ok: true, pasos: 2 },
    { tipo: "agente_inicio", sesion: s, ts: T0 + 17, agente: "a1", tipo_agente: "Explore", tarea: "retomado" },
    { tipo: "chau", sesion: s, ts: T0 + 18 },
  ]);
  assert.equal(typeof r, "number", r);
});

test("la primera edición de cada turno: con la caché, lo mismo que sin ella (DEF-221)", () => {
  const ev = [...sesionLarga()];
  ev.push(
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 30, turno: "t2", paso: "e1", herramienta: "Edit", clase: "editar", objeto: "x.md" },
    { tipo: "paso_fin", sesion: "s1", ts: T0 + 31, turno: "t2", paso: "e1", ok: true, diferencia: { ruta: "x.md", agregadas: 1, quitadas: 0 } },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 32, turno: "t2", paso: "e2", herramienta: "Edit", clase: "editar", objeto: "y.md" },
    { tipo: "paso_fin", sesion: "s1", ts: T0 + 33, turno: "t2", paso: "e2", ok: true, diferencia: { ruta: "y.md", agregadas: 1, quitadas: 0 } },
  );
  const cache = new Map();
  let v = nueva();
  for (const e of ev) {
    v = R.reducir(v, e);
    const conCache = B.clavesDeEdiciones(v.elementos, v.pasos, v.versionesRastro, cache);
    const sinCache = B.clavesDeEdiciones(v.elementos, v.pasos, undefined, new Map());
    assert.equal(conCache, sinCache, `tras ${e.tipo} ${e.paso ?? ""}`);
  }
  assert.equal(B.clavesDeEdiciones(v.elementos, v.pasos, v.versionesRastro, cache), "e1");
});

// ── La cola (§ 4.9): vive en el store, aparte de la vista ───────────────────
const C = await import(await fuente("../lib/ia/sesion/cola.ts"));

test("la cola: el primero sale con la sesión quieta y que puede escribir", () => {
  const m = (id, extra = {}) => ({ id, texto: id, adjuntos: [], creado: T0, ...extra });
  const quieta = { estado: "quieta", capacidades: ["escribir"] };
  assert.equal(C.queSale(quieta, []), null);
  assert.deepEqual(C.queSale(quieta, [m("a"), m("b")]), { tipo: "enviar", mensaje: m("a") });
  assert.deepEqual(C.queSale(quieta, [m("a", { noEnviado: true }), m("b")]).mensaje.id, "b", "lo no enviado no sale solo");
  assert.equal(C.queSale({ ...quieta, estado: "trabajando" }, [m("a")]), null);
  assert.equal(C.queSale({ ...quieta, capacidades: [] }, [m("a")]), null, "sin `escribir` espera");
  assert.deepEqual(C.queSale({ ...quieta, estado: "terminada" }, [m("a")]), { tipo: "no_enviados" });
  assert.equal(C.queSale({ ...quieta, estado: "terminada" }, [m("a", { noEnviado: true })]), null);
  assert.equal(C.hayEnCola([m("a", { noEnviado: true })]), false);
  assert.equal(C.hayEnCola([m("a")]), true);
});

test("la cola: reordenar devuelve la misma cola si no se puede", () => {
  const cola = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assert.deepEqual(C.moverEnCola(cola, "b", -1).map((x) => x.id), ["b", "a", "c"]);
  assert.deepEqual(C.moverEnCola(cola, "b", 1).map((x) => x.id), ["a", "c", "b"]);
  assert.equal(C.moverEnCola(cola, "a", -1), cola);
  assert.equal(C.moverEnCola(cola, "c", 1), cola);
  assert.equal(C.moverEnCola(cola, "x", 1), cola);
});

test("la vista ya no tiene cola: el reductor no la crea ni la arrastra", () => {
  const v = aplicar(sesionDemo("s1"), nueva());
  assert.equal("cola" in v, false);
  assert.equal("cola" in nueva(), false);
});

test("el primer mensaje es un mensaje en cola: espera el saludo y la capacidad `escribir`", () => {
  const primero = { id: "p", texto: "Revisa la bandeja", adjuntos: ["Bandeja.md"], creado: T0 };
  // Recién lanzada: la vista existe, sin conexión y sin capacidades.
  let v = nueva();
  assert.equal(C.queSale(v, [primero]), null);
  // Saluda con `escribir`: queda quieta y sale, con sus adjuntos.
  v = R.reducir(v, { ...hola(), capacidades: ["conversacion", "escribir"] });
  assert.equal(v.estado, "quieta");
  assert.deepEqual(C.queSale(v, [primero]), { tipo: "enviar", mensaje: primero });
  // Un adaptador sin `escribir` no lo recibe: queda en la cola.
  assert.equal(C.queSale(R.reducir(nueva(), hola()), [primero]), null);
  // Si la sesión termina antes de saludar, queda «No se envió».
  assert.deepEqual(C.queSale(R.reducir(nueva(), { tipo: "chau", sesion: "s1", ts: T0 + 1 }), [primero]), { tipo: "no_enviados" });
});

test("¿está viva? Una sola regla para la pestaña, el panel de sesiones y soltar el vault", () => {
  const base = { lanzada: false, demo: false, enLista: false };
  assert.equal(E.estaViva(base), false, "ni lanzada, ni demo, ni viva en la lista");
  assert.equal(E.estaViva({ ...base, lanzada: true }), true, "recién lanzada, aún sin vista");
  assert.equal(E.estaViva({ ...base, demo: true, estado: "quieta" }), true);
  assert.equal(E.estaViva({ ...base, enLista: true, estado: "pensando" }), true);
  for (const k of ["lanzada", "demo", "enLista"]) {
    assert.equal(E.estaViva({ ...base, [k]: true, estado: "terminada" }), false, `terminada gana a ${k}`);
  }
});

test("un solo módulo de formato: «hace X», la hora con día, los tokens y la frase abreviada", () => {
  const MIN = 60_000;
  assert.equal(F.haceCuanto(T0, T0 + 30_000), "hace un momento");
  assert.equal(F.haceCuanto(T0, T0 + 90_000), "hace 1 min", "minutos cumplidos, hacia abajo");
  assert.equal(F.haceCuanto(T0, T0 + 150 * MIN), "hace 2 h");
  assert.equal(F.haceCuanto(T0, T0 + 30 * 60 * MIN), "ayer");
  assert.equal(F.haceCuanto(T0, T0 + 5 * 24 * 60 * MIN), "hace 5 días");
  assert.equal(F.haceCuanto(T0 + MIN, T0), "hace un momento", "un futuro no da negativos");
  const hoy = new Date(2026, 10, 28, 14, 20).getTime();
  assert.equal(F.horaConDia(hoy, hoy + 60 * MIN), "14:20");
  assert.equal(F.horaConDia(hoy - 24 * 60 * MIN, hoy), "ayer 14:20");
  assert.equal(F.horaConDia(new Date(2026, 10, 2, 9, 5).getTime(), hoy), "02/11 09:05");
  assert.equal(F.miles(950), "950");
  assert.equal(F.miles(41_234), "41,2 k");
  assert.equal(F.miles(41_000), "41 k");
  assert.equal(F.miles(1_250_000), "1,3 M");
  // La línea de estado es la línea de actividad abreviada (§ 3.3): sin agente ni detalle.
  const a = { verbo: "Leyendo", objeto: "Notas/Bandeja.md", desde: T0, tono: "trabaja", agente: { tipo: "Explore", verbo: "Buscando" }, detalle: "x" };
  assert.equal(F.fraseDeActividad(a), "Leyendo Bandeja");
  assert.equal(F.textoActividad(a), "Leyendo Bandeja · Explore está buscando · x");
  assert.equal(F.fraseDeActividad({ verbo: "Ejecutando", objeto: "npm test" }), "Ejecutando npm test");
});

test("el cascarón dice el límite con el nombre de su ventana (`nombreVentana`)", () => {
  const v = (ventana) => ({ estado: "limite", consumo: { limites: [{ ventana, usado: 100 }] } });
  assert.equal(E.estadoEnPalabras(v("semana")).texto, "Límite semanal alcanzado");
  assert.equal(E.estadoEnPalabras(v("cinco_horas")).texto, "Límite de 5 horas alcanzado");
  assert.equal(E.estadoEnPalabras({ estado: "limite", consumo: { limites: [] } }).texto, "Límite de 5 horas alcanzado");
  assert.equal(E.estadoEnPalabras({ estado: "arrancando", consumo: { limites: [] } }).texto, "Arrancando");
});

// ── DEF-228: un subagente retomado (`SendMessage`) vuelve al bloque «Subagentes» ──

/**
 * La secuencia real de un subagente que termina y Claude retoma con
 * `SendMessage` («Resuming agent …», el mismo `agentId` y la misma
 * transcripción): su `turn.complete` da `agente_fin`; el turno nuevo del agente
 * llega con el mismo agente y, con el adaptador nuevo, un `agente_inicio` otra
 * vez (sin `padre_paso`).
 */
const retomado = (conAnuncio = true) => [
  hola(),
  { tipo: "turno_inicio", sesion: "s1", ts: T0, turno: "t1" },
  { tipo: "paso_inicio", sesion: "s1", ts: T0 + 1, turno: "t1", paso: "task", herramienta: "Agent", clase: "agente" },
  { tipo: "agente_inicio", sesion: "s1", ts: T0 + 2, agente: "a1", padre_paso: "task", tipo_agente: "general-purpose", tarea: "Arreglar DEF" },
  { tipo: "paso_inicio", sesion: "s1", ts: T0 + 3, turno: "t1", paso: "ap1", herramienta: "Read", clase: "leer", objeto: "a.md", agente: "a1" },
  { tipo: "paso_fin", sesion: "s1", ts: T0 + 4, turno: "t1", paso: "ap1", ok: true, agente: "a1" },
  { tipo: "paso_fin", sesion: "s1", ts: T0 + 5, turno: "t1", paso: "task", ok: true },
  { tipo: "agente_fin", sesion: "s1", ts: T0 + 10_000, agente: "a1", ok: true, pasos: 1, duracion_ms: 10_000 },
  { tipo: "turno_fin", sesion: "s1", ts: T0 + 11_000, turno: "t1", motivo: "terminado" },
  // Turno nuevo de la sesión: Claude le manda un SendMessage al agente.
  { tipo: "turno_inicio", sesion: "s1", ts: T0 + 60_000, turno: "t2" },
  { tipo: "paso_inicio", sesion: "s1", ts: T0 + 60_001, turno: "t2", paso: "send", herramienta: "SendMessage", clase: "otro" },
  { tipo: "paso_fin", sesion: "s1", ts: T0 + 60_002, turno: "t2", paso: "send", ok: true },
  ...(conAnuncio
    ? [{ tipo: "agente_inicio", sesion: "s1", ts: T0 + 60_003, agente: "a1", tipo_agente: "general-purpose", tarea: "Arreglar DEF", encargo: "Sigue con esto" }]
    : []),
  { tipo: "turno_inicio", sesion: "s1", ts: T0 + 60_003, turno: "t-a1-2", agente: "a1" },
  { tipo: "pensando", sesion: "s1", ts: T0 + 60_004, turno: "t2", agente: "a1" },
];

test("un agente terminado que se retoma vuelve a trabajar, con un tramo nuevo (DEF-228)", () => {
  for (const conAnuncio of [true, false]) {
    let v = aplicar(retomado(conAnuncio));
    const a = v.agentes.a1;
    assert.equal(a.estado, "trabajando", `vuelve a trabajar (anuncio: ${conAnuncio})`);
    assert.equal(a.actividad.clase, "pensando");
    assert.equal(a.tramo, T0 + 60_003);
    assert.equal(a.pasosAntes, 1);
    assert.equal(a.pasos, 1, "conserva los pasos acumulados");
    assert.equal(a.inicio, T0 + 2, "la hora del encargo no cambia");
    assert.equal(a.padrePaso, "task", "conserva de dónde salió");
    assert.equal(a.tarea, "Arreglar DEF");
    assert.equal(a.turno, "t2", "es de este turno");
    assert.equal(a.fin, undefined);
    assert.equal(v.estado, "esperando_agentes");
    assert.equal(v.actividad.desde, T0 + 60_003, "la espera cuenta desde que volvió");
    // Trabaja: un paso suyo.
    v = aplicar([{ tipo: "paso_inicio", sesion: "s1", ts: T0 + 61_000, turno: "t2", paso: "ap2", herramienta: "Edit", clase: "editar", objeto: "b.md", agente: "a1" }], v);
    assert.equal(v.agentes.a1.pasos, 2);
    // Termina otra vez: un segundo «Terminó …», en su lugar, sin tocar el primero.
    v = aplicar(
      [
        { tipo: "paso_fin", sesion: "s1", ts: T0 + 62_000, turno: "t2", paso: "ap2", ok: true, agente: "a1" },
        { tipo: "agente_fin", sesion: "s1", ts: T0 + 64_000, agente: "a1", ok: true, pasos: 3, duracion_ms: 4_000 },
      ],
      v,
    );
    const fines = todosLosPasos(v.pasos).filter((x) => x.especial === "agente_fin").sort((x, y) => x.inicio - y.inicio);
    assert.equal(fines.length, 2);
    assert.equal(fines[0].resumen, "1 paso · 10 s", "el primero queda como estaba");
    assert.equal(fines[0].turno, "t1");
    assert.equal(fines[1].resumen, "2 pasos · 4 s", "el segundo cuenta su tramo");
    assert.equal(fines[1].turno, "t2");
    assert.equal(v.elementos.at(-1).tipo, "pasos");
    assert.ok(v.elementos.at(-1).pasos.includes(fines[1].id), "al final del rastro del turno t2");
    const rastroT1 = v.elementos.find((e) => e.tipo === "pasos" && e.pasos.includes(fines[0].id));
    assert.equal(rastroT1.turno, "t1", "el primero sigue en el turno t1");
    assert.equal(v.agentes.a1.estado, "terminado");
    assert.equal(v.agentes.a1.pasos, 3);
    const marcas = v.agentes.a1.elementos.filter((e) => e.tipo === "marca" && e.clase === "devolvio");
    assert.equal(marcas.length, 2);
    assert.notEqual(marcas[0].id, marcas[1].id, "ids distintos");
    assert.match(marcas[1].texto, /2 pasos · 4 s/);
  }
});

test("un agente que se retoma dos veces deja tres «Terminó», y el fin repetido no cuenta (DEF-228)", () => {
  let v = aplicar(retomado());
  const tramo = (ts, pasos) => [
    { tipo: "paso_inicio", sesion: "s1", ts, turno: "t2", paso: `p${ts}`, herramienta: "Read", clase: "leer", objeto: "x.md", agente: "a1" },
    { tipo: "paso_fin", sesion: "s1", ts: ts + 1, turno: "t2", paso: `p${ts}`, ok: true, agente: "a1" },
    { tipo: "agente_fin", sesion: "s1", ts: ts + 2, agente: "a1", ok: true, pasos },
  ];
  v = aplicar(tramo(T0 + 70_000, 2), v);
  v = aplicar([{ tipo: "agente_fin", sesion: "s1", ts: T0 + 70_002, agente: "a1", ok: true, pasos: 2 }], v);
  assert.equal(todosLosPasos(v.pasos).filter((x) => x.especial === "agente_fin").length, 2, "el fin repetido no deja otro");
  assert.equal(v.agentes.a1.elementos.filter((e) => e.clase === "devolvio").length, 2);
  // Sin anuncio: la actividad del agente basta para retomarlo.
  v = aplicar([{ tipo: "pensando", sesion: "s1", ts: T0 + 80_000, turno: "t2", agente: "a1" }], v);
  assert.equal(v.agentes.a1.estado, "trabajando", "un «pensando» de un terminado no es vacío");
  v = aplicar(tramo(T0 + 80_010, 3), v);
  const fines = todosLosPasos(v.pasos).filter((x) => x.especial === "agente_fin").sort((x, y) => x.inicio - y.inicio);
  assert.equal(fines.length, 3);
  assert.match(fines[2].resumen, /^1 paso · /, "sin duración del adaptador, la del tramo");
  // El cierre vacío de un globo después de terminar no lo retoma.
  v = aplicar([{ tipo: "texto", sesion: "s1", ts: T0 + 90_000, turno: "t2", bloque: "z", delta: "", fin: true, agente: "a1" }], v);
  assert.equal(v.agentes.a1.estado, "terminado");
  assert.equal(v.agentes.a1.actividad.clase, "terminado");
  // Un fallido también se retoma (con un permiso que pide).
  v = aplicar(
    [
      { tipo: "agente_fin", sesion: "s1", ts: T0 + 95_000, agente: "a1", ok: false, pasos: 3 },
      { tipo: "permiso_pedido", sesion: "s1", ts: T0 + 96_000, turno: "t2", permiso: "pm", pedido: { herramienta: "Bash", resumen: "x" }, agente: "a1" },
    ],
    v,
  );
  assert.equal(v.agentes.a1.estado, "esperando_permiso");
});

test("rehacer la vista desde el registro con un agente en curso no lo pierde ni lo deja viejo (DEF-228)", () => {
  const eventos = retomado();
  // El registro, como lo lee Rust, con el nombre de la sesión al final.
  const registro = [...eventos.slice(0, -2), { tipo: "titulo", sesion: "s1", ts: T0 + 60_003, titulo: "Prueba" }];
  // Lo vivo mientras se leía: los dos primeros ya estaban escritos en el
  // registro, y llegan más (con un ui_mod, que no se registra, entre medio).
  const vivos = [...eventos.slice(-4, -2), { tipo: "ui_mod", sesion: "s1", ts: T0 + 60_003, sitio: "banda" }, ...eventos.slice(-2)];
  const unidos = R.unirRegistroYVivos(registro, vivos);
  assert.equal(unidos.length, registro.length + 3, "sin repetir lo que ya estaba");
  assert.deepEqual(unidos.slice(-2), eventos.slice(-2));
  const rehecha = aplicar(unidos);
  const directa = aplicar(eventos);
  assert.equal(rehecha.agentes.a1.estado, "trabajando");
  assert.deepEqual(rehecha.agentes.a1, directa.agentes.a1, "el mismo agente que en vivo");
  assert.deepEqual(rehecha.ordenAgentes, directa.ordenAgentes);
  // Con las claves en otro orden (otra serialización) también se reconocen.
  const reordenado = vivos.map((e) => Object.fromEntries(Object.entries(e).reverse()));
  assert.equal(R.unirRegistroYVivos(registro, reordenado).length, registro.length + 3);
  // Sin nada en común: todo lo vivo va después.
  assert.equal(R.unirRegistroYVivos(registro.slice(0, 3), eventos.slice(-2)).length, 5);
  // Sin vivos: el registro tal cual.
  assert.deepEqual(R.unirRegistroYVivos(registro, []), registro);
  // El registro de una sesión con un agente en curso lo deja trabajando, con su tarea.
  const enCurso = aplicar(eventos.slice(0, 6));
  assert.equal(enCurso.agentes.a1.estado, "trabajando");
  assert.equal(enCurso.agentes.a1.tarea, "Arreglar DEF");
});

// ── Las preguntas de Claude (DEF-229) ───────────────────────────────────────

const P = await import(await fuente("../lib/ia/sesion/preguntas.ts"));
const BIBLIO = {
  pregunta: "¿Qué biblioteca usamos?",
  encabezado: "Biblioteca",
  opciones: [{ etiqueta: "date-fns", descripcion: "Funciones sueltas." }, { etiqueta: "Luxon", vista_previa: "DateTime.now()" }],
  multiple: false,
};
const PARTES = { pregunta: "¿Qué partes activamos?", encabezado: "Partes", opciones: [{ etiqueta: "Panel" }, { etiqueta: "Menú" }, { etiqueta: "Atajo" }], multiple: true };
const conPregunta = (preguntas, extra = {}) => [
  hola(),
  { tipo: "mensaje_usuario", sesion: "s1", ts: T0 + 1, turno: "t1", texto: "Elige tú" },
  { tipo: "turno_inicio", sesion: "s1", ts: T0 + 2, turno: "t1" },
  { tipo: "paso_inicio", sesion: "s1", ts: T0 + 3, turno: "t1", paso: "tu1", herramienta: "AskUserQuestion", clase: "otro", ...(extra.agente ? { agente: extra.agente } : {}) },
  { tipo: "pregunta", sesion: "s1", ts: T0 + 4, turno: "t1", pregunta: "preg-tu1", paso: "tu1", preguntas, ...extra },
];

test("una pregunta simple: la tarjeta en la hifa, la sesión espera tu respuesta; respondida, el resumen", () => {
  let v = aplicar(conPregunta([BIBLIO]));
  assert.equal(v.estado, "esperando_respuesta");
  assert.equal(v.actividad.clase, "pregunta");
  assert.equal(v.actividad.verbo, "Claude te hace una pregunta");
  assert.equal(v.actividad.objeto, "Biblioteca");
  assert.deepEqual(v.actividad.destino, { tipo: "pregunta", id: "preg-tu1" });
  assert.deepEqual(v.preguntasPendientes, ["preg-tu1"]);
  assert.deepEqual(v.permisosPendientes, [], "no es un permiso: Alt+P y Alt+N no la tocan");
  const el = v.elementos.at(-1);
  assert.equal(el.tipo, "pregunta");
  assert.equal(el.estado, "pendiente");
  assert.equal(E.estadoEnPalabras(v).texto, "Espera tu respuesta");
  assert.ok(E.filaEspera(E.filaDeVista(v)), "el rail la cuenta como que espera al usuario");
  assert.ok(F.estaOcupada(v.estado));
  // Un aviso del motor de que espera en la terminal es el de este mismo diálogo.
  v = R.reducir(v, { tipo: "espera_terminal", sesion: "s1", ts: T0 + 5, detalle: "Claude te hace una pregunta." });
  assert.equal(v.esperaTerminal, undefined);
  assert.equal(v.estado, "esperando_respuesta");
  // La respuesta: la tarjeta queda como resumen y la sesión sigue.
  v = R.reducirTodos(v, [
    { tipo: "pregunta_resuelta", sesion: "s1", ts: T0 + 6, pregunta: "preg-tu1", por: "usuario", respuestas: { "¿Qué biblioteca usamos?": "Luxon" } },
    { tipo: "paso_fin", sesion: "s1", ts: T0 + 7, turno: "t1", paso: "tu1", ok: true },
  ]);
  const hecha = v.elementos.find((e) => e.tipo === "pregunta");
  assert.equal(hecha.estado, "respondida");
  assert.equal(hecha.por, "usuario");
  assert.deepEqual(v.preguntasPendientes, []);
  assert.notEqual(v.estado, "esperando_respuesta");
  assert.equal(P.resumenRespuestas(hecha.preguntas, hecha.respuestas), "Biblioteca: Luxon");
});

test("una pregunta que no llegó al complemento se lee en la pestaña y espera en la terminal (DEF-238)", () => {
  const base = conPregunta([BIBLIO]).slice(0, -1);
  const aviso = { tipo: "espera_terminal", sesion: "s1", ts: T0 + 5, detalle: "Claude te hace una pregunta.", paso: "tu1", preguntas: [BIBLIO], version_servicio: "2.1.326" };
  const abiertos = (v) => v.elementos.filter((e) => e.tipo === "sistema" && e.clase === "terminal" && !e.resuelto);
  let v = aplicar([...base, { tipo: "espera_terminal", sesion: "s1", ts: T0 + 4, detalle: "genérico" }, aviso]);
  assert.equal(abiertos(v).length, 1, "reemplaza al genérico");
  assert.deepEqual(abiertos(v)[0].sinLlegar, { preguntas: [BIBLIO], version: "2.1.326" });
  v = R.reducir(v, { tipo: "espera_terminal", sesion: "s1", ts: T0 + 6, detalle: "genérico" });
  assert.equal(abiertos(v).length, 1, "el genérico que llega después no se repite");
  // Otro paso del mismo turno que empieza y termina no la da por respondida.
  v = R.reducirTodos(v, [
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 7, turno: "t1", paso: "tu2", herramienta: "Read", clase: "leer" },
    { tipo: "paso_fin", sesion: "s1", ts: T0 + 8, turno: "t1", paso: "tu2", ok: true },
  ]);
  assert.equal(v.estado, "esperando_terminal");
  // Respondida en la terminal: termina su paso.
  v = R.reducir(v, { tipo: "paso_fin", sesion: "s1", ts: T0 + 9, turno: "t1", paso: "tu1", ok: true });
  assert.equal(v.esperaTerminal, undefined);
  assert.equal(abiertos(v).length, 0);
});

test("varias preguntas, una múltiple, con «Otro»: lo que se elige da la respuesta de Claude Code", () => {
  const v = aplicar(conPregunta([BIBLIO, PARTES]));
  assert.equal(v.actividad.verbo, "Claude te hace 2 preguntas");
  let e1 = P.ELECCION_VACIA;
  let e2 = P.ELECCION_VACIA;
  assert.equal(P.respuestasDe([BIBLIO, PARTES], [e1, e2]), null, "sin responder, no se puede");
  e1 = P.elegir(BIBLIO, e1, "date-fns");
  e1 = P.elegir(BIBLIO, e1, "Luxon");
  assert.deepEqual(e1.elegidas, ["Luxon"], "una sola: la nueva reemplaza");
  e2 = P.elegir(PARTES, e2, "Atajo");
  e2 = P.elegir(PARTES, e2, "Panel");
  assert.deepEqual(P.respuestasDe([BIBLIO, PARTES], [e1, e2]), { "¿Qué biblioteca usamos?": "Luxon", "¿Qué partes activamos?": "Panel, Atajo" });
  // «Otro»: escribir lo marca; vacío, no responde.
  e1 = P.elegir(BIBLIO, e1, null);
  assert.equal(P.respuestaDe(BIBLIO, e1), "", "«Otro» sin texto no es una respuesta");
  e1 = P.escribirOtro(BIBLIO, P.ELECCION_VACIA, "Temporal");
  assert.equal(P.respuestaDe(BIBLIO, e1), "Temporal");
  e2 = P.escribirOtro(PARTES, e2, "Barra");
  assert.equal(P.respuestaDe(PARTES, e2), "Panel, Atajo, Barra");
  // Una de número fuera de rango no es una respuesta.
  const N = { pregunta: "¿Cuántas?", opciones: [], multiple: false, forma: "numero", min: 1, max: 5 };
  assert.equal(P.respuestaDe(N, P.escribirOtro(N, P.ELECCION_VACIA, "9")), "");
  assert.equal(P.respuestaDe(N, P.escribirOtro(N, P.ELECCION_VACIA, "3")), "3");
  assert.equal(P.resumenRespuestas([BIBLIO, PARTES], { "¿Qué biblioteca usamos?": "Luxon", "¿Qué partes activamos?": "Panel" }), "Biblioteca: Luxon · Partes: Panel");
});

test("contestada en la terminal cruda: la tarjeta se cierra sola (con lo que se respondió, o sin saberlo)", () => {
  // Con las respuestas que trajo el adaptador.
  let v = R.reducir(aplicar(conPregunta([BIBLIO])), {
    tipo: "pregunta_resuelta", sesion: "s1", ts: T0 + 6, pregunta: "preg-tu1", por: "terminal", respuestas: { "¿Qué biblioteca usamos?": "date-fns" },
  });
  let el = v.elementos.find((e) => e.tipo === "pregunta");
  assert.equal(el.estado, "respondida");
  assert.equal(el.por, "terminal");
  // Sin aviso: el paso de la herramienta terminó, así que ya no espera.
  v = R.reducir(aplicar(conPregunta([BIBLIO])), { tipo: "paso_fin", sesion: "s1", ts: T0 + 6, turno: "t1", paso: "tu1", ok: true });
  el = v.elementos.find((e) => e.tipo === "pregunta");
  assert.equal(el.estado, "cerrada");
  assert.equal(el.por, "terminal");
  assert.deepEqual(v.preguntasPendientes, []);
  // Un turno que se corta también la cierra.
  v = R.reducir(aplicar(conPregunta([BIBLIO])), { tipo: "turno_fin", sesion: "s1", ts: T0 + 6, turno: "t1", motivo: "interrumpido" });
  assert.equal(v.elementos.find((e) => e.tipo === "pregunta").estado, "cerrada");
  assert.equal(v.estado, "quieta");
});

test("la pregunta de un subagente: la tarjeta en la sesión y el subagente espera tu respuesta", () => {
  let v = aplicar([
    ...conPregunta([BIBLIO], { agente: "ag1" }).slice(0, 3),
    { tipo: "agente_inicio", sesion: "s1", ts: T0 + 3, agente: "ag1", tipo_agente: "Explore", tarea: "Buscar" },
    { tipo: "pregunta", sesion: "s1", ts: T0 + 4, turno: "t1", pregunta: "preg-x", preguntas: [BIBLIO], agente: "ag1" },
  ]);
  assert.equal(v.agentes.ag1.estado, "esperando_respuesta");
  assert.equal(v.estado, "esperando_respuesta");
  const el = v.elementos.find((e) => e.tipo === "pregunta");
  assert.equal(el.agente, "ag1", "va en la conversación de la sesión, donde se responde");
  assert.ok(!(v.agentes.ag1.elementos ?? []).some((e) => e.tipo === "pregunta"));
  v = R.reducir(v, { tipo: "pregunta_resuelta", sesion: "s1", ts: T0 + 5, pregunta: "preg-x", por: "usuario", respuestas: { "¿Qué biblioteca usamos?": "Luxon" } });
  assert.equal(v.agentes.ag1.estado, "trabajando");
});

test("la sesión termina con una pregunta pendiente: se cierra", () => {
  const v = R.reducir(aplicar(conPregunta([BIBLIO])), { tipo: "chau", sesion: "s1", ts: T0 + 9 });
  assert.equal(v.elementos.find((e) => e.tipo === "pregunta").estado, "cerrada");
  assert.deepEqual(v.preguntasPendientes, []);
  assert.equal(v.estado, "terminada");
});

test("un plan para aprobar: espera tu respuesta; aprobado o «seguir planificando», queda el resumen", () => {
  const base = [...conPregunta([]).slice(0, 3), { tipo: "pregunta", sesion: "s1", ts: T0 + 4, turno: "t1", pregunta: "preg-p", preguntas: [], clase: "plan", plan: "## Plan" }];
  let v = aplicar(base);
  assert.equal(v.estado, "esperando_respuesta");
  assert.equal(v.actividad.verbo, "Claude pide aprobar el plan");
  const el = v.elementos.find((e) => e.tipo === "pregunta");
  assert.equal(el.clase, "plan");
  assert.equal(el.plan, "## Plan");
  v = R.reducir(v, { tipo: "pregunta_resuelta", sesion: "s1", ts: T0 + 5, pregunta: "preg-p", por: "usuario", plan: "seguir", motivo: "Falta probar" });
  const hecho = v.elementos.find((e) => e.tipo === "pregunta");
  assert.equal(hecho.estado, "respondida");
  assert.equal(hecho.decision, "seguir");
  assert.equal(hecho.motivo, "Falta probar");
  assert.deepEqual(v.preguntasPendientes, []);
});

// ── Qué espera la IA, y desde cuándo (FUN-M-64) ─────────────────────────────

const MIN = 60_000;

test("lo que lleva una actividad: en minutos enteros, y nada el primer minuto", () => {
  assert.equal(F.cuantoLleva(T0, T0 + 59_000), undefined);
  assert.equal(F.cuantoLleva(T0, T0 + 4 * MIN + 30_000), "4 min");
  assert.equal(F.cuantoLleva(T0, T0 + 65 * MIN), "1 h 5 min");
  assert.equal(F.cuantoLleva(T0, T0 + 120 * MIN), "2 h");
  const paso = { verbo: "Ejecutando", objeto: "npm test", clase: "paso", clasePaso: "ejecutar", desde: T0 };
  assert.equal(F.fraseConTiempo(paso, T0 + 30_000), "Ejecutando npm test");
  assert.equal(F.fraseConTiempo(paso, T0 + 4 * MIN), "Ejecutando npm test · 4 min");
  // Lo que espera a la persona dice desde cuándo, nunca «sin novedades».
  const permiso = { verbo: "Esperando tu permiso", objeto: "git commit", clase: "permiso", desde: T0 };
  assert.equal(F.fraseConTiempo(permiso, T0 + 10 * MIN), "Esperando tu permiso para git commit · 10 min");
  // La quietud, un reintento o un límite no: ya dicen su hora.
  assert.deepEqual(F.tiempoDeActividad({ clase: "quieta", desde: T0 }, T0 + 10 * MIN), {});
  assert.deepEqual(F.tiempoDeActividad({ clase: "reintento", desde: T0 }, T0 + 10 * MIN), {});
});

test("sin novedades: desde el umbral, sin repetir lo que lleva, y nunca de un comando que corre", () => {
  assert.equal(F.SIN_NOVEDADES_MS, 3 * MIN);
  // Pensando sin nada desde que empezó: el silencio es lo que lleva.
  const pensando = { clase: "pensando", desde: T0 };
  assert.deepEqual(F.tiempoDeActividad(pensando, T0 + 2 * MIN + 59_000), { lleva: "2 min" });
  assert.deepEqual(F.tiempoDeActividad(pensando, T0 + 6 * MIN), { sinNovedades: "sin novedades hace 6 min" });
  // Un comando que corre no manda nada hasta terminar.
  assert.deepEqual(F.tiempoDeActividad({ clase: "paso", clasePaso: "ejecutar", desde: T0 }, T0 + 9 * MIN), { lleva: "9 min" });
  // Esperando agentes: lo que lleva desde el primero, y el silencio desde la última novedad.
  const agentes = { verbo: "Esperando a 2 agentes", clase: "agentes", desde: T0, novedad: T0 + 8 * MIN };
  assert.equal(F.fraseConTiempo(agentes, T0 + 10 * MIN), "Esperando a 2 agentes · 10 min");
  assert.equal(F.fraseConTiempo(agentes, T0 + 12 * MIN), "Esperando a 2 agentes · 12 min · sin novedades hace 4 min");
});

test("la novedad va al minuto hacia arriba y solo en lo que trabaja: la actividad no cambia con cada evento", () => {
  let v = aplicar([
    hola(),
    { tipo: "turno_inicio", sesion: "s1", ts: T0 + 1, turno: "t1" },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 2, turno: "t1", paso: "p1", herramienta: "Task", clase: "agente" },
    { tipo: "agente_inicio", sesion: "s1", ts: T0 + 3, agente: "a1", tipo_agente: "Explore", tarea: "buscar", padre_paso: "p1" },
  ]);
  assert.equal(v.actividad.clase, "agentes");
  assert.equal(v.actividad.novedad, undefined, "nada después de que empezó");
  const desde = v.actividad.desde;
  v = R.reducir(v, { tipo: "paso_inicio", sesion: "s1", ts: T0 + 70_000, turno: "t1", paso: "ap1", herramienta: "Read", clase: "leer", objeto: "a.md", agente: "a1" });
  assert.equal(v.actividad.desde, desde);
  assert.equal(v.actividad.novedad, T0 + 2 * MIN, "el minuto, hacia arriba");
  const act = v.actividad;
  v = R.reducir(v, { tipo: "paso_fin", sesion: "s1", ts: T0 + 80_000, turno: "t1", paso: "ap1", ok: true, agente: "a1" });
  v = R.reducir(v, { tipo: "texto", sesion: "s1", ts: T0 + 90_000, turno: "t1", bloque: "x", delta: "a", agente: "a1" });
  v = R.reducir(v, { tipo: "texto", sesion: "s1", ts: T0 + 100_000, turno: "t1", bloque: "x", delta: "b", agente: "a1" });
  assert.equal(v.actividad.verbo, act.verbo);
  assert.equal(v.actividad.novedad, act.novedad, "otro evento del mismo minuto no la mueve");
  // El subagente lleva la suya: su texto siguió llegando después de que empezó a escribir.
  assert.equal(v.agentes.a1.actividad.clase, "escribiendo");
  assert.equal(v.agentes.a1.actividad.desde, T0 + 90_000);
  assert.equal(v.agentes.a1.actividad.novedad, T0 + 2 * MIN);
  // El consumo no es una novedad.
  v = R.reducir(v, { tipo: "consumo", sesion: "s1", ts: T0 + 5 * MIN, consumo: { limites: [] } });
  assert.equal(v.ultimaNovedad, T0 + 100_000);
  // La línea de estado de la sesión al minuto 6: lo que lleva y el silencio.
  const f = E.filasDe({}, { s1: v }).s1;
  assert.equal(E.filaConReloj(f), true);
  assert.equal(E.lineaDeFila(f, T0 + 6 * MIN), "Esperando a 1 agente · 5 min · sin novedades hace 4 min");
  // La fila del subagente: lo que hace, lo que lleva y su silencio.
  assert.equal(F.fraseConTiempo(v.agentes.a1.actividad, T0 + 6 * MIN), "Escribiendo la respuesta · 4 min · sin novedades hace 4 min");
});

test("la línea de estado dice qué espera y desde cuándo, también cuando espera a la persona o reintenta", () => {
  let v = aplicar([
    hola(),
    { tipo: "turno_inicio", sesion: "s1", ts: T0 + 1, turno: "t1" },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 2, turno: "t1", paso: "p1", herramienta: "Bash", clase: "ejecutar", objeto: "npm test" },
  ]);
  let f = E.filasDe({}, { s1: v }).s1;
  assert.equal(E.lineaDeFila(f, T0 + 4 * MIN + 2), "Ejecutando npm test · 4 min");
  assert.equal(E.lineaDeFila(f, T0 + 9 * MIN), "Ejecutando npm test · 8 min", "un comando que corre no está «sin novedades»");
  v = R.reducir(v, { tipo: "permiso_pedido", sesion: "s1", ts: T0 + 5 * MIN, turno: "t1", permiso: "k", pedido: { herramienta: "Bash", clase: "ejecutar", resumen: "git commit" } });
  f = E.filasDe({}, { s1: v }).s1;
  assert.equal(E.lineaDeFila(f, T0 + 7 * MIN), "Esperando tu permiso para git commit · 2 min");
  assert.equal(E.resumenDeSesiones([f]).texto, "Claude · Esperando tu permiso para git commit");
  v = R.reducir(v, { tipo: "permiso_resuelto", sesion: "s1", permiso: "k", ts: T0 + 8 * MIN, decision: "permitir", por: "usuario" });
  v = R.reducir(v, { tipo: "reintento", sesion: "s1", ts: T0 + 9 * MIN, intento: 2, maximo: 10, a_las: T0 + 9 * MIN + 30_000, motivo: "sobrecargada" });
  f = E.filasDe({}, { s1: v }).s1;
  assert.match(E.lineaDeFila(f, T0 + 9 * MIN), /^Reintento 2 de 10 a las \d\d:\d\d:\d\d$/);
});

test("las tareas en segundo plano: la lista llega entera, la sesión quieta las dice y al terminar se van", () => {
  const tarea = { id: "b1", clase: "comando", comando: "npm run dev", descripcion: "Levantar el servidor", desde: T0 + 2 };
  const v = aplicar([
    hola(),
    { tipo: "turno_inicio", sesion: "s1", ts: T0 + 1, turno: "t1" },
    { tipo: "tareas_fondo", sesion: "s1", ts: T0 + 3, tareas: [tarea] },
    { tipo: "turno_fin", sesion: "s1", ts: T0 + 4, turno: "t1", motivo: "terminado" },
  ]);
  assert.deepEqual(v.tareasFondo, [tarea]);
  assert.equal(v.estado, "quieta");
  assert.match(v.actividad.detalle, /^1 comando en segundo plano · el último turno tardó/);
  const f = E.filasDe({}, { s1: v }).s1;
  assert.equal(f.fondo, "1 comando en segundo plano");
  assert.equal(E.lineaDeFila(f, T0 + 4 + 5 * MIN), "Lista · 1 comando en segundo plano · hace 5 min");
  assert.equal(E.resumenDeSesiones([f]).texto, "Claude · Lista · 1 comando en segundo plano");
  // La misma lista otra vez no cambia nada (ni es una novedad); una vacía la quita.
  const w = R.reducir(v, { tipo: "tareas_fondo", sesion: "s1", ts: T0 + 6, tareas: [{ ...tarea }] });
  assert.equal(w.tareasFondo, v.tareasFondo);
  assert.equal(w.ultimaNovedad, v.ultimaNovedad, "la lista solo informa");
  const x = R.reducir(w, { tipo: "tareas_fondo", sesion: "s1", ts: T0 + 7, tareas: [] });
  assert.equal(x.tareasFondo, undefined);
  assert.equal(E.lineaDeFila(E.filasDe({}, { s1: x }).s1, T0 + 7 + 5 * MIN), "Lista · hace 5 min");
  // Una espera en la terminal sigue aunque llegue la lista; al terminar la sesión no queda ninguna.
  let t = R.reducir(v, { tipo: "espera_terminal", sesion: "s1", ts: T0 + 8 });
  t = R.reducir(t, { tipo: "tareas_fondo", sesion: "s1", ts: T0 + 9, tareas: [tarea, { id: "m1", clase: "monitor", desde: T0 + 9 }] });
  assert.equal(t.estado, "esperando_terminal");
  assert.equal(F.textoTareasFondo(t.tareasFondo), "2 tareas en segundo plano");
  assert.equal(F.textoTareasFondo([{ clase: "monitor" }, { clase: "monitor" }]), "2 monitores en segundo plano");
  assert.equal(R.reducir(t, { tipo: "chau", sesion: "s1", ts: T0 + 10 }).tareasFondo, undefined);
});

// ── Un subagente que espera algo suyo en segundo plano (DEF-231) ────────────

test("un subagente que espera una tarea en segundo plano sigue en «Subagentes» y dice qué espera (DEF-231)", () => {
  let v = aplicar([
    hola(),
    { tipo: "turno_inicio", sesion: "s1", ts: T0 + 1, turno: "t1" },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 2, turno: "t1", paso: "p1", herramienta: "Task", clase: "agente" },
    { tipo: "agente_inicio", sesion: "s1", ts: T0 + 3, agente: "a1", tipo_agente: "general-purpose", tarea: "Correr los tests", padre_paso: "p1" },
    { tipo: "paso_inicio", sesion: "s1", ts: T0 + 4, turno: "t1", paso: "ap1", herramienta: "Bash", clase: "ejecutar", objeto: "npm test", agente: "a1" },
    { tipo: "paso_fin", sesion: "s1", ts: T0 + 5, turno: "t1", paso: "ap1", ok: true, resumen: "en segundo plano", agente: "a1" },
    { tipo: "tareas_fondo", sesion: "s1", ts: T0 + 6, tareas: [{ id: "b1", clase: "comando", comando: "npm test", desde: T0 + 4, agente: "a1" }] },
    { tipo: "agente_espera", sesion: "s1", ts: T0 + 7, agente: "a1" },
  ]);
  const a = v.agentes.a1;
  assert.equal(a.estado, "trabajando", "no terminó: espera");
  assert.equal(a.fin, undefined);
  assert.equal(a.actividad.clase, "fondo");
  assert.equal(F.fraseConTiempo(a.actividad, T0 + 4 + 6 * MIN), "Esperando: npm test · 6 min");
  assert.equal(F.tiempoDeActividad(a.actividad, T0 + 30 * MIN).sinNovedades, undefined, "esperar un comando no es estar sin novedades");
  assert.ok(!todosLosPasos(v.pasos).some((p) => p.especial === "agente_fin"), "no hay «Terminó …»");
  assert.equal(v.actividad.clase, "agentes");
  assert.equal(F.textoActividad(v.actividad), "Esperando a 1 agente · general-purpose está esperando npm test");
  // La tarea termina: el agente sigue esperando (ya sin saber cuál) hasta que retoma o termina.
  v = R.reducir(v, { tipo: "tareas_fondo", sesion: "s1", ts: T0 + 8 * MIN, tareas: [] });
  assert.equal(v.agentes.a1.actividad.verbo, "Esperando sus tareas en segundo plano");
  // Retoma: vuelve a pensar, con el mismo tramo.
  v = R.reducir(v, { tipo: "pensando", sesion: "s1", ts: T0 + 8 * MIN + 1, turno: "t1", agente: "a1" });
  assert.equal(v.agentes.a1.actividad.clase, "pensando");
  assert.equal(v.agentes.a1.tramo, undefined, "no es un tramo nuevo: nunca terminó");
  // Y termina de verdad: recién ahí, «Terminó …».
  v = R.reducir(v, { tipo: "agente_fin", sesion: "s1", ts: T0 + 9 * MIN, agente: "a1", ok: true, pasos: 1 });
  assert.equal(v.agentes.a1.estado, "terminado");
  assert.equal(todosLosPasos(v.pasos).filter((p) => p.especial === "agente_fin").length, 1);
});

test("el complemento que se desconecta lo dice, una vez, y un saludo o su vuelta lo borran (DEF-233)", () => {
  const canal = (ts, conectado) => ({ tipo: "local_canal", sesion: "s1", ts, conectado });
  let v = aplicar([hola()]);
  assert.equal(v.estado, "quieta");
  v = R.reducir(v, canal(T0 + 60_000, false));
  assert.equal(v.estado, "error");
  assert.equal(v.actividad.verbo, "El complemento se desconectó");
  assert.equal(v.actividad.tono, "error");
  const avisos = () => v.elementos.filter((e) => e.tipo === "sistema" && e.texto === R.TEXTO_DESCONECTADA);
  assert.equal(avisos().length, 1);
  assert.match(avisos()[0].texto, /retómala para reconectarla/);
  // Un segundo aviso no repite el mensaje.
  v = R.reducir(v, canal(T0 + 70_000, false));
  assert.equal(avisos().length, 1);
  // Vuelve a hablar (el mismo adaptador): se dice y la sesión sigue.
  v = R.reducir(v, canal(T0 + 80_000, true));
  assert.equal(v.estado, "quieta");
  assert.ok(v.elementos.some((e) => e.tipo === "sistema" && e.texto === "El complemento volvió a conectarse."));
  // Un `conectado` sin desconexión previa no agrega nada.
  const antes = v.elementos.length;
  v = R.reducir(v, canal(T0 + 90_000, true));
  assert.equal(v.elementos.length, antes);
  // Otra vez callado, y un adaptador recargado saluda: conectado de nuevo.
  v = R.reducir(v, canal(T0 + 100_000, false));
  assert.equal(v.estado, "error");
  v = R.reducir(v, hola("s1", T0 + 110_000));
  assert.equal(v.estado, "quieta");
  assert.equal(v.desconectada, undefined);
});

test("una sesión terminada no se da por desconectada (DEF-233)", () => {
  let v = aplicar([hola(), { tipo: "chau", sesion: "s1", ts: T0 + 5, motivo: "exit" }]);
  v = R.reducir(v, { tipo: "local_canal", sesion: "s1", ts: T0 + 60_000, conectado: false });
  assert.equal(v.estado, "terminada");
  assert.ok(!v.elementos.some((e) => e.tipo === "sistema" && e.texto === R.TEXTO_DESCONECTADA));
});
