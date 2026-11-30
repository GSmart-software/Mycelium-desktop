"use client";
/**
 * «Llevar al vault» (`FUN-XL-06`, spec § 5.4): el formulario que se abre dentro
 * de una decisión o una anotación del tablero. Nota nueva (título y carpeta
 * propuestos) o Agregar a una nota (con los títulos del vault), la vista previa,
 * y dos formas de escribirla: tal cual, por Mycelium, o que la escriba Claude
 * con `/vault-recordar` (usa tokens y necesita la sesión quieta).
 */
import { Sprout } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { panelClaude } from "@/lib/ia/sesion/comandos";
import type { IdSesion } from "@/lib/ia/sesion/protocolo";
import {
  agregarANota,
  carpetaPropuesta,
  escribirNotaNueva,
  lineaOrigen,
  notasTocadas,
  tituloDe,
  tituloPropuesto,
  type Llevable,
} from "@/lib/llevarAlVault";
import { avisar } from "@/stores/avisosStore";
import { usePanelClaude, useVista } from "@/stores/panelClaudeStore";
import { useTablero } from "@/stores/tableroStore";
import { useVaultStore } from "@/stores/vaultStore";
import styles from "./Tablero.module.css";

export type InicialLlevar = { modo: "nueva" | "agregar"; destino?: string | null };

type Props = {
  sesion: IdSesion;
  item: Llevable;
  inicial?: InicialLlevar;
  onCerrar: () => void;
};

const TOPE_SUGERENCIAS = 8;

