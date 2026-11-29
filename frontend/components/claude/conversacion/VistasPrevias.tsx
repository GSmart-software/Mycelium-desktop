"use client";
/**
 * Las vistas previas de la conversación (`FUN-XL-06`): una miniatura de cada
 * imagen o PDF del vault que Claude crea, edita, lee o menciona, bajo su paso o
 * bajo su globo. Clic abre el archivo en el visor (`FUN-L-11`) como desde el
 * explorador; Ctrl+clic, al lado; clic medio, en segundo plano.
 *
 * - **Qué** se muestra lo decide `lib/ia/sesion/vistasPrevias.ts` (puro, con
 *   test): solo archivos que existen y están dentro del vault.
 * - **Los bytes** llegan por el protocolo `asset:` (`urlDeArchivo`), el mismo
 *   del visor y de las imágenes de las notas, cuyo ámbito Rust limita a la
 *   carpeta del vault. La hora del paso va como `?v=` para que un archivo que
 *   Claude reescribe con el mismo nombre no salga de la caché.
 * - **Memoria**: se carga solo al entrar en vista (`IntersectionObserver`), la
 *   imagen se dibuja reducida en un `<canvas>` y se suelta la original (así una
 *   foto de 20 MB no queda decodificada a tamaño completo), y con más de
 *   `MAX_CARGADAS` miniaturas dibujadas se sueltan las que salieron de la vista.
 *   Un GIF queda quieto en su primer cuadro: nada se mueve en bucle.
 * - **PDF**: no hay motor de PDF en el bundle (el visor usa el del webview en un
 *   `<iframe>`), y montar uno por miniatura es un visor completo por PDF. Por
 *   eso la miniatura es una tarjeta con su ícono, el nombre y, si se puede leer
 *   barato, el número de páginas.
 */
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { FileText } from "lucide-react";
import type { IndiceImagenes } from "@/lib/imagenes";
import type { Paso } from "@/lib/ia/sesion/modelo";
import {
  indexarPrevias,
  paginasDePdf,
  previasDePaso,
  previasDeTexto,
  type Previa,
} from "@/lib/ia/sesion/vistasPrevias";
import { dondeAbrirClic } from "@/lib/enlacesExternos";
import { urlDeArchivo, type OtroArchivo } from "@/lib/otrosArchivos";
import { getVaultActual } from "@/lib/db/vaultContext";
import { useVaultStore } from "@/stores/vaultStore";
import { useVistasPreviasStore } from "@/stores/vistasPreviasStore";
import type { AbrirNota } from "./util";
import s from "./VistasPrevias.module.css";

// ── Qué mostrar ──────────────────────────────────────────────────────────────

let cacheIndice: { otros: OtroArchivo[]; indice: IndiceImagenes } | null = null;

/** El índice de los archivos con vista previa, rehecho solo cuando cambia la lista del vault. */
function indiceDe(otros: OtroArchivo[]): IndiceImagenes {
  if (cacheIndice === null || cacheIndice.otros !== otros) {
    cacheIndice = { otros, indice: indexarPrevias(otros.map((o) => o.ruta)) };
  }
  return cacheIndice.indice;
}

function vaultActual(): string | null {
  try {
    return getVaultActual();
  } catch {
    return null;
  }
}

