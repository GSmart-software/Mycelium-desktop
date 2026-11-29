import { create } from "zustand";
import { persist } from "zustand/middleware";

/**
 * La preferencia de las vistas previas de la conversación con Claude
 * (`FUN-XL-06`): las miniaturas de las imágenes y los PDF que Claude crea,
 * lee o menciona. Encendidas por defecto; se apagan desde el menú «⋯» de la
 * cabecera de la pestaña. Vale para todas las sesiones y todos los vaults.
 */
type Estado = {
  activas: boolean;
  alternar: () => void;
};

export const useVistasPreviasStore = create<Estado>()(
  persist(
    (set) => ({
      activas: true,
      alternar: () => set((s) => ({ activas: !s.activas })),
    }),
    {
      name: "mycelium-claude-vistas-previas",
      version: 1,
      partialize: (s) => ({ activas: s.activas }),
    },
  ),
);
