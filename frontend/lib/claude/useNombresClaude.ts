"use client";
/**
 * El nombre y el estado de las pestañas de Claude (`FUN-XL-06`, spec § 3.1),
 * para la barra de pestañas y el dock lateral: «Claude · Procesar la bandeja»,
 * con «(en otra ventana)» si está desprendida y la fecha si dos sesiones se
 * llaman igual; y el tono del punto de estado.
 */
import { useCallback } from "react";
import { useShallow } from "zustand/react/shallow";
import { esBorrador } from "@/lib/claude/pestana";
import { estadoEnPalabras, nombreDePestana, type Tono } from "@/lib/claude/estado";
import { TITULO_POR_DEFECTO, tituloElegido } from "@/lib/claude/titulo";
import { useClaudeUi } from "@/stores/claudeUiStore";
import { usePanelClaude } from "@/stores/panelClaudeStore";

/** «(ayer)», «(26 nov)»: para distinguir dos sesiones con el mismo título. */
function fechaCorta(ts: number): string {
  const d = new Date(ts);
  const hoy = new Date();
  const ayer = new Date(hoy);
  ayer.setDate(hoy.getDate() - 1);
  if (d.toDateString() === hoy.toDateString()) return "hoy";
  if (d.toDateString() === ayer.toDateString()) return "ayer";
  return d.toLocaleDateString("es", { day: "numeric", month: "short" });
}

/** El título de cada sesión conocida y cuándo se creó, en una lista plana. */
function useTitulos() {
  return usePanelClaude(
    useShallow((s) => Object.values(s.sesiones).map((v) => `${v.id}\u0000${v.titulo}\u0000${v.creada}`)),
  );
}

export function useTituloClaude(): (sesion: string) => string {
  const titulos = useTitulos();
  const resumenes = useClaudeUi((s) => s.resumenes);
  const desprendidas = useClaudeUi((s) => s.desprendidas);
  return useCallback(
    (sesion: string) => {
      if (esBorrador(sesion)) return nombreDePestana("Nueva sesión");
      const todas = new Map<string, { titulo: string; creada: number }>();
      for (const r of resumenes) todas.set(r.id, { titulo: r.titulo, creada: r.creada });
      for (const t of titulos) {
        const [id, titulo, creada] = t.split("\u0000");
        // La vista manda, salvo que solo tenga el título por defecto (`DEF-225`).
        todas.set(id, { titulo: tituloElegido(titulo, todas.get(id)?.titulo), creada: Number(creada) });
      }
      const propia = todas.get(sesion) ?? { titulo: TITULO_POR_DEFECTO, creada: Date.now() };
      // Si dos sesiones se llaman igual, la más vieja suma su fecha.
      const masNueva = [...todas.entries()].some(
        ([id, o]) => id !== sesion && o.titulo === propia.titulo && o.creada > propia.creada,
      );
      let nombre = nombreDePestana(propia.titulo);
      if (masNueva) nombre += ` (${fechaCorta(propia.creada)})`;
      if (desprendidas[sesion]) nombre += " (en otra ventana)";
      return nombre;
    },
    [titulos, resumenes, desprendidas],
  );
}

/** El estado de una sesión para su pestaña: palabra y tono (o `null` si no hay vista). */
export function useEstadoClaude(): (sesion: string) => { texto: string; tono: Tono } | null {
  const estados = usePanelClaude(
    useShallow((s) =>
      Object.values(s.sesiones).map((v) => {
        const e = estadoEnPalabras(v);
        return `${v.id}\u0000${e.texto}\u0000${e.tono}`;
      }),
    ),
  );
  return useCallback(
    (sesion: string) => {
      const fila = estados.find((e) => e.startsWith(`${sesion}\u0000`));
      if (!fila) return null;
      const [, texto, tono] = fila.split("\u0000");
      return { texto, tono: tono as Tono };
    },
    [estados],
  );
}
