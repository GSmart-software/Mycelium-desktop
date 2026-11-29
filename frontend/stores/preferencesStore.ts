import { create } from "zustand";
import { ATMOSFERA_CLARO_DEFECTO, ATMOSFERA_OSCURO_DEFECTO, type Atmosfera } from "@/lib/atmosferas";
import { CARPETA_ESPORAS_DEFECTO } from "@/lib/esporas";
import { RUTA_BANDEJA_DEFECTO } from "@/lib/bandeja";
import { CARPETA_INFORMES_DEFECTO } from "@/lib/informeSalud";
import { atmosferaEnUso, type Tema } from "@/lib/temas";
import { sanearContraDefectos, usePrefsVaultStore } from "@/stores/prefsVaultStore";

export type FontOption = { label: string; value: string };

/** Fuentes del editor (mono + proporcionales) — HU-14 CA1. */
export const EDITOR_FONTS: FontOption[] = [
  { label: "JetBrains Mono", value: "var(--font-jetbrains-mono), monospace" },
  { label: "Fira Code", value: "var(--font-fira-code), monospace" },
  { label: "Source Code Pro", value: "var(--font-source-code-pro), monospace" },
  { label: "Geist Sans", value: "var(--font-geist-sans), sans-serif" },
  { label: "Inter", value: "var(--font-inter), sans-serif" },
  { label: "Source Serif 4", value: "var(--font-source-serif), serif" },
  { label: "Lora", value: "var(--font-lora), serif" },
];

/** Fuentes del preview (proporcionales) — HU-14 CA3. */
export const PREVIEW_FONTS: FontOption[] = [
  { label: "Source Serif 4", value: "var(--font-source-serif), serif" },
  { label: "Geist Sans", value: "var(--font-geist-sans), sans-serif" },
  { label: "Inter", value: "var(--font-inter), sans-serif" },
  { label: "Lora", value: "var(--font-lora), serif" },
];

/**
 * La letra de un vault que no la eligió: Geist Sans a 14px, en edición y en
 * lectura (decisión del usuario, 2026-10-09; antes eran JetBrains Mono y Source
 * Serif 4 a 16px). Es la misma letra que la interfaz.
 */
const FUENTE_DEFECTO = "var(--font-geist-sans), sans-serif";
const TAMANO_FUENTE_DEFECTO = 14;

// El tipo vive en lib/temas.ts (con la lógica pura que se prueba); se reexporta
// porque los componentes lo importan de acá desde siempre.
export type { Tema };

/**
 * Ancho de tabulación (`FUN-S-02`). Se escribe libre en vez de elegirse entre unos
 * pocos valores, pero se acota: por debajo de 1 la sangría desaparece y por encima
 * de 16 una lista anidada se sale de la pantalla.
 */
export const TAB_MIN = 1;
export const TAB_MAX = 16;
export const TAB_DEFECTO = 4;

/**
 * Normaliza lo que venga de las preferencias guardadas —o de lo que el usuario esté
 * tecleando— a un entero dentro del rango. Un valor inválido cae al defecto en vez
 * de romper el CSS, porque esto alimenta una variable que usa toda la app.
 */
export function anchoTabValido(v: unknown): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return TAB_DEFECTO;
  return Math.min(TAB_MAX, Math.max(TAB_MIN, n));
}

