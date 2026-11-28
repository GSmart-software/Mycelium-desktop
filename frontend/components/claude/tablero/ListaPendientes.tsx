"use client";
/**
 * Los pendientes del vault, para la columna derecha de Tareas (`FUN-XL-06`, spec
 * § 4.10). ESQUELETO del contrato: lo completa la rama del tablero; la
 * conversación lo monta dentro de Tareas.
 */
import type { IdSesion } from "@/lib/ia/sesion/protocolo";

export default function ListaPendientes({ sesion }: { sesion: IdSesion; angosto?: boolean }) {
  return <section data-sesion={sesion} />;
}
