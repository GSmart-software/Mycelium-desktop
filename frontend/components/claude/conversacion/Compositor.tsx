"use client";
/**
 * El compositor (`FUN-XL-06`, spec § 4.7–4.9): escribir a Claude.
 *
 * - Enter envía (con la sesión quieta) o pone en cola (si trabaja); Shift+Enter
 *   es un salto. Con Claude trabajando, Ctrl+Enter lo envía ahora (interrumpe) y
 *   Alt+Enter lo avisa sin interrumpir (si el adaptador sabe `avisar`).
 * - `/` al principio abre los comandos de `vista.comandos`, agrupados por
 *   origen. Un comando se puede escribir entero y enviar (el adaptador lo corre
 *   como comando, no como mensaje; su salida se ve en la conversación); `@` abre los títulos del vault (la misma fuente del autocompletado
 *   de `[[`) y elegir uno agrega el chip. Es un `listbox`: ↑↓ eligen, Enter o
 *   Tab completan, Esc cierra.
 * - Se le sueltan notas del árbol, pestañas, archivos (también de fuera de
 *   Mycelium) y enlaces: «Suelta para adjuntar» y un chip. Al enviar, los chips van en `adjuntos`.
 * - Ctrl+V con una imagen o con archivos copiados (sin texto) los adjunta
 *   igual (`FUN-S-48`, `lib/pegarPortapapeles.ts`).
 */
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { CircleStop, FileText, Image as ImagenIco, Send, X } from "lucide-react";
import type { ComandoDisponible, IdSesion } from "@/lib/ia/sesion/protocolo";
import type { VistaSesion } from "@/lib/ia/sesion/modelo";
import { estaOcupada, horaEnPalabras, nombreVentana, tituloDeRuta } from "@/lib/ia/sesion/formato";
import { ATRIBUTO_SOLTAR, useClaudeDestino } from "@/lib/ia/sesion/soltar";
import { mencionEn } from "@/lib/ia/sesion/mencion";
import { puedeSoltarExternos, rutaDeArrastreInterno, rutasDeArchivosExternos } from "@/lib/consolaSoltar";
import { esRutaDeImagen, rutasDelPegado } from "@/lib/pegarPortapapeles";
import { avisar, avisarFallo } from "@/stores/avisosStore";
import { vaultActual } from "@/lib/claude/acciones";
import { opcionesWikilink } from "@/lib/wikilinks";
import { usePanelClaude, useVistaPor } from "@/stores/panelClaudeStore";
import { useVaultStore } from "@/stores/vaultStore";
import { notaDeReferencia } from "./util";
import s from "./Conversacion.module.css";

const GRUPOS: { origen: ComandoDisponible["origen"]; titulo: string }[] = [
  { origen: "servicio", titulo: "Claude Code" },
  { origen: "skill", titulo: "Skills del vault" },
  { origen: "plugin", titulo: "Plugins" },
  { origen: "propio", titulo: "Propios" },
];

type Opcion = { clave: string; texto: string; descripcion?: string; aplicar: () => void };
type Desplegable = { marca: "/" | "@"; consulta: string; desde: number; grupos: { titulo: string; opciones: Opcion[] }[] };

const VACIO = { texto: "", adjuntos: [] as string[] };

type RefCampo = React.RefObject<HTMLTextAreaElement | null>;

/**
 * Los campos de la vista que lee el compositor: se vuelve a dibujar cuando
 * cambia alguno, no con cada evento de la sesión (`DEF-221`). Un campo nuevo
 * que lea tiene que estar acá.
 */
const CAMPOS: readonly (keyof VistaSesion)[] = ["id", "capacidades", "estado", "permisosPendientes", "preguntasPendientes", "comandos", "limite", "turnoActual"];

export const Compositor = memo(function Compositor({ sesion, campoRef }: { sesion: IdSesion; campoRef?: RefCampo }) {
  const vista = useVistaPor(sesion, CAMPOS);
  return vista ? <CompositorDe vista={vista} campoRef={campoRef} /> : null;
});