export type Preferencias = {
  editorFont: string;
  editorSize: number;
  previewFont: string;
  previewSize: number;
  /**
   * Pestañas de previsualización (estilo Obsidian/VSCode): al abrir un archivo
   * que solo se está viendo (sin editar) se reemplaza esa pestaña en vez de
   * abrir una nueva. Desactivar para abrir siempre una pestaña nueva.
   */
  previewTabs: boolean;
  /**
   * Grafo: si es `true`, la simulación corre en cada frame de forma continua
   * (mayor consumo de CPU). Por defecto `false`: el grafo deja de simular al
   * asentarse para ahorrar CPU.
   */
  graphContinuousSim: boolean;
  /**
   * Autocerrar pares en el editor: al escribir `(`, `[`, `{`, `"`, `'`, `` ` ``,
   * `*`, `_` se inserta el cierre y, con texto seleccionado, se envuelve la
   * selección. Por defecto `true`.
   */
  autoCloseBrackets: boolean;
  /**
   * Corrector ortográfico del editor (`FUN-L-12`): el motor propio (spellbook
   * en un worker) con los diccionarios que se descargan en Configuración.
   * Apagado, el worker no se carga. Activado por defecto.
   */
  correctorOrtografico: boolean;
  /**
   * Diagnósticos del editor (`FUN-M-44`): marcar en la nota, como un linter, los
   * enlaces rotos o ambiguos, el título duplicado y los avisos de propiedades.
   * Se calculan al abrir y al guardar. Activado por defecto.
   */
  diagnosticosEditor: boolean;
  /**
   * Mostrar el nombre del archivo como título centrado en la parte superior de
   * todas las vistas (no es un encabezado `#` del documento). Por defecto `true`.
   */
  showFileTitle: boolean;
  /**
   * Mostrar el **ícono del tipo** junto al nombre en cada pestaña (`FUN-S-11`):
   * markdown, dibujo, lienzo, tabla, consola, o un archivo que no se indexa.
   *
   * Por defecto `true` — es información que antes había que deducir del nombre —
   * pero se puede apagar: con muchas pestañas abiertas cada ícono resta ancho al
   * título, que es lo que de verdad las distingue entre sí.
   */
  iconosEnPestanas: boolean;
  /**
   * Dónde busca el panel del vault (`FUN-M-20`): en el **nombre** del archivo,
   * en su **contenido**, o en los dos.
   *
   * `ambos` por defecto, que es lo que hacía antes de que se pudiera elegir.
   */
  busquedaCampo: "nombre" | "contenido" | "ambos";
  /**
   * Ver los resultados agrupados por carpeta en vez de como lista plana
   * (`FUN-M-20`). Apagado por defecto: la lista viene ordenada por relevancia, y
   * el árbol la reordena por ubicación — mejor para «dónde estaba aquello», peor
   * para «qué es lo más parecido a lo que escribí».
   */
  busquedaArbol: boolean;
  /**
   * Buscar solo la palabra completa en vez de por coincidencia (`DEF-035`).
   *
   * Vive acá y no en el componente porque es **una decisión sobre cómo se
   * busca**, igual que las otras dos, y el panel se desmonta al cambiar de
   * sección del rail: como estado local se perdía sin que nadie lo pidiera.
   */
  busquedaExacta: boolean;
  /**
   * Cuánto "vale" una tabulación en el editor (`FUN-S-02`). Manda sobre las dos
   * caras del asunto, que CodeMirror trata por separado y por defecto **no**
   * coinciden: cuántas columnas ocupa un tabulador ya escrito en el archivo
   * (`tabSize`) y cuántos espacios inserta la tecla Tab (`indentUnit`).
   *
   * Por defecto `4`, y ese valor deja la app **exactamente como se veía antes**:
   * el `padding-left` de las listas está calibrado para que 4 dé los mismos
   * `1.5rem` de siempre. Cambiar el defecto no debe reacomodar los documentos de
   * nadie sin que lo pida.
   *
   * Manda sobre tres cosas, y conviene saber cuál afecta a qué (`DEF-049`):
   *   - **Al leer**: cuánto sangran las listas y los tabuladores. Se ve al
   *     instante en todos los documentos, sin tocar el texto.
   *   - **Al escribir**: cuántos espacios inserta la tecla Tab.
   *   - **Tabuladores literales** del archivo, en el editor.
   *
   * Lo que NO puede hacer: reescalar en el editor una sangría ya escrita con
   * espacios — dos espacios ocupan dos espacios. Para eso hace falta reindentar
   * el documento, que es otra funcionalidad.
   */
  tabWidth: number;
  /**
   * Grafo del vault: indicador de dirección de los enlaces. `animated` = flujo
   * animado a lo largo del enlace (prioridad); `arrow` = flecha hacia el destino;
   * `both` = ambos; `none` = sin indicador. Por defecto `animated`.
   */
  graphEdgeDirection: "none" | "animated" | "arrow" | "both";
  /**
   * Grafo del vault: intensidad (0–2) del brillo de las conexiones de un nodo
   * al apuntarlo con el cursor. 0 = sin resaltado; 1 = por defecto.
   */
  graphHoverGlow: number;
  /**
   * Grafo: atenuar las conexiones al alejar la vista (`DEF-220`). De lejos, con
   * muchos cúmulos, las aristas tapaban a los nodos; encendida (por defecto),
   * las comunes bajan de opacidad y de grosor según el zoom y su densidad.
   */
  graphAtenuarLejos: boolean;
  /**
   * Grafo del vault: grupos de color. Cada nodo que cumple una regla (su ruta
   * contiene `value`, tiene la etiqueta `value`, o su nombre contiene `value`)
   * se dibuja con el color del grupo. Gana el primer grupo que coincide.
   */
  graphColorGroups: { id: string; type: "path" | "tag" | "name"; value: string; color: string; enabled?: boolean }[];
  /**
   * Grafo del vault: reglas para OCULTAR nodos. `name` = el nombre contiene
   * `value` (todas las coincidencias); `path` = ruta exacta de archivo o
   * directorio (excluye también su contenido); `tag` = tiene esa etiqueta.
   */
  graphExcludeRules: { id: string; type: "path" | "tag" | "name"; value: string; enabled?: boolean }[];
  /**
   * Esporas (`FUN-M-03`): carpeta del vault cuyas notas son plantillas. Ruta
   * relativa POSIX; cambiarla NO mueve nada, solo cambia dónde se buscan.
   */
  carpetaEsporas: string;
  /**
   * Informe de salud (`FUN-L-32`): carpeta del vault donde se guardan los
   * informes generados como nota. Ruta relativa POSIX; cambiarla no mueve los
   * informes que ya existen.
   */
  carpetaInformes: string;
  /**
   * La Bandeja del vault (`FUN-L-33`): ruta relativa POSIX de la nota donde
   * anota la captura rápida. Cambiarla NO mueve el archivo: la Bandeja pasa a
   * ser la de la ruta nueva (se crea con la primera captura).
   */
  rutaBandeja: string;
  /**
   * Pestaña «Salud del vault» (`FUN-L-32`): cómo se dibuja «Qué hay en el
   * vault», en anillos o en barras. Va con el vault, como todo lo de acá.
   */
  formaComposicionSalud: "anillos" | "barras";
  /**
   * Salud del vault (`FUN-S-38`): si cuenta lo que está bajo carpetas que
   * empiezan con punto (`.claude/`, `.github/`…). Por defecto no. Vale para el
   * panel, la pestaña, el informe y `mycelium_salud`; nada más cambia.
   */
  saludMostrarOcultas: boolean;
  /**
   * Atmósfera de cada modo (lib/atmosferas.ts): cómo se reparten los colores del
   * tema en fondos, marco y títulos. Una por modo, porque de noche y de día
   * conviene otra cosa.
   */
  atmosferaOscuro: Atmosfera;
  atmosferaClaro: Atmosfera;
};

