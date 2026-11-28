"use client";
/**
 * El área central de la pestaña de Claude (`FUN-XL-06`): conversación (o un
 * subagente, § 4.11), Tareas, línea de actividad y compositor.
 *
 * ESQUELETO del contrato: lo completa la rama de la conversación. El cascarón de
 * la pestaña lo monta con estas props; se pueden AGREGAR props opcionales.
 */
import type { IdAgente, IdSesion } from "@/lib/ia/sesion/protocolo";

export type PropsConversacion = {
  sesion: IdSesion;
  /** Si se está viendo un subagente en lugar de la sesión. */
  agente?: IdAgente | null;
  /** Volver de un subagente a la sesión. */
  onVolver?: () => void;
  /** Abrir la mitad de subagentes del panel izquierdo (clic en la línea de actividad). */
  onMostrarAgentes?: () => void;
  /** Abrir un subagente (desde una rama del rastro). */
  onAbrirAgente?: (agente: IdAgente) => void;
};

export default function Conversacion({ sesion }: PropsConversacion) {
  return <div data-sesion={sesion} />;
}
