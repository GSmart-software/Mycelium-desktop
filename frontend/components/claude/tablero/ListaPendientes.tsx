"use client";
/**
 * Los pendientes del vault, para la columna derecha de Tareas (`FUN-XL-06`, spec
 * § 4.10). La conversación lo monta dentro de Tareas.
 *
 * Son del vault, no de la sesión: la misma lista en todas. Casillas cuadradas
 * (no la hifa del plan de Claude), autor y origen en cada uno, lo nuevo con la
 * barra de glow, «Anotar un pendiente…» al pie y las hechas tachadas al final.
 */
import { Check, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import type { Pendiente } from "@/lib/ia/sesion/tablero";
import { pendientesOrdenados } from "@/lib/ia/sesion/tableroLogica";
import { usePanelClaude } from "@/stores/panelClaudeStore";
import { useTablero } from "@/stores/tableroStore";
import { useVistoAlVer } from "./comun";
import { horaConDia } from "@/lib/ia/sesion/formato";
import styles from "./ListaPendientes.module.css";

export default function ListaPendientes({ sesion, angosto }: { sesion: IdSesion; angosto?: boolean }) {
  const pendientes = useTablero((s) => s.pendientes);
  const cargar = useTablero((s) => s.cargar);
  const titulo = usePanelClaude((s) => s.sesiones[sesion]?.titulo);
  const [borrador, setBorrador] = useState("");
  const lista = useMemo(() => pendientesOrdenados(pendientes), [pendientes]);
  const abiertos = lista.filter((p) => !p.hecho).length;

  // Los pendientes se cargan con el vault; el tablero de la sesión, al pedirlo.
  useEffect(() => {
    void cargar(sesion);
  }, [cargar, sesion]);

  const agregar = () => {
    const t = borrador.trim();
    if (!t) return;
    useTablero.getState().agregarPendiente(t, sesion, titulo ? `en «${titulo}»` : undefined);
    setBorrador("");
  };

  return (
    <section className={`${styles.pend} ${angosto ? styles.angosto : ""}`} aria-labelledby={`pend-${sesion}`}>
      <h3 id={`pend-${sesion}`}>
        Pendientes <span className={styles.tag}>del vault</span>
        <small>{abiertos === 1 ? "1 abierto" : `${abiertos} abiertos`}</small>
      </h3>
      <p className={styles.exp}>Quedan entre sesiones. Los anotas tú o los deja Claude para después.</p>
      {lista.length > 0 && (
        <ul className={styles.lista}>
          {lista.map((p) => (
            <ItemPendiente key={p.id} p={p} />
          ))}
        </ul>
      )}
      <form
        className={styles.fila}
        onSubmit={(e) => {
          e.preventDefault();
          agregar();
        }}
      >
        <input value={borrador} onChange={(e) => setBorrador(e.target.value)} placeholder="Anotar un pendiente…" aria-label="Anotar un pendiente" />
        <button type="submit" className={styles.agregar} disabled={!borrador.trim()}>
          Agregar
        </button>
      </form>
    </section>
  );
}

function ItemPendiente({ p }: { p: Pendiente }) {
  const nuevo = !p.visto && !p.hecho;
  const { ref, onFocus } = useVistoAlVer<HTMLLIElement>(nuevo, () => useTablero.getState().marcarPendienteVisto(p.id));
  const autor = p.autor === "usuario" ? "Tú" : "Claude";
  const origen = p.origen ?? (p.autor === "ia" ? "para después" : undefined);
  return (
    <li ref={ref} onFocus={onFocus} className={`${styles.it} ${nuevo ? styles.nuevo : ""} ${p.hecho ? styles.hecha : ""}`}>
      <button
        type="button"
        role="checkbox"
        aria-checked={p.hecho}
        className={styles.casilla}
        onClick={() => useTablero.getState().alternarPendiente(p.id)}
        aria-label={`${p.hecho ? "Hecho" : "Pendiente"}: ${p.texto}`}
      >
        {p.hecho && <Check aria-hidden />}
      </button>
      <span className={styles.tx}>
        <span className={styles.t}>{p.texto}</span>
        <span className={styles.por}>
          <span className={p.autor === "usuario" ? styles.porTu : styles.porIa}>{autor}</span>
          {p.autor === "ia" && origen === "para después" ? ` · para después · ${horaConDia(p.creado)}` : ` · ${horaConDia(p.creado)}${origen ? ` · ${origen}` : ""}`}
          {nuevo && <span className={styles.nv}> · nuevo</span>}
        </span>
      </span>
      <button
        type="button"
        className={styles.quitar}
        onClick={() => useTablero.getState().descartarPendiente(p.id)}
        title="Descartar"
        aria-label={`Descartar el pendiente: ${p.texto}`}
      >
        <X size={12} aria-hidden />
      </button>
    </li>
  );
}