const DEFAULT_PREFS: Preferencias = {
  editorFont: FUENTE_DEFECTO,
  editorSize: TAMANO_FUENTE_DEFECTO,
  previewFont: FUENTE_DEFECTO,
  previewSize: TAMANO_FUENTE_DEFECTO,
  previewTabs: true,
  graphContinuousSim: false,
  autoCloseBrackets: true,
  correctorOrtografico: true,
  diagnosticosEditor: true,
  showFileTitle: true,
  iconosEnPestanas: true,
  busquedaCampo: "ambos",
  busquedaArbol: false,
  busquedaExacta: false,
  tabWidth: 4,
  graphEdgeDirection: "animated",
  graphHoverGlow: 1,
  graphAtenuarLejos: true,
  graphColorGroups: [],
  graphExcludeRules: [],
  carpetaEsporas: CARPETA_ESPORAS_DEFECTO,
  carpetaInformes: CARPETA_INFORMES_DEFECTO,
  rutaBandeja: RUTA_BANDEJA_DEFECTO,
  formaComposicionSalud: "anillos",
  saludMostrarOcultas: false,
  atmosferaOscuro: ATMOSFERA_OSCURO_DEFECTO,
  atmosferaClaro: ATMOSFERA_CLARO_DEFECTO,
};

type PreferencesState = {
  tema: Tema;
  modoOscuro: boolean;
  prefs: Preferencias;

  hydrateFromUser: () => void;
  setTema: (tema: Tema) => void;
  toggleDark: () => void;
  setPref: <K extends keyof Preferencias>(key: K, value: Preferencias[K]) => void;
};

