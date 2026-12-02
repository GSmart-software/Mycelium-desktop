/**
 * El contrato de `$.state` del adaptador del panel de Mycelium.
 *
 * `canal`: el canal de la sesión con Mycelium (`DEF-233`). Lo guarda la copia
 * del mod que canjeó el token de arranque, para que una recarga del mod en el
 * mismo proceso siga con el token de la sesión. `null` cuando la sesión terminó.
 */
export type CanalGuardado = { url: string; sesion: string; token: string } | null

declare module 'claude-code' {
  interface PluginState {
    'mycelium-panel': { canal: CanalGuardado }
  }
}
