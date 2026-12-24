/// <reference types="vite/client" />
import type { WorldloomApi } from '@shared/types'

declare global {
  interface Window {
    worldloom: WorldloomApi
  }
}

export {}
