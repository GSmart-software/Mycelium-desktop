"use client";
/**
 * Las chinchetas de la conversación (`FUN-XL-06`, spec § 4.2 y § 5.5): fijar un
 * globo de Claude (una copia del texto) o la nota de un paso en el tablero de la
 * sesión. **Fija la nota, no el paso.** El estado vive en `tableroStore`; acá
 * solo se dibuja el botón, que aparece al pasar o con el foco.
 */
import { Pin, PinOff } from "lucide-react";
import { useTablero } from "@/stores/tableroStore";
import s from "./Conversacion.module.css";

/** La chincheta de un globo. `F` con el globo enfocado hace lo mismo (lo maneja el globo). */
export function FijarMensaje({ sesion, mensaje, texto }: { sesion: string; mensaje: string; texto: string }) {
  const fijado = useTablero((t) => t.mensajeEstaFijado(sesion, mensaje));
  const alternar = () => alternarMensaje(sesion, mensaje, texto);
  const Icono = fijado ? PinOff : Pin;
  const etiqueta = fijado ? "Desfijar del tablero" : "Fijar en el tablero";
  return (
    <button
      type="button"
      className={`${s.chincheta} ${fijado ? s.chinchetaFija : ""}`}
      title={`${etiqueta} (F)`}
      aria-label={etiqueta}
      aria-pressed={fijado}
      onClick={alternar}
    >
      <Icono className={s.ico} aria-hidden="true" />
    </button>
  );
}

export function alternarMensaje(sesion: string, mensaje: string, texto: string) {
  const t = useTablero.getState();
  if (t.mensajeEstaFijado(sesion, mensaje)) t.desfijarMensaje(sesion, mensaje);
  else t.fijarMensaje(sesion, mensaje, texto);
}

/** La chincheta de un paso cuyo objeto es una nota o un archivo del vault. */
export function FijarNota({ sesion, ruta }: { sesion: string; ruta: string }) {
  const fijada = useTablero((t) => t.estaFijada(sesion, ruta));
  const Icono = fijada ? PinOff : Pin;
  const etiqueta = fijada ? "Desfijar del tablero" : "Fijar en el tablero";
  return (
    <button
      type="button"
      className={`${s.chincheta} ${s.chinchetaPaso} ${fijada ? s.chinchetaFija : ""}`}
      title={`${etiqueta}: ${ruta}`}
      aria-label={`${etiqueta}: ${ruta}`}
      aria-pressed={fijada}
      onClick={(e) => {
        e.stopPropagation();
        const t = useTablero.getState();
        if (fijada) t.desfijarNota(sesion, ruta);
        else t.fijarNota(sesion, ruta);
      }}
    >
      <Icono className={s.ico} aria-hidden="true" />
    </button>
  );
}
