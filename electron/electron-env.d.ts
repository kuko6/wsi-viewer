/// <reference types="vite-plugin-electron/electron-env" />

declare namespace NodeJS {
  interface ProcessEnv {
    /**
     * The built directory structure
     *
     * ```tree
     * ├─┬─┬ dist
     * │ │ └── index.html
     * │ │
     * │ ├─┬ dist-electron
     * │ │ ├── main.js
     * │ │ └── preload.js
     * │
     * ```
     */
    APP_ROOT: string
    /** /dist/ or /public/ */
    VITE_PUBLIC: string
  }
}

// The renderer-side surface exposed from preload.ts. The implementation
// allowlists channels and strips IpcRendererEvent before invoking listeners.
interface ExposedIpcRenderer {
  on<TArgs extends unknown[]>(
    channel: string,
    listener: (...args: TArgs) => void,
  ): () => void
  send(channel: string, ...args: unknown[]): void
  invoke<TResult = unknown>(
    channel: string,
    ...args: unknown[]
  ): Promise<TResult>
}

interface Window {
  ipcRenderer: ExposedIpcRenderer
}
