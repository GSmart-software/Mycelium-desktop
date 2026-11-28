/**
 * El reductor de sesiones (`FUN-XL-06`): aplica un evento del protocolo a la
 * vista de una sesión. Función pura, sin efectos: la usa
 * `stores/panelClaudeStore.ts` y la prueba `scripts/test-sesion-reductor.mjs`.
 *
 * ESQUELETO del contrato: lo completa la rama de la conversación
 * (`feat/fun-xl-06-conversacion`). Mientras tanto devuelve la vista con lo mínimo
 * para que el resto compile y se pueda dibujar algo.
 */
import type { EventoSesion } from "./protocolo";
import type { VistaSesion } from "./modelo";

export function reducir(vista: VistaSesion, evento: EventoSesion): VistaSesion {
  if (evento.sesion !== vista.id) return vista;
  switch (evento.tipo) {
    case "hola":
      return {
        ...vista,
        servicio: evento.servicio,
        versionAdaptador: evento.version_adaptador,
        capacidades: evento.capacidades,
        modelo: evento.modelo ?? vista.modelo,
        titulo: evento.titulo ?? vista.titulo,
        estado: "quieta",
        actividad: { verbo: "Lista", desde: evento.ts, tono: "quieta" },
        actualizada: evento.ts,
      };
    case "titulo":
      return { ...vista, titulo: evento.titulo, actualizada: evento.ts };
    case "chau":
      return { ...vista, estado: "terminada", actualizada: evento.ts };
    default:
      return { ...vista, actualizada: evento.ts };
  }
}