/** Aplica el estado actual al DOM: data-theme/data-dark y tipografía. */
function applyToDom(s: Pick<PreferencesState, "tema" | "modoOscuro" | "prefs">) {
  if (typeof document === "undefined") return;
  const html = document.documentElement;
  html.setAttribute("data-theme", s.tema); // HU-12 CA6
  if (s.modoOscuro) html.setAttribute("data-dark", "true"); // HU-12 CA7
  else html.removeAttribute("data-dark");
  // Un tema sin atmósferas (los de marca: Arrecife, `FUN-M-51`, y GSmart,
  // `FUN-M-52`) no lleva el atributo: así ninguna regla de atmosferas.css lo
  // alcanza. La atmósfera guardada sigue en las preferencias y vuelve al
  // cambiar de tema.
  const atmosfera = atmosferaEnUso(s.tema, s.modoOscuro, s.prefs);
  if (atmosfera) html.setAttribute("data-atmosfera", atmosfera);
  else html.removeAttribute("data-atmosfera");

  html.style.setProperty("--mic-editor-font-family", s.prefs.editorFont);
  html.style.setProperty("--mic-editor-font-size", `${s.prefs.editorSize}px`);
  html.style.setProperty("--mic-preview-font-family", s.prefs.previewFont);
  html.style.setProperty("--mic-preview-font-size", `${s.prefs.previewSize}px`);
  // Ancho de tabulación (FUN-S-02). Va como NÚMERO sin unidad para poder usarlo
  // en dos sitios que esperan cosas distintas: `tab-size`, que lleva un número
  // de columnas, y el `padding-left` de las listas, que se calcula multiplicando.
  html.style.setProperty("--mic-tab-width", String(anchoTabValido(s.prefs.tabWidth)));
}

/**
 * Persiste tema/modo/tipografía (HU-12 CA5, HU-14 CA5).
 *
 * **Diverge de web** (`FUN-L-24`): en desktop todo esto es del vault (decisión
 * D3), así que se guarda en `.mycelium/preferencias.json` a través de
 * `prefsVaultStore`, que ya difiere el guardado 400 ms. En web va a la cuenta
 * (por el backend). Esta función y `hydrateFromUser` son lo único que
 * cambia entre las dos ramas.
 */
function persistPrefs(get: () => PreferencesState) {
  const { tema, modoOscuro, prefs } = get();
  const vault = usePrefsVaultStore.getState();
  vault.set("tema", tema);
  vault.set("modoOscuro", modoOscuro);
  vault.set("preferencias", prefs);
}

export const usePreferencesStore = create<PreferencesState>((set, get) => ({
  tema: "bioluminiscencia",
  modoOscuro: true, // por defecto la estética oscura bioluminiscente (legacy)
  prefs: DEFAULT_PREFS,

  /**
   * Carga la apariencia guardada. En desktop sale de las preferencias **del
   * vault** ya cargadas por `prefsVaultStore` (ver `persistPrefs`); el nombre se
   * conserva por la forma compartida con web, donde sí sale del usuario.
   */
  hydrateFromUser() {
    const { tema, modoOscuro, preferencias } = usePrefsVaultStore.getState().prefs;
    const prefs: Preferencias = {
      ...DEFAULT_PREFS,
      ...sanearContraDefectos(preferencias, DEFAULT_PREFS),
    };
    set({ tema, modoOscuro, prefs });
    applyToDom({ tema, modoOscuro, prefs });
  },

  setTema(tema) {
    set({ tema });
    applyToDom({ ...get(), tema });
    persistPrefs(get);
  },

  toggleDark() {
    const modoOscuro = !get().modoOscuro;
    set({ modoOscuro });
    applyToDom({ ...get(), modoOscuro });
    persistPrefs(get);
  },

  setPref(key, value) {
    const prefs = { ...get().prefs, [key]: value };
    set({ prefs });
    applyToDom({ ...get(), prefs });
    persistPrefs(get);
  },
}));