export default function LlevarAlVault({ sesion, item, inicial, onCerrar }: Props) {
  const id = useId();
  // Solo lo que usa: con la vista entera se volvía a dibujar con cada evento (`DEF-221`).
  const tituloSesion = useVista(sesion, (v) => v.titulo) ?? "Nueva sesión";
  const quieta = useVista(sesion, (v) => v.estado) === "quieta";
  const versionCambios = useVista(sesion, (v) => v.versionCambios ?? 0);
  const creada = useVista(sesion, (v) => v.creada);
  const notas = useVaultStore((s) => s.notas);
  const [modo, setModo] = useState<"nueva" | "agregar">(inicial?.modo ?? "nueva");
  const [titulo, setTitulo] = useState(() => tituloPropuesto(item.texto));
  const [carpeta, setCarpeta] = useState(() => carpetaPropuesta(item.tipo));
  const [destino, setDestino] = useState<string | null>(inicial?.destino ?? null);
  const [busqueda, setBusqueda] = useState(() => (inicial?.destino ? tituloDe(inicial.destino) : ""));
  const [activa, setActiva] = useState(0);
  const [abierta, setAbierta] = useState(false);
  const [trabajando, setTrabajando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Las notas tocadas cambian con un paso de editar o escribir (`versionCambios`) o con las notas del vault.
  const tocadas = useMemo(
    () => notasTocadas(usePanelClaude.getState().sesiones[sesion]),
    [sesion, versionCambios, creada, notas], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const sugerencias = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    if (!q) return [];
    return notas
      .filter((n) => n.tipo === "markdown" && n.titulo.toLowerCase().includes(q))
      .sort((a, b) => Number(!a.titulo.toLowerCase().startsWith(q)) - Number(!b.titulo.toLowerCase().startsWith(q)))
      .slice(0, TOPE_SUGERENCIAS);
  }, [busqueda, notas]);

  const elegir = (notaId: string) => {
    setDestino(notaId);
    setBusqueda(tituloDe(notaId));
    setAbierta(false);
  };

  const puedeEscribir = !trabajando && (modo === "nueva" ? titulo.trim() !== "" : destino !== null);

  async function escribirTalCual() {
    setTrabajando(true);
    setError(null);
    try {
      let ruta: string;
      if (modo === "nueva") {
        const r = await escribirNotaNueva(item, titulo, carpeta, tituloSesion, tocadas);
        ruta = r.ruta;
        if (r.mapa) avisar(`La nota quedó en el vault y se agregó a [[${tituloDe(r.mapa)}]].`);
      } else {
        ruta = await agregarANota(item, destino!, tituloSesion, tocadas);
      }
      useTablero.getState().marcarEnVault(sesion, item.id, ruta);
      onCerrar();
    } catch (e) {
      setError(`No se pudo escribir la nota: ${(e as Error)?.message ?? String(e)}`);
    } finally {
      setTrabajando(false);
    }
  }

  async function queLaEscribaClaude() {
    setTrabajando(true);
    setError(null);
    const pedido = [
      lineaOrigen(item, tituloSesion),
      item.texto,
      item.tipo === "decision" && item.porque ? `Por qué: ${item.porque}` : "",
      modo === "agregar" && destino ? `Agrégalo a [[${tituloDe(destino)}]].` : titulo.trim() ? `Título sugerido: ${titulo.trim()}.` : "",
    ]
      .filter(Boolean)
      .join("\n");
    try {
      await panelClaude.ordenar(sesion, {
        orden: "comando",
        id: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Date.now()),
        nombre: "vault-recordar",
        argumentos: pedido,
      });
      avisar("Se lo pediste a Claude con /vault-recordar. Lo verás en la conversación.");
      onCerrar();
    } catch (e) {
      setError(`No se pudo pedir a Claude: ${(e as Error)?.message ?? String(e)}`);
    } finally {
      setTrabajando(false);
    }
  }

  const onTeclaBusqueda = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!abierta || sugerencias.length === 0) return;
    if (e.key === "ArrowDown") setActiva((a) => (a + 1) % sugerencias.length);
    else if (e.key === "ArrowUp") setActiva((a) => (a - 1 + sugerencias.length) % sugerencias.length);
    else if (e.key === "Enter" || e.key === "Tab") elegir(sugerencias[Math.min(activa, sugerencias.length - 1)].id);
    else if (e.key === "Escape") setAbierta(false);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      className={styles.llevar}
      role="group"
      aria-labelledby={`${id}-t`}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !abierta) {
          e.stopPropagation();
          onCerrar();
        }
      }}
    >
      <h4 id={`${id}-t`}>
        <Sprout size={14} aria-hidden /> Llevar al vault
      </h4>
      <div className={styles.seg} role="group" aria-label="Dónde">
        <button type="button" aria-pressed={modo === "nueva"} onClick={() => setModo("nueva")}>
          Nota nueva
        </button>
        <button type="button" aria-pressed={modo === "agregar"} onClick={() => setModo("agregar")}>
          Agregar a una nota
        </button>
      </div>
      {modo === "nueva" ? (
        <>
          <label>
            Título
            <input value={titulo} onChange={(e) => setTitulo(e.target.value)} autoFocus />
          </label>
          <label>
            Carpeta
            <input value={carpeta} onChange={(e) => setCarpeta(e.target.value)} placeholder="(la raíz del vault)" />
          </label>
        </>
      ) : (
        <label>
          Nota
          <input
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={abierta && sugerencias.length > 0}
            aria-controls={`${id}-s`}
            aria-activedescendant={abierta && sugerencias.length > 0 ? `${id}-s-${activa}` : undefined}
            value={busqueda}
            placeholder="Busca un título del vault…"
            autoFocus
            onChange={(e) => {
              setBusqueda(e.target.value);
              setDestino(null);
              setActiva(0);
              setAbierta(true);
            }}
            onKeyDown={onTeclaBusqueda}
            onBlur={() => setTimeout(() => setAbierta(false), 120)}
          />
          {abierta && sugerencias.length > 0 && (
            <ul className={styles.sugerencias} role="listbox" id={`${id}-s`}>
              {sugerencias.map((n, i) => (
                <li
                  key={n.id}
                  id={`${id}-s-${i}`}
                  role="option"
                  aria-selected={i === activa}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    elegir(n.id);
                  }}
                >
                  {n.titulo}
                  {n.carpetaId && <small>{n.carpetaId}/</small>}
                </li>
              ))}
            </ul>
          )}
        </label>
      )}
      <div className={styles.prev} aria-label="Vista previa">
        <b>{modo === "nueva" ? titulo.trim() || "Sin título" : destino ? tituloDe(destino) : "Elige una nota"}</b>
        <p>{lineaOrigen(item, tituloSesion)}</p>
        {tocadas.length > 0 && (
          <p>
            Enlaza: {tocadas.map((r) => `[[${tituloDe(r)}]]`).join(", ")}
          </p>
        )}
      </div>
      <div className={styles.botones}>
        <button type="button" className={`${styles.btn} ${styles.primario}`} disabled={!puedeEscribir} onClick={() => void escribirTalCual()}>
          Escribirla tal cual
        </button>
        <button
          type="button"
          className={styles.btn}
          disabled={trabajando || !quieta}
          title={quieta ? "Corre /vault-recordar con este texto: Claude busca, amplía o crea y enlaza. Usa tokens." : "Se puede con la sesión quieta"}
          onClick={() => void queLaEscribaClaude()}
        >
          Que la escriba Claude
        </button>
        <button type="button" className={styles.btn} onClick={onCerrar}>
          Cancelar
        </button>
      </div>
      {error ? (
        <p className={styles.error} role="alert">
          {error}
        </p>
      ) : (
        <small>«Escribirla tal cual» la escribe Mycelium, sin tokens, con la Espora del vault si la hay.</small>
      )}
    </div>
  );
}
