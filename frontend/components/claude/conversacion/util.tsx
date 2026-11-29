"use client";
/**
 * Ayudas de la conversación (`FUN-XL-06`): abrir notas desde la pestaña, el
 * markdown de los globos, los enlaces de los pasos y la red de micelio del fondo.
 */
import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import { renderMarkdown } from "@/lib/markdown";
import { markMissingWikilinks } from "@/lib/editor/wikilink";
import { resolverReferencia } from "@/lib/wikilinks";
import { atenderClicEnEnlace, dondeAbrirClic, type DondeAbrir } from "@/lib/enlacesExternos";
import { esNotaDelVault, esRutaDelVault, tituloDeRuta } from "@/lib/ia/sesion/formato";
import { tabIdDeArchivo } from "@/lib/otrosArchivos";
import { allLeaves, useTabsStore } from "@/stores/tabsStore";
import { useVaultStore } from "@/stores/vaultStore";
import s from "./Conversacion.module.css";

/** El pane que muestra la pestaña de una sesión (`claude:<id>`), si se encuentra. */
export function paneDeSesion(sesion: string): string | null {
  const { root } = useTabsStore.getState();
  for (const hoja of allLeaves(root)) {
    if (hoja.tabs.some((t) => t.notaId === `claude:${sesion}` || t.notaId.startsWith(`claude:${sesion}/`))) return hoja.id;
  }
  return null;
}

/** El id de nota de una ruta del vault (en desktop el id ES la ruta relativa), o de un título. */
export function notaDeReferencia(ref: { ruta?: string; titulo?: string }): string | null {
  const { notas, carpetas } = useVaultStore.getState();
  if (ref.ruta) {
    const r = ref.ruta.replace(/\\/g, "/").replace(/^\.\//, "");
    const n = notas.find((x) => x.id === r || x.id.toLowerCase() === r.toLowerCase());
    if (n) return n.id;
    if (!ref.titulo) return resolverReferencia(tituloDeRuta(r), notas, carpetas).nota?.id ?? null;
  }
  if (ref.titulo) return resolverReferencia(ref.titulo, notas, carpetas).nota?.id ?? null;
  return null;
}

/**
 * La pestaña de visor (`archivo:<ruta>`, `FUN-L-11`) de un archivo del vault que
 * no es nota —una imagen, un PDF—, si la ruta es uno de ellos.
 */
export function archivoDeReferencia(ref: { ruta?: string }): string | null {
  if (!ref.ruta || /\.md$/i.test(ref.ruta)) return null;
  const r = ref.ruta.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
  const otro = useVaultStore.getState().otros.find((o) => o.ruta.toLowerCase() === r);
  return otro ? tabIdDeArchivo(otro.ruta) : null;
}

/**
 * Abre una nota del vault desde la conversación sin tapar la conversación:
 * - clic: en **otro** panel si lo hay; si no, en una pestaña nueva de este;
 * - Ctrl+clic: **al lado**, en una división (spec § 4.2);
 * - clic medio: en segundo plano.
 * Un archivo que no es nota (una imagen, un PDF) se abre igual, en el visor.
 */
export function useAbrirNota(sesion: string, paneId?: string) {
  const router = useRouter();
  return useCallback(
    (ref: { ruta?: string; titulo?: string }, donde: DondeAbrir) => {
      const id = archivoDeReferencia(ref) ?? notaDeReferencia(ref);
      if (!id) return;
      const tabs = useTabsStore.getState();
      const propio = paneId ?? paneDeSesion(sesion) ?? tabs.activePaneId;
      if (donde === "pestana") {
        tabs.splitPaneWithNota(id, propio, "right");
        router.replace(`/workspace?note=${encodeURIComponent(id)}`);
        return;
      }
      const otro = allLeaves(tabs.root).find((h) => h.id !== propio && h.linkedTo === null);
      if (donde === "fondo") {
        tabs.openNoteBackground(id, otro?.id ?? propio);
        return;
      }
      if (otro) tabs.openNotaInPane(id, otro.id);
      else tabs.abrirEnPestanaNueva(id, { foco: true });
      router.replace(`/workspace?note=${encodeURIComponent(id)}`);
    },
    [router, sesion, paneId],
  );
}

export type AbrirNota = ReturnType<typeof useAbrirNota>;

/** Un `[[enlace]]` a una nota del vault (o una ruta a un archivo que no es nota). */
export function Enlace({ ruta, abrir }: { ruta: string; abrir: AbrirNota }) {
  const nota = esNotaDelVault(ruta);
  const texto = nota ? tituloDeRuta(ruta) : ruta;
  return (
    <a
      className={`${s.enl} ${nota ? "" : s.enlRuta}`}
      href={`#wikilink:${encodeURIComponent(ruta)}`}
      title={`${ruta} · Ctrl+clic: al lado`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        abrir({ ruta }, dondeAbrirClic(e));
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        e.stopPropagation();
        abrir({ ruta }, "fondo");
      }}
    >
      {texto}
    </a>
  );
}