/** Las previas que da `calcular`, recalculadas cuando cambian los archivos del vault. */
function usePrevias(calcular: (vault: string, indice: IndiceImagenes) => Previa[], clave: unknown): Previa[] {
  const activas = useVistasPreviasStore((x) => x.activas);
  const otros = useVaultStore((x) => x.otros);
  return useMemo(() => {
    if (!activas) return [];
    const vault = vaultActual();
    if (!vault) return [];
    return calcular(vault, indiceDe(otros));
    // `calcular` depende solo de `clave`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activas, otros, clave]);
}

/** Cómo se lo dice el lector de pantalla: qué hizo Claude con el archivo. */
function origenDe(clase: string, quien: string): string {
  switch (clase) {
    case "escribir":
      return `${quien} lo creó`;
    case "editar":
      return `${quien} lo editó`;
    case "leer":
      return `${quien} lo leyó`;
    case "ejecutar":
      return `${quien} lo nombró en un comando`;
    default:
      return `${quien} lo mencionó`;
  }
}

/** Las miniaturas de los archivos de uno o varios pasos (un grupo de lecturas). */
export const PreviasDePasos = memo(function PreviasDePasos({
  pasos,
  abrir,
  quien = "Claude",
}: {
  pasos: Paso[];
  abrir: AbrirNota;
  quien?: string;
}) {
  // La clave: lo que importa de cada paso para su vista previa.
  const clave = pasos.map((p) => `${p.id}\u0000${p.estado}\u0000${p.objeto ?? ""}\u0000${p.salida?.length ?? 0}`).join("\u0001");
  const previas = usePrevias((vault, indice) => {
    const vistos = new Set<string>();
    const salida: Previa[] = [];
    for (const p of pasos) {
      for (const pr of previasDePaso(p, vault, indice)) {
        if (vistos.has(pr.ruta)) continue;
        vistos.add(pr.ruta);
        salida.push(pr);
      }
    }
    return salida;
  }, clave);
  if (previas.length === 0) return null;
  // La versión es la hora en que terminó el último paso: rompe la caché si Claude reescribió el archivo.
  const version = Math.max(...pasos.map((p) => p.fin ?? p.inicio));
  const origen = origenDe(pasos[pasos.length - 1].clase, quien);
  return <Tira previas={previas} version={version} origen={origen} abrir={abrir} enPaso />;
});

/** Las miniaturas de lo que menciona un globo de Claude. */
export const PreviasDeTexto = memo(function PreviasDeTexto({
  texto,
  version,
  abrir,
  quien = "Claude",
}: {
  texto: string;
  version: number;
  abrir: AbrirNota;
  quien?: string;
}) {
  const previas = usePrevias((vault, indice) => previasDeTexto(texto, vault, indice), texto);
  if (previas.length === 0) return null;
  return <Tira previas={previas} version={version} origen={origenDe("", quien)} abrir={abrir} />;
});

function Tira({
  previas,
  version,
  origen,
  abrir,
  enPaso,
}: {
  previas: Previa[];
  version: number;
  origen: string;
  abrir: AbrirNota;
  enPaso?: boolean;
}) {
  return (
    <div className={`${s.tira} ${enPaso ? s.tiraPaso : ""}`} role="group" aria-label={previas.length === 1 ? "Vista previa" : `${previas.length} vistas previas`}>
      {previas.map((p) => (
        <Miniatura key={p.ruta} previa={p} version={version} origen={origen} abrir={abrir} />
      ))}
    </div>
  );
}

// ── Cuántas hay dibujadas a la vez ───────────────────────────────────────────

/** Tope de miniaturas dibujadas: pasado esto, se sueltan las que no se ven. */
const MAX_CARGADAS = 24;

type Registro = { visible: boolean; soltar: () => void };
/** Las dibujadas, de la más vieja a la más nueva. */
const cargadas: Registro[] = [];

function registrar(r: Registro) {
  cargadas.push(r);
  recortar();
}

function quitar(r: Registro) {
  const i = cargadas.indexOf(r);
  if (i >= 0) cargadas.splice(i, 1);
}

function recortar() {
  for (let i = 0; cargadas.length > MAX_CARGADAS && i < cargadas.length; ) {
    const r = cargadas[i];
    if (r.visible) {
      i++;
      continue;
    }
    cargadas.splice(i, 1);
    r.soltar();
  }
}

// ── Una miniatura ────────────────────────────────────────────────────────────

/** El tamaño máximo de la miniatura en pantalla (px CSS): el CSS lo acota igual. */
const MAX_ANCHO = 320;
const MAX_ALTO = 180;
/** Hasta qué tamaño se lee un PDF entero para contar sus páginas. */
const MAX_BYTES_PDF = 4 * 1024 * 1024;

type Estado = "espera" | "cargando" | "lista" | "error";

function nombreDe(ruta: string): string {
  return ruta.slice(ruta.lastIndexOf("/") + 1);
}

function Miniatura({ previa, version, origen, abrir }: { previa: Previa; version: number; origen: string; abrir: AbrirNota }) {
  const boton = useRef<HTMLButtonElement>(null);
  const lienzo = useRef<HTMLCanvasElement>(null);
  const [estado, setEstado] = useState<Estado>("espera");
  const [visible, setVisible] = useState(false);
  const [paginas, setPaginas] = useState<number | null>(null);
  // Se vuelve a pedir si la suelta el tope y vuelve a verse.
  const [ronda, setRonda] = useState(0);
  const nombre = nombreDe(previa.ruta);

  const src = useMemo(() => {
    const vault = vaultActual();
    if (!vault) return "";
    const url = urlDeArchivo(vault, previa.ruta);
    return `${url}${url.includes("?") ? "&" : "?"}v=${version}`;
  }, [previa.ruta, version]);

  // Al entrar en vista (con margen, para que ya esté al llegar).
  useEffect(() => {
    const el = boton.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const obs = new IntersectionObserver((entradas) => {
      for (const e of entradas) setVisible(e.isIntersecting);
    }, { rootMargin: "200px 0px" });
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Cargar cuando se ve; soltar si el tope lo pide.
  const registro = useRef<Registro | null>(null);
  useEffect(() => {
    if (registro.current) {
      registro.current.visible = visible;
      if (!visible) recortar();
    }
  }, [visible]);

  const debeCargar = visible || estado === "lista";
  useEffect(() => {
    if (!src || !debeCargar) return;
    let vivo = true;
    const control = new AbortController();
    setEstado((e) => (e === "lista" ? e : "cargando"));

    const soltar = () => {
      if (!vivo) return;
      const c = lienzo.current;
      if (c) {
        c.width = 0;
        c.height = 0;
      }
      registro.current = null;
      setEstado("espera");
      setRonda((r) => r + 1);
    };

    if (previa.tipo === "imagen") {
      const img = new Image();
      img.decoding = "async";
      img.src = src;
      img
        .decode()
        .then(() => {
          if (!vivo) return;
          const c = lienzo.current;
          const ctx = c?.getContext("2d");
          if (!c || !ctx) throw new Error("sin lienzo");
          // Un SVG sin tamaño propio se dibuja a un tamaño razonable.
          const w0 = img.naturalWidth || 300;
          const h0 = img.naturalHeight || 150;
          const escala = Math.min(1, MAX_ANCHO / w0, MAX_ALTO / h0);
          const dpr = Math.min(2, window.devicePixelRatio || 1);
          const w = Math.max(1, Math.round(w0 * escala));
          const h = Math.max(1, Math.round(h0 * escala));
          c.width = Math.round(w * dpr);
          c.height = Math.round(h * dpr);
          c.style.width = `${w}px`;
          ctx.drawImage(img, 0, 0, c.width, c.height);
          setEstado("lista");
          const r: Registro = { visible: true, soltar };
          registro.current = r;
          registrar(r);
        })
        .catch(() => {
          if (vivo) setEstado("error");
        })
        .finally(() => {
          // La original se suelta: lo que queda es el lienzo reducido.
          img.src = "";
        });
    } else {
      // PDF: se comprueba que se pueda leer y, si no es grande, se cuentan sus páginas.
      fetch(src, { signal: control.signal })
        .then(async (resp) => {
          if (!resp.ok) throw new Error(String(resp.status));
          const largo = Number(resp.headers.get("content-length") ?? "");
          if (Number.isFinite(largo) && largo > 0 && largo <= MAX_BYTES_PDF) {
            const crudo = new TextDecoder("latin1").decode(await resp.arrayBuffer());
            if (vivo) setPaginas(paginasDePdf(crudo));
          } else {
            control.abort();
          }
          if (vivo) setEstado("lista");
        })
        .catch((e: unknown) => {
          if (vivo && !(e instanceof DOMException && e.name === "AbortError")) setEstado("error");
        });
    }
    return () => {
      vivo = false;
      control.abort();
      if (registro.current) {
        quitar(registro.current);
        registro.current = null;
      }
    };
    // `ronda` vuelve a pedir la miniatura después de soltarla.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, previa.tipo, debeCargar, ronda]);

  const etiqueta = `${nombre}, ${origen}. ${estado === "error" ? "No se pudo mostrar la vista previa. " : ""}Abrir en el visor`;
  return (
    <button
      ref={boton}
      type="button"
      className={s.previa}
      data-nav=""
      aria-label={etiqueta}
      title={`${previa.ruta} · Ctrl+clic: al lado`}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        abrir({ ruta: previa.ruta }, dondeAbrirClic(e));
      }}
      onAuxClick={(e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        e.stopPropagation();
        abrir({ ruta: previa.ruta }, "fondo");
      }}
      onMouseDown={(e) => {
        // Sin el desplazamiento automático del clic medio.
        if (e.button === 1) e.preventDefault();
      }}
    >
      <span className={s.lienzo} aria-hidden="true">
        {previa.tipo === "imagen" ? (
          <>
            <canvas ref={lienzo} hidden={estado !== "lista"} />
            {estado === "error" ? (
              <span className={s.error}>
                <span>
                  No se pudo mostrar la vista previa · <b>Abrir</b>
                </span>
              </span>
            ) : estado !== "lista" ? (
              <span className={s.espera}>{estado === "cargando" ? "Cargando la vista previa…" : "Vista previa"}</span>
            ) : null}
          </>
        ) : estado === "error" ? (
          <span className={s.error}>
            <span>
              No se pudo mostrar la vista previa · <b>Abrir</b>
            </span>
          </span>
        ) : (
          <span className={s.pdf}>
            <FileText aria-hidden="true" />
            <span>{paginas ? `PDF · ${paginas} ${paginas === 1 ? "página" : "páginas"}` : "PDF"}</span>
          </span>
        )}
      </span>
      <span className={s.nombre}>{nombre}</span>
    </button>
  );
}