function CompositorDe({ vista, campoRef }: { vista: VistaSesion; campoRef?: RefCampo }) {
  const sesion = vista.id;
  const borrador = usePanelClaude((x) => x.borradores[sesion]) ?? VACIO;
  const error = usePanelClaude((x) => x.errores[sesion]);
  const st = usePanelClaude.getState;
  const propio = useRef<HTMLTextAreaElement>(null);
  const ref = campoRef ?? propio;
  const [caret, setCaret] = useState(0);
  const [sel, setSel] = useState(0);
  const [cerrado, setCerrado] = useState(false);
  const [arrastrando, setArrastrando] = useState(false);
  const desdeArbol = useClaudeDestino((x) => x.sesion === sesion);
  const pedidos = useRef(false);
  const idLista = useId();

  const caps = vista.capacidades;
  const puedeEscribir = caps.includes("escribir");
  const ocupada = estaOcupada(vista.estado);
  const conPermiso = vista.permisosPendientes.length > 0;
  const conPregunta = (vista.preguntasPendientes ?? []).length > 0;
  const limite = vista.estado === "limite";
  const sinConexion = vista.estado === "sin_conexion";
  const deshabilitado = !puedeEscribir || sinConexion;

  // El campo crece con el texto, hasta su tope en CSS.
  useEffect(() => {
    const t = ref.current;
    if (!t) return;
    t.style.height = "auto";
    t.style.height = `${Math.min(t.scrollHeight, 140)}px`;
  }, [borrador.texto, ref]);

  // ── El autocompletado ──
  const desplegable = useMemo<Desplegable | null>(() => {
    if (cerrado) return null;
    const antes = borrador.texto.slice(0, caret);
    const barra = /^\/([^\s]*)$/.exec(antes);
    if (barra && caps.includes("comandos")) {
      const q = barra[1].toLowerCase();
      const grupos = GRUPOS.map((g) => ({
        titulo: g.titulo,
        opciones: vista.comandos
          .filter((c) => c.origen === g.origen && c.nombre.toLowerCase().includes(q))
          .map<Opcion>((c) => ({
            clave: `/${c.nombre}`,
            texto: c.nombre,
            descripcion: c.descripcion,
            aplicar: () => reemplazar(0, caret, `/${c.nombre} `),
          })),
      })).filter((g) => g.opciones.length);
      return { marca: "/", consulta: barra[1], desde: 0, grupos };
    }
    const mencion = mencionEn(antes);
    if (mencion) {
      const { consulta, desde } = mencion;
      const { notas, carpetas } = useVaultStore.getState();
      const opciones = opcionesWikilink(consulta, notas, carpetas, 30)
        .filter((o) => o.alias === undefined)
        .map<Opcion>((o) => ({
          clave: `@${o.id}`,
          texto: o.label,
          descripcion: o.detail ?? "",
          aplicar: () => {
            reemplazar(desde, caret, "");
            if (o.id) st().adjuntar(sesion, o.id);
          },
        }));
      // De corrido y sin coincidencias: es el resto de la frase, no un título.
      if (mencion.dudosa && !opciones.length) return null;
      return { marca: "@", consulta, desde, grupos: opciones.length ? [{ titulo: "Notas del vault", opciones }] : [] };
    }
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [borrador.texto, caret, cerrado, vista.comandos, caps]);

  const opciones = desplegable?.grupos.flatMap((g) => g.opciones) ?? [];
  const activa = opciones.length ? ((sel % opciones.length) + opciones.length) % opciones.length : -1;

  // Al abrir `/` sin lista todavía, se la pide al adaptador (una vez).
  useEffect(() => {
    if (desplegable?.marca === "/" && vista.comandos.length === 0 && !pedidos.current) {
      pedidos.current = true;
      void st().pedirComandos(sesion);
    }
  }, [desplegable?.marca, vista.comandos.length, sesion, st]);

  function reemplazar(desde: number, hasta: number, por: string) {
    const t = borrador.texto;
    const nuevo = t.slice(0, desde) + por + t.slice(hasta);
    st().fijarBorrador(sesion, { texto: nuevo });
    const pos = desde + por.length;
    setCaret(pos);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(pos, pos);
    });
  }

  const enviar = () => {
    if (deshabilitado || limite) return;
    void st().enviar(sesion);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (desplegable && (opciones.length || e.key === "Escape")) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        setSel(activa + (e.key === "ArrowDown" ? 1 : -1));
        return;
      }
      // El comando ya escrito entero (`/context` y Enter): se envía, no se completa.
      const entero =
        e.key === "Enter" && desplegable.marca === "/" && activa >= 0 && opciones[activa].texto.toLowerCase() === desplegable.consulta.toLowerCase();
      if (((e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.altKey) || e.key === "Tab") && !entero) {
        if (activa >= 0) {
          e.preventDefault();
          opciones[activa].aplicar();
          setSel(0);
          return;
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation(); // no interrumpe: cierra el desplegable
        setCerrado(true);
        return;
      }
    }
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    if (deshabilitado || limite) return;
    if (ocupada && e.ctrlKey) void st().enviarAhora(sesion, null);
    else if (ocupada && e.altKey && caps.includes("avisar")) void st().avisar(sesion, null);
    else enviar();
  };

  // ── Soltar notas ──
  const reconoce = (dt: DataTransfer) =>
    rutaDeArrastreInterno(dt, false) !== null || dt.types.includes("text/uri-list") || dt.types.includes("text/plain");
  const onDragOver = (e: React.DragEvent) => {
    if (deshabilitado || !reconoce(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    if (!arrastrando) setArrastrando(true);
  };
  const onDrop = (e: React.DragEvent) => {
    setArrastrando(false);
    if (deshabilitado) return;
    const dt = e.dataTransfer;
    let ruta = rutaDeArrastreInterno(dt, true);
    if (!ruta) {
      const crudo = dt.getData("text/uri-list") || dt.getData("text/plain");
      const m = /#wikilink:([^\s]+)/.exec(crudo);
      if (m) {
        try {
          ruta = notaDeReferencia({ titulo: decodeURIComponent(m[1]) });
        } catch {
          ruta = null;
        }
      } else if (crudo && !/\s/.test(crudo.trim())) {
        ruta = notaDeReferencia({ ruta: crudo.trim() });
      }
    }
    if (!ruta) return; // un texto cualquiera: que el campo lo reciba como siempre
    e.preventDefault();
    st().adjuntar(sesion, ruta);
  };

  // ── Soltar archivos de fuera de Mycelium (`FUN-S-54`) ──
  // En toda la pestaña, no solo en el campo. Solo Windows (ver `consolaSoltar.ts`).
  useEffect(() => {
    const zona = ref.current?.closest<HTMLElement>("[data-pestana-claude]");
    if (!zona || deshabilitado || !puedeSoltarExternos()) return;
    const traeArchivos = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const sobre = (e: DragEvent) => {
      if (!traeArchivos(e) || !e.dataTransfer) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      setArrastrando(true);
    };
    const fuera = (e: DragEvent) => {
      if (traeArchivos(e) && !zona.contains(e.relatedTarget as Node | null)) setArrastrando(false);
    };
    const soltar = (e: DragEvent) => {
      if (!traeArchivos(e) || !e.dataTransfer) return;
      e.preventDefault();
      e.stopPropagation();
      setArrastrando(false);
      void rutasDeArchivosExternos([...e.dataTransfer.files])
        .then((rutas) => {
          if (!rutas.length) avisar("No se pudo saber dónde está ese archivo: cópialo y pégalo con Ctrl+V.");
          for (const r of rutas) usePanelClaude.getState().adjuntar(sesion, enElVault(r));
          if (rutas.length) ref.current?.focus();
        })
        .catch(avisarFallo("adjuntar el archivo"));
    };
    zona.addEventListener("dragover", sobre);
    zona.addEventListener("dragleave", fuera);
    zona.addEventListener("drop", soltar);
    return () => {
      zona.removeEventListener("dragover", sobre);
      zona.removeEventListener("dragleave", fuera);
      zona.removeEventListener("drop", soltar);
    };
  }, [sesion, deshabilitado, ref]);

  // ── Pegar una imagen o archivos (`FUN-S-48`) ──
  const onPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (deshabilitado) return;
    const rutas = rutasDelPegado(e.nativeEvent);
    if (!rutas) return; // trae texto: el pegado de siempre
    void rutas.then((r) => r.forEach((ruta) => st().adjuntar(sesion, ruta))).catch(avisarFallo("pegar la imagen"));
  };

  // ── La nota bajo el campo ──
  let nota = "";
  let tono = "";
  if (error) {
    nota = error;
    tono = s.notaError;
  } else if (sinConexion) nota = "Conectando con la sesión…";
  else if (!puedeEscribir) nota = "Esta sesión no recibe mensajes desde la pestaña.";
  else if (limite) {
    const v = vista.limite?.vuelve ? Date.parse(vista.limite.vuelve) : NaN;
    nota = `Límite ${nombreVentana(vista.limite?.ventana ?? "cinco_horas")} alcanzado${Number.isNaN(v) ? "" : `: vuelve ${horaEnPalabras(v)}`}`;
    tono = s.notaError;
  } else if (conPermiso) {
    nota = "Responde el permiso de arriba";
    tono = s.notaAviso;
  } else if (conPregunta) {
    nota = "Responde la pregunta de arriba";
    tono = s.notaAviso;
  } else if (vista.estado === "esperando_terminal") {
    nota = "Claude espera en la terminal";
    tono = s.notaAviso;
  } else if (ocupada) nota = "Claude está trabajando. Enter lo pone en cola · Ctrl+Enter lo envía ahora (interrumpe).";

  const puedeInterrumpir = caps.includes("interrumpir") && !!vista.turnoActual;
  const idOpcion = (i: number) => `${idLista}-op-${i}`;
  let k = 0;

  return (
    <div
      className={s.comp}
      {...{ [ATRIBUTO_SOLTAR]: sesion }}
      onDragOver={onDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setArrastrando(false);
      }}
      onDrop={onDrop}
    >
      {desplegable && (
        <div className={s.auto}>
          {opciones.length ? (
            <div className={s.autoLst} id={idLista} role="listbox" aria-label={desplegable.marca === "/" ? "Comandos" : "Notas"}>
              {desplegable.grupos.map((g) => (
                <div key={g.titulo} role="group" aria-label={g.titulo}>
                  <h4 aria-hidden="true">
                    <span>{g.titulo}</span>
                    <span>{g.opciones.length}</span>
                  </h4>
                  {g.opciones.map((o) => {
                    const i = k++;
                    return (
                      <div
                        key={o.clave}
                        id={idOpcion(i)}
                        className={s.op}
                        role="option"
                        aria-selected={i === activa}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          o.aplicar();
                          setSel(0);
                        }}
                        onMouseEnter={() => setSel(i)}
                      >
                        <code>
                          {desplegable.marca}
                          <Resaltado texto={o.texto} q={desplegable.consulta} />
                        </code>
                        <span>{o.descripcion}</span>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          ) : null}
          <div className={s.autoPie}>
            {!opciones.length && (
              <span>
                {desplegable.marca === "/"
                  ? vista.comandos.length
                    ? `Ningún comando coincide con «${desplegable.consulta}»`
                    : "Pidiendo la lista de comandos…"
                  : `Ningún título coincide con «${desplegable.consulta}»`}
              </span>
            )}
            <span>{desplegable.marca === "/" ? "Lista en vivo de Claude Code" : "Títulos del vault"}</span>
            <span>↑↓ elegir</span>
            <span>Enter o Tab completar</span>
            <span>Esc cerrar</span>
          </div>
        </div>
      )}
      <div className={s.campo}>
        <div className={s.col}>
          {borrador.adjuntos.length > 0 && (
            <div className={s.chips}>
              {borrador.adjuntos.map((r) => (
                <span key={r} className={s.chip} title={r}>
                  {esRutaDeImagen(r) ? <ImagenIco className={s.ico} aria-hidden="true" /> : <FileText className={s.ico} aria-hidden="true" />}
                  <span>{tituloDeRuta(r)}</span>
                  <button aria-label={`Quitar ${tituloDeRuta(r)}`} onClick={() => st().quitarAdjunto(sesion, r)}>
                    <X className={s.ico} aria-hidden="true" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            ref={ref}
            rows={2}
            value={borrador.texto}
            disabled={deshabilitado}
            placeholder="Escribe a Claude… / para comandos, @ para notas"
            aria-label="Mensaje para Claude"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={!!desplegable && opciones.length > 0}
            aria-controls={desplegable && opciones.length ? idLista : undefined}
            aria-activedescendant={desplegable && activa >= 0 ? idOpcion(activa) : undefined}
            onChange={(e) => {
              st().fijarBorrador(sesion, { texto: e.target.value });
              setCaret(e.target.selectionStart ?? e.target.value.length);
              setCerrado(false);
              setSel(0);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            onBlur={() => setCerrado(true)}
            onFocus={() => setCerrado(false)}
          />
        </div>
        {ocupada && puedeEscribir && !limite && (
          <button className={`${s.redondo} ${s.enviar}`} aria-label="Poner en cola" title="Poner en cola (Enter)" onClick={enviar}>
            <Send className={s.ico} aria-hidden="true" />
          </button>
        )}
        {ocupada && puedeInterrumpir ? (
          <button className={`${s.redondo} ${s.parar}`} aria-label="Interrumpir" title="Interrumpir (Esc)" onClick={() => void st().interrumpir(sesion)}>
            <CircleStop className={s.ico} aria-hidden="true" />
          </button>
        ) : !ocupada ? (
          <button
            className={`${s.redondo} ${s.enviar}`}
            aria-label="Enviar"
            title="Enviar (Enter)"
            disabled={deshabilitado || limite || (!borrador.texto.trim() && !borrador.adjuntos.length)}
            onClick={enviar}
          >
            <Send className={s.ico} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <div className={s.compPie}>
        {nota && <span className={`${s.nota} ${tono}`}>{nota}</span>}
        {!nota && (
          <span className={s.ayuda}>
            <kbd>/</kbd> comandos · <kbd>@</kbd> notas · <kbd>Shift+Enter</kbd> salto
          </span>
        )}
      </div>
      {(arrastrando || desdeArbol) && <div className={s.soltar}>Suelta para adjuntar</div>}
    </div>
  );
}

/** Un archivo soltado que está dentro del vault, por su ruta relativa (como una nota del explorador). */
function enElVault(ruta: string): string {
  const vault = vaultActual()?.replace(/\\/g, "/").replace(/\/+$/, "");
  const r = ruta.replace(/\\/g, "/");
  return vault && r.toLowerCase().startsWith(`${vault.toLowerCase()}/`) ? r.slice(vault.length + 1) : ruta;
}

/** La parte que coincide, resaltada (el filtro busca en todo el nombre). */
function Resaltado({ texto, q }: { texto: string; q: string }) {
  const i = q ? texto.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (i < 0) return <>{texto}</>;
  return (
    <>
      {texto.slice(0, i)}
      <mark>{texto.slice(i, i + q.length)}</mark>
      {texto.slice(i + q.length)}
    </>
  );
}
