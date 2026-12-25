import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/types'
import type { AgentEvent, WorldloomApi } from '@shared/types'

/**
 * Whitelisted bridge between the sandboxed renderer and the main process.
 * Only the methods of WorldloomApi are exposed; raw ipcRenderer is never handed out.
 */
const api: WorldloomApi = {
  app: {
    bootstrap: () => ipcRenderer.invoke(IPC.appBootstrap),
    updateSettings: (patch) => ipcRenderer.invoke(IPC.appUpdateSettings, patch),
    openExternal: (url) => ipcRenderer.invoke(IPC.appOpenExternal, url),
    revealPath: (root, targetPath) => ipcRenderer.invoke(IPC.appRevealPath, root, targetPath)
  },
  window: {
    minimize: () => ipcRenderer.send(IPC.windowMinimize),
    maximize: () => ipcRenderer.send(IPC.windowMaximize),
    unmaximize: () => ipcRenderer.send(IPC.windowUnmaximize),
    toggleMaximize: () => ipcRenderer.send(IPC.windowToggleMaximize),
    close: () => ipcRenderer.send(IPC.windowClose),
    setUnsaved: (dirty) => ipcRenderer.send(IPC.windowSetUnsaved, Boolean(dirty)),
    forceClose: () => ipcRenderer.send(IPC.windowForceClose),
    onCloseRequested: (listener) => {
      if (typeof listener !== 'function') {
        throw new TypeError('onCloseRequested 需要一个回调函数。')
      }
      // Never forward the IpcRendererEvent — only the fact that a close was requested.
      const handler = (): void => {
        try {
          listener()
        } catch (err) {
          console.error('[worldloom] window close listener failed:', err)
        }
      }
      ipcRenderer.on(IPC.windowCloseRequested, handler)
      return () => {
        ipcRenderer.removeListener(IPC.windowCloseRequested, handler)
      }
    },
    isMaximized: () => ipcRenderer.invoke(IPC.windowIsMaximized),
    getWindowState: () => ipcRenderer.invoke(IPC.windowGetState),
    onMaximizeChange: (listener) => {
      if (typeof listener !== 'function') {
        throw new TypeError('onMaximizeChange 需要一个回调函数。')
      }
      // Only the boolean state is forwarded — never the Electron IpcRendererEvent.
      const handler = (_event: Electron.IpcRendererEvent, maximized: boolean): void => {
        try {
          listener(Boolean(maximized))
        } catch (err) {
          console.error('[worldloom] window state listener failed:', err)
        }
      }
      ipcRenderer.on(IPC.windowMaximizeChanged, handler)
      return () => {
        ipcRenderer.removeListener(IPC.windowMaximizeChanged, handler)
      }
    }
  },
  workspace: {
    pickFolder: () => ipcRenderer.invoke(IPC.workspacePick),
    open: (root) => ipcRenderer.invoke(IPC.workspaceOpen, root),
    refresh: (root) => ipcRenderer.invoke(IPC.workspaceRefresh, root),
    createSample: () => ipcRenderer.invoke(IPC.workspaceSample)
  },
  files: {
    read: (root, filePath) => ipcRenderer.invoke(IPC.filesRead, root, filePath),
    write: (root, filePath, content, expectedMtime) =>
      ipcRenderer.invoke(IPC.filesWrite, root, filePath, content, expectedMtime),
    create: (input) => ipcRenderer.invoke(IPC.filesCreate, input),
    rename: (root, filePath, newName) => ipcRenderer.invoke(IPC.filesRename, root, filePath, newName),
    move: (root, filePath, targetDir) => ipcRenderer.invoke(IPC.filesMove, root, filePath, targetDir),
    remove: (root, filePath) => ipcRenderer.invoke(IPC.filesRemove, root, filePath),
    search: (root, query) => ipcRenderer.invoke(IPC.filesSearch, root, query)
  },
  sessions: {
    list: (root) => ipcRenderer.invoke(IPC.sessionsList, root),
    save: (root, session) => ipcRenderer.invoke(IPC.sessionsSave, root, session),
    remove: (root, id) => ipcRenderer.invoke(IPC.sessionsRemove, root, id)
  },
  agent: {
    chat: (input) => ipcRenderer.invoke(IPC.agentChat, input),
    abort: (requestId) => ipcRenderer.invoke(IPC.agentAbort, requestId),
    listModels: (patch) => ipcRenderer.invoke(IPC.agentModels, patch),
    testConnection: (patch) => ipcRenderer.invoke(IPC.agentTest, patch),
    onEvent: (listener) => {
      if (typeof listener !== 'function') {
        throw new TypeError('onEvent 需要一个回调函数。')
      }
      // Only the event payload (AgentEvent) is forwarded — never the Electron IpcRendererEvent.
      const handler = (_event: Electron.IpcRendererEvent, payload: AgentEvent): void => {
        try {
          listener(payload)
        } catch (err) {
          console.error('[worldloom] agent event listener failed:', err)
        }
      }
      ipcRenderer.on(IPC.agentEvent, handler)
      return () => {
        ipcRenderer.removeListener(IPC.agentEvent, handler)
      }
    }
  }
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('worldloom', api)
} else {
  // contextIsolation is forced on in main; this is only a defensive fallback for tests/tools.
  ;(globalThis as unknown as { worldloom?: WorldloomApi }).worldloom = api
}
