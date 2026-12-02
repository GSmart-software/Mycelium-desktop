/**
 * Una sesión de ejemplo en eventos del protocolo (`FUN-XL-06`): para desarrollar la
 * pestaña sin Claude Code, para los tests del reductor y para el modo de
 * demostración. Recorre lo principal: mensaje, texto, lecturas, una edición, un
 * plan, dos subagentes, un permiso y el consumo.
 */
import type { EventoSesion } from "./protocolo";

export function sesionDemo(sesion = "demo", t0 = Date.UTC(2026, 10, 28, 17, 20, 0)): EventoSesion[] {
  let t = t0;
  const s = (ms: number) => (t += ms);
  const turno = "t1";
  return [
    { tipo: "hola", sesion, ts: s(0), protocolo: "1.0.0", servicio: "claude-code", version_servicio: "2.1.x", version_adaptador: "1.0.0",
      capacidades: ["conversacion", "herramientas", "cambios", "estado", "consumo", "permisos", "escribir", "interrumpir", "modelo", "modo_permisos", "comandos", "tareas", "agentes", "avisos"],
      modelo: "Opus 4.5", titulo: "Procesar la bandeja" },
    { tipo: "modo_permisos", sesion, ts: s(0), modo: "default" },
    { tipo: "mensaje_usuario", sesion, ts: s(1000), turno, texto: "Revisa la bandeja y pasa los defectos al catálogo." },
    { tipo: "turno_inicio", sesion, ts: s(100), turno },
    { tipo: "pensando", sesion, ts: s(200), turno },
    { tipo: "texto", sesion, ts: s(1500), turno, bloque: "b1", delta: "Voy a leer la bandeja y el catálogo para ver qué número sigue.", fin: true },
    { tipo: "paso_inicio", sesion, ts: s(300), turno, paso: "p1", herramienta: "Read", clase: "leer", objeto: "docs/Bandeja de entrada.md" },
    { tipo: "paso_fin", sesion, ts: s(200), turno, paso: "p1", ok: true, resumen: "48 líneas" },
    { tipo: "paso_inicio", sesion, ts: s(100), turno, paso: "p2", herramienta: "Read", clase: "leer", objeto: "docs/Bugs_errores_y_defectos.md" },
    { tipo: "paso_fin", sesion, ts: s(200), turno, paso: "p2", ok: true, resumen: "1.240 líneas" },
    { tipo: "plan", sesion, ts: s(300), turno, items: [
      { texto: "Leer la bandeja y el catálogo", estado: "hecho" },
      { texto: "Pasar los defectos al catálogo", estado: "en_curso", forma_activa: "Pasando los defectos al catálogo" },
      { texto: "Registrar el estado en bugs-progreso", estado: "pendiente" },
    ] },
    { tipo: "paso_inicio", sesion, ts: s(200), turno, paso: "p3", herramienta: "Task", clase: "agente", objeto: "2 agentes" },
    { tipo: "agente_inicio", sesion, ts: s(50), agente: "a1", padre_paso: "p3", tipo_agente: "Explore", tarea: "Buscar antecedentes de DEF-189 en el vault" },
    { tipo: "agente_inicio", sesion, ts: s(50), agente: "a2", padre_paso: "p3", tipo_agente: "general-purpose", tarea: "Revisar cómo indexa el grafo las notas de una Espora" },
    { tipo: "paso_inicio", sesion, ts: s(800), turno, paso: "a1p1", herramienta: "Read", clase: "leer", objeto: "docs/aprendizajes/Aprendizajes tecnicos.md", agente: "a1" },
    { tipo: "paso_fin", sesion, ts: s(900), turno, paso: "a1p1", ok: true, agente: "a1" },
    { tipo: "agente_fin", sesion, ts: s(4000), agente: "a1", ok: true, pasos: 4, duracion_ms: 9000 },
    { tipo: "agente_fin", sesion, ts: s(2000), agente: "a2", ok: true, pasos: 6, duracion_ms: 15000 },
    { tipo: "paso_fin", sesion, ts: s(100), turno, paso: "p3", ok: true, resumen: "terminaron en 15 s" },
    { tipo: "paso_inicio", sesion, ts: s(400), turno, paso: "p4", herramienta: "Edit", clase: "editar", objeto: "docs/Bugs_errores_y_defectos.md" },
    { tipo: "paso_fin", sesion, ts: s(300), turno, paso: "p4", ok: true, diferencia: {
      ruta: "docs/Bugs_errores_y_defectos.md", agregadas: 3, quitadas: 0,
      lineas: [
        { tipo: " ", texto: "Reportado por el usuario el 2026-11-27.", numero: 1250 },
        { tipo: "+", texto: "", numero: 1251 },
        { tipo: "+", texto: "# DEF-189", numero: 1252 },
        { tipo: "+", texto: "El grafo no muestra las notas creadas desde una Espora.", numero: 1253 },
      ] } },
    { tipo: "texto", sesion, ts: s(800), turno, bloque: "b2", delta: "Listo. Pasé el defecto al catálogo como **DEF-189**. Ahora hago el commit.", fin: true },
    { tipo: "paso_inicio", sesion, ts: s(300), turno, paso: "p5", herramienta: "Bash", clase: "ejecutar", objeto: "git commit -m \"docs: DEF-189\"" },
    { tipo: "permiso_pedido", sesion, ts: s(50), turno, permiso: "perm1", paso: "p5", pedido: { herramienta: "Bash", clase: "ejecutar", resumen: "git commit -m \"docs: DEF-189\"", entrada: { command: "git commit -m \"docs: DEF-189\"" }, siempre: { etiqueta: "Permitir este comando, tal cual, en esta sesión" } } },
    { tipo: "consumo", sesion, ts: s(10), consumo: { contexto: 38, tokens: 41200, costo_usd: 0.62, limites: [
      { ventana: "cinco_horas", usado: 42, reinicia: "2026-11-28T20:00:00Z" },
      { ventana: "semana", usado: 63, reinicia: "2026-12-03T12:00:00Z" },
    ] } },
  ];
}
