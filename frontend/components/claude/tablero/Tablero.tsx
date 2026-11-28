"use client";
/**
 * El tablero de la sesión (`FUN-XL-06`, spec § 5). ESQUELETO del contrato: lo
 * completa la rama del tablero. El cascarón lo monta con estas props.
 */
import type { IdSesion } from "@/lib/ia/sesion/protocolo";

export type PropsTablero = {
  sesion: IdSesion;
  /** Plegado a la tira de 44px. */
  plegado: boolean;
  onPlegar: (plegado: boolean) => void;
  /** Mostrado como cajón (< 900px): con su ×. */
  cajon?: boolean;
  onCerrar?: () => void;
};

export default function Tablero({ sesion }: PropsTablero) {
  return <aside data-sesion={sesion} />;
}
