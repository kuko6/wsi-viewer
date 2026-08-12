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

type LocalResourceRegistration =
  | {
      kind: 'file'
      id: string
      url: string
      name: string
    }
  | {
      kind: 'zarr'
      id: string
      url: string
      name: string
    }

type ImageDirectoryEntry = {
  kind: 'file' | 'zarr'
  id: string
  name: string
  relativePath: string
}

type ImageDirectoryListing = {
  id: string
  name: string
  entries: ImageDirectoryEntry[]
  truncated: boolean
}

type LocalOmeCompanionRegistration = {
  kind: 'ome-companion'
  id: string
  url: string
  name: string
}

interface LocalFileAccess {
  register(file: File): Promise<LocalResourceRegistration | null>
  registerOmeCompanion(
    parentId: string,
  ): Promise<LocalOmeCompanionRegistration>
  release(id: string): Promise<void>
}

interface ImageDirectoryAccess {
  pick(): Promise<ImageDirectoryListing | null>
  openEntry(
    directoryId: string,
    entryId: string,
  ): Promise<LocalResourceRegistration>
  close(directoryId: string): Promise<void>
}

interface Window {
  ipcRenderer: ExposedIpcRenderer
  localFileAccess?: LocalFileAccess
  imageDirectory?: ImageDirectoryAccess
}