/** El objeto de un paso: un `[[enlace]]` si es del vault; si no, en código. */
export function Objeto({ objeto, abrir, codigo }: { objeto?: string; abrir: AbrirNota; codigo?: boolean }) {
  if (!objeto) return null;
  if (!codigo && esRutaDelVault(objeto)) return <Enlace ruta={objeto} abrir={abrir} />;
  return codigo ? <code>{objeto}</code> : <>{objeto}</>;
}

/**
 * Markdown de un globo con el renderizador de lectura de Mycelium (`renderMarkdown`:
 * `[[enlaces]]`, callouts, código; saneado, `DEF-160`). Los enlaces abren la nota
 * (Ctrl+clic: al lado) y los que no existen se marcan como en la vista de lectura.
 */
export const Markdown = memo(function Markdown({
  texto,
  abrir,
  escribiendo,
}: {
  texto: string;
  abrir: AbrirNota;
  escribiendo?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => renderMarkdown(texto), [texto]);
  const notas = useVaultStore((x) => x.notas);
  const carpetas = useVaultStore((x) => x.carpetas);
  useEffect(() => {
    if (ref.current) markMissingWikilinks(ref.current, notas, carpetas);
  }, [html, notas, carpetas]);
  const alClic = (e: React.MouseEvent) =>
    atenderClicEnEnlace(e, { abrirNota: (destino, donde) => abrir({ titulo: destino }, donde) });
  return (
    <>
      <div
        ref={ref}
        className={`mic-preview ${s.md}`}
        onClick={alClic}
        onAuxClick={(e) => {
          if (e.button === 1) alClic(e);
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {escribiendo && <span className={s.cursor} aria-hidden="true" />}
    </>
  );
});

// ── La red de micelio del fondo: generada una vez, estática ──────────────────

const RED: { d: string; nodos: { x: number; y: number; r: number }[] } = (() => {
  let semilla = 7;
  const azar = () => (semilla = (semilla * 16807) % 2147483647) / 2147483647;
  let d = "";
  const nodos: { x: number; y: number; r: number }[] = [];
  const rama = (x: number, y: number, a: number, l: number, p: number): void => {
    if (p > 5 || l < 14) return;
    let px = x;
    let py = y;
    for (let k = 0; k < 3; k++) {
      a += (azar() - 0.5) * 0.7;
      const nx = px + (Math.cos(a) * l) / 3;
      const ny = py + (Math.sin(a) * l) / 3;
      d += `M${px.toFixed(1)} ${py.toFixed(1)}Q${((px + nx) / 2 + (azar() - 0.5) * 14).toFixed(1)} ${((py + ny) / 2 + (azar() - 0.5) * 14).toFixed(1)} ${nx.toFixed(1)} ${ny.toFixed(1)}`;
      px = nx;
      py = ny;
    }
    if (azar() < 0.6) nodos.push({ x: px, y: py, r: 1.2 + azar() * 1.6 });
    rama(px, py, a - 0.5 - azar() * 0.4, l * 0.72, p + 1);
    rama(px, py, a + 0.5 + azar() * 0.4, l * 0.68, p + 1);
  };
  rama(-10, 940, -1, 210, 0);
  rama(610, 980, -2.2, 230, 0);
  rama(620, 120, 2.9, 170, 1);
  rama(-20, 300, 0.2, 150, 1);
  return { d, nodos };
})();

/** El fondo: dos luces fijas y la red de micelio, sin animar (§ 3.6). */
export const FondoMicelio = memo(function FondoMicelio() {
  return (
    <div className={s.fondo} aria-hidden="true">
      <svg viewBox="0 0 600 900" preserveAspectRatio="xMidYMid slice">
        <path d={RED.d} />
        {RED.nodos.map((n, i) => (
          <circle key={i} cx={n.x.toFixed(1)} cy={n.y.toFixed(1)} r={n.r.toFixed(1)} />
        ))}
      </svg>
    </div>
  );
});

/** ¿La nota tiene cambios sin guardar en Mycelium? (para la hoja de diferencias, § 4.4). */
export const SIN_GUARDAR = new Set(["local", "syncing", "error"]);
