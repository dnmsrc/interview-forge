/// <reference types="vite/client" />
import 'vue'
import type { ForgeApi } from '@shared/api'

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const c: DefineComponent<any, any, any>
  export default c
}

declare global {
  interface Window {
    forge: ForgeApi
    forgeMeta: { platform: string; versions: Record<string, string> }
    /** 主进程推送事件（见 preload/index.ts）；返回取消订阅函数 */
    forgeEvents: {
      onCoachDelta(cb: (payload: import('@shared/api').CoachDeltaEvent) => void): () => void
      onWinState(cb: (payload: { open: boolean; fullscreen: boolean; maximized: boolean }) => void): () => void
      onDetachClosed(cb: (payload: { open: boolean; fullscreen: boolean; maximized: boolean }) => void): () => void
    }
  }
}

export {}
