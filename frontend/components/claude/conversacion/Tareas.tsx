"use client";
/**
 * Tareas (`FUN-XL-06`, spec § 4.10): el plan de Claude (su lista de tareas:
 * TaskCreate y TaskUpdate, o TodoWrite; viva y de la sesión) a la izquierda, y los pendientes del vault
 * (persistentes, del tablero) a la derecha. Sobre la línea de actividad, hasta
 * un 44 % del alto; en angosto, apilados.
 */
import { memo } from "react";
import { ListTodo } from "lucide-react";
import type { ItemPlan } from "@/lib/ia/sesion/protocolo";
import ListaPendientes from "@/components/claude/tablero/ListaPendientes";
import s from "./Conversacion.module.css";

export const Tareas = memo(function Tareas({
  sesion,
  plan,
  vivo,
  angosto,
}: {
  sesion: string;
  plan: ItemPlan[];
  /** La sesión trabaja: la etiqueta dice «vivo»; si no, «de esta sesión». */
  vivo: boolean;
  angosto?: boolean;
}) {
  const hechos = plan.filter((x) => x.estado === "hecho").length;
  return (
    <section className={s.tareas} aria-label="Tareas">
      <div className={s.tpCol}>
        <h3>
          <ListTodo className={s.ico} aria-hidden="true" />
          Plan de Claude <span className={s.tagVivo}>{vivo ? "vivo" : "de esta sesión"}</span>
          <small>
            {hechos} de {plan.length}
          </small>
        </h3>
        <p className={s.exp}>La lista de tareas de Claude. Cambia con la sesión; no se edita.</p>
        {plan.length ? (
          <ol className={s.plan}>
            {plan.map((x, i) => (
              <li key={i} className={x.estado === "hecho" ? s.planHecha : x.estado === "en_curso" ? s.planCurso : undefined}>
                <span className={s.t}>{x.texto}</span>
                {x.estado === "en_curso" && <span className={s.cu}>en curso{x.forma_activa ? ` · ${x.forma_activa}` : ""}</span>}
              </li>
            ))}
          </ol>
        ) : (
          <p className={s.planVacio}>Claude todavía no armó un plan en esta sesión.</p>
        )}
      </div>
      <div className={s.tpCol}>
        <ListaPendientes sesion={sesion} angosto={angosto} />
      </div>
    </section>
  );
});
