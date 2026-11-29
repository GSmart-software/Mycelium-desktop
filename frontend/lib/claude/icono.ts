import { createLucideIcon } from "lucide-react";

/**
 * El ícono del panel de Claude (`FUN-XL-06`): una burbuja de conversación con el
 * isotipo de Mycelium adentro —tres nodos unidos por hifas—. **No** es el
 * destello de Anthropic ni imita su marca (spec § 1, principio 11). Con la
 * grilla y el trazo de Lucide, para que conviva con los demás íconos de las
 * pestañas y el rail.
 */
export const IconoClaude = createLucideIcon("mycelium-claude", [
  ["path", { d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z", key: "burbuja" }],
  ["path", { d: "M8.6 11.3 11.4 8.1", key: "hifa-1" }],
  ["path", { d: "M15.4 10.9 12.6 8.1", key: "hifa-2" }],
  ["circle", { cx: "8", cy: "12.5", r: "1.3", key: "nodo-1" }],
  ["circle", { cx: "16", cy: "12", r: "1.3", key: "nodo-2" }],
  ["circle", { cx: "12", cy: "7", r: "1.3", key: "nodo-3" }],
]);
