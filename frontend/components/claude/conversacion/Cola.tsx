"use client";
/**
 * La cola de Mycelium (`FUN-XL-06`, spec § 4.9): lo que el usuario escribió
 * mientras Claude trabajaba. Va **al final de la conversación** (`DEF-224`),
 * debajo del bloque «Subagentes»: cada mensaje es un globo del usuario tenue,
 * con «En cola», y lo que haga Claude antes de atenderlos entra arriba. Sale
 * solo, en orden, cuando la sesión queda quieta, y entonces pasa a ser un
 * globo normal en su lugar. Cada mensaje se puede reordenar, editar, quitar,
 * **enviar ahora** (interrumpe) o **avisar sin interrumpir**.
 *
 * Teclado, con el foco en un mensaje: Ctrl+Enter enviar ahora · Alt+Enter
 * avisar · Enter editar · Supr quitar · Ctrl+Shift+↑/↓ reordenar. Las ↑ ↓ de
 * la conversación también se detienen en cada uno (`data-nav`).
 *
 * Barato por evento: es un `memo` y lee la cola del store (`useCola`), que vive
 * aparte de la vista: los eventos de la sesión no la tocan, y reordenarla
 * redibuja solo esto, no la conversación.
 */
import { memo, useState } from "react";
import { ArrowDown, ArrowUp, FileText } from "lucide-react";
import type { MensajeEnCola } from "@/lib/ia/sesion/modelo";
import { tituloDeRuta } from "@/lib/ia/sesion/formato";
import { useCola, usePanelClaude } from "@/stores/panelClaudeStore";
import s from "./Conversacion.module.css";

export const Cola = memo(function Cola({
  sesion,
  puedeAvisar,
  conPermiso,
}: {
  sesion: string;
  puedeAvisar: boolean;
  /** Hay un permiso pendiente: cortar el turno es negarlo. */
  conPermiso: boolean;
}) {
  const [editando, setEditando] = useState<string | null>(null);
  const [texto, setTexto] = useState("");
  const cola = useCola(sesion);
  const st = usePanelClaude.getState;
  if (!cola.length) return null;
  const vivos = cola.filter((m) => !m.noEnviado);

  const enfocar = (id: string) =>
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-cola="${CSS.escape(id)}"]`)?.focus());

  const alTeclado = (e: React.KeyboardEvent, m: MensajeEnCola) => {
    if (editando === m.id || e.target !== e.currentTarget) return;
    if (e.key === "Enter" && e.ctrlKey) {
      e.preventDefault();
      void st().enviarAhora(sesion, m.id);
    } else if (e.key === "Enter" && e.altKey && puedeAvisar) {
      e.preventDefault();
      void st().avisar(sesion, m.id);
    } else if (e.key === "Enter") {
      e.preventDefault();
      setEditando(m.id);
      setTexto(m.texto);
    } else if (e.key === "Delete") {
      e.preventDefault();
      st().quitarDeCola(sesion, m.id);
    } else if (e.ctrlKey && e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      st().moverEnCola(sesion, m.id, e.key === "ArrowUp" ? -1 : 1);
      enfocar(m.id);
    }
  };

  return (
    <section className={s.cola} aria-label={`En cola: ${vivos.length}`} aria-live="off">
      {cola.map((m, i) => (
        <div
          key={m.id}
          className={s.encola}
          data-cola={m.id}
          data-nav=""
          data-no-enviado={m.noEnviado ? "" : undefined}
          tabIndex={0}
          aria-label={`Mensaje ${i + 1} en cola: ${m.texto}`}
          onKeyDown={(e) => alTeclado(e, m)}
        >
          <div className={s.encolaCab}>
            <span className={s.orden} aria-hidden="true">
              {i + 1}
            </span>
            <span className={s.encolaEt}>
              {m.noEnviado ? "Sin enviar" : i === 0 ? "En cola · sale cuando Claude termine" : "En cola"}
            </span>
            <button className={s.icoBtn} aria-label="Subir" title="Subir (Ctrl+Shift+↑)" disabled={i === 0} onClick={() => st().moverEnCola(sesion, m.id, -1)}>
              <ArrowUp className={s.ico} aria-hidden="true" />
            </button>
            <button className={s.icoBtn} aria-label="Bajar" title="Bajar (Ctrl+Shift+↓)" disabled={i === cola.length - 1} onClick={() => st().moverEnCola(sesion, m.id, 1)}>
              <ArrowDown className={s.ico} aria-hidden="true" />
            </button>
          </div>
          <div className={s.encolaFila}>
            {editando === m.id ? (
              <textarea
                autoFocus
                value={texto}
                aria-label="Editar el mensaje en cola"
                onChange={(e) => setTexto(e.target.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    if (texto.trim()) st().editarEnCola(sesion, m.id, texto.trim());
                    setEditando(null);
                    enfocar(m.id);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setEditando(null);
                    enfocar(m.id);
                  }
                }}
              />
            ) : (
              <p>{m.texto}</p>
            )}
          </div>
          {m.adjuntos.length > 0 && (
            <div className={s.chips}>
              {m.adjuntos.map((r) => (
                <span key={r} className={`${s.chip} ${s.chipFijo}`} title={r}>
                  <FileText className={s.ico} aria-hidden="true" />
                  <span>{tituloDeRuta(r)}</span>
                </span>
              ))}
            </div>
          )}
          {m.noEnviado ? (
            <>
              <p className={s.noEnviado}>No se envió: la sesión terminó</p>
              <div className={s.encolaAcc}>
                <button className={`${s.btn} ${s.chico}`} onClick={() => st().copiarAlCompositor(sesion, m.id)}>
                  Copiar al compositor
                </button>
                <button className={`${s.btn} ${s.chico}`} onClick={() => st().quitarDeCola(sesion, m.id)}>
                  Quitar
                </button>
              </div>
            </>
          ) : (
            <div className={s.encolaAcc}>
              <button
                className={`${s.btn} ${s.chico}`}
                title="Editar (Enter)"
                onClick={() => {
                  setEditando(m.id);
                  setTexto(m.texto);
                }}
              >
                Editar
              </button>
              <button className={`${s.btn} ${s.chico}`} title="Quitar (Supr)" onClick={() => st().quitarDeCola(sesion, m.id)}>
                Quitar
              </button>
              {puedeAvisar && (
                <button className={`${s.btn} ${s.chico}`} title="Avisar sin interrumpir (Alt+Enter) · a confirmar en la prueba del mod" onClick={() => void st().avisar(sesion, m.id)}>
                  Avisar sin interrumpir
                </button>
              )}
              <button className={`${s.btn} ${s.chico} ${s.prim}`} title="Enviar ahora (Ctrl+Enter)" onClick={() => void st().enviarAhora(sesion, m.id)}>
                {conPermiso ? "Enviar ahora · interrumpe y niega el permiso" : "Enviar ahora · interrumpe"}
              </button>
            </div>
          )}
          {i === 0 && !m.noEnviado && (
            <p className={s.colaExp}>
              <strong>Enviar ahora</strong> corta lo que Claude está haciendo, conserva lo hecho hasta aquí y atiende tu
              mensaje como un pedido.
              {puedeAvisar && (
                <>
                  {" "}
                  <strong>Avisar sin interrumpir</strong> se lo pasa en el próximo paso del turno, como un aviso: sirve
                  para dar información («el archivo está en X»), no para cambiar de tarea.{" "}
                  <span className={s.aConfirmar}>(a confirmar en la prueba del mod)</span>
                </>
              )}
            </p>
          )}
        </div>
      ))}
    </section>
  );
});
