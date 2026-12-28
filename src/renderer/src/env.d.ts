/// <reference types="vite/client" />
import type { WorldloomApi } from '@shared/types'

declare global {
  interface Window {
    worldloom: WorldloomApi
    /** Present only when WORLDLOOM_E2E=1; used by Playwright fixtures with no OS path. */
    __worldloomTest?: {
      grantDroppedPaths(root: string, paths: string[]): Promise<import('@shared/types').DroppedFilesResult>
    }
  }
}

export {}
