"use client";
/**
 * «En curso» (`FUN-M-63`): lo que Claude está haciendo y lo que quedó abierto,
 * arriba del tablero. Es **una sola entrada** que Claude reemplaza con
 * `mycelium_tablero en_curso` cuando cambia el rumbo; el usuario la lee, no la
 * edita. Breve: si es larga, se recorta con «Ver más».
 *
 * Al compactar o retomar la sesión, el complemento le devuelve a Claude el
 * tablero entero, con esto primero.
 */
import { Compass } from "lucide-react";
import { useState } from "react";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import type { EnCurso as TipoEnCurso } from "@/lib/ia/sesion/tablero";
import { horaConDia } from "@/lib/ia/sesion/formato";
import { useTablero } from "@/stores/tableroStore";
import { useVistoAlVer } from "./comun";
import styles from "./Tablero.module.css";

/** Más largo que esto se muestra recortado, con «Ver más». */
const CORTO = 240;

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export default function EnCurso({ sesion, enCurso }: { sesion: IdSesion; enCurso: TipoEnCurso }) {
  const [entero, setEntero] = useState(false);
  const nuevo = !enCurso.visto;
  const { ref, onFocus } = useVistoAlVer<HTMLElement>(nuevo, () => useTablero.getState().verEnCurso(sesion));
  const largo = enCurso.texto.length > CORTO;

  return (
    <section
      ref={ref}
      tabIndex={0}
      onFocus={onFocus}
      className={cx(styles.enCurso, nuevo && styles.nuevo)}
      aria-labelledby={`tb-ec-${sesion}`}
    >
      <h3 id={`tb-ec-${sesion}`} className={styles.enCursoCab}>
        <Compass size={13} aria-hidden /> En curso
        <span className={styles.por}>
          <span className={styles.porIa}>Claude</span> · {horaConDia(enCurso.actualizado)}
          {nuevo && <span className={styles.nv}> · nuevo</span>}
        </span>
      </h3>
      <p className={styles.enCursoTx}>
        {largo && !entero ? `${enCurso.texto.slice(0, CORTO).trimEnd()}…` : enCurso.texto}
        {largo && (
          <>
            {" "}
            <button type="button" className={styles.verMas} aria-expanded={entero} onClick={() => setEntero(!entero)}>
              {entero ? "Ver menos" : "Ver más"}
            </button>
          </>
        )}
      </p>
    </section>
  );
}
