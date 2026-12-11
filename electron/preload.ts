import { ipcRenderer, contextBridge, webUtils } from 'electron'

// Keep these lists to what the renderer actually uses; every entry is
// surface the isolated renderer can reach in the main process.
const RECEIVE_CHANNELS = new Set([
  'menu:close-image',
  'menu:close-pane',
  'menu:match-to-anchor',
  'menu:mirror',
  'menu:next-tab',
  'menu:open-image',
  'menu:open-images',
  'menu:previous-tab',
  'menu:set-sync-anchor',
  'menu:split-below',
  'menu:split-right',
  'menu:toggle-float',
  'menu:toggle-maximize',
  'menu:toggle-sync',
  'smart-segmentation:status',
])

const SEND_CHANNELS = new Set([
  'menu:state',
])

const INVOKE_CHANNELS = new Set([
  'annotations:stream-abort',
  'annotations:stream-append',
  'annotations:stream-finish',
  'annotations:stream-start',
  'image:close-slide',
  'image:open-slide',
  'smart-segmentation:list-models',
  'smart-segmentation:release-working-memory',
  'smart-segmentation:segment',
])

function assertAllowed(channels: Set<string>, channel: string) {
  if (!channels.has(channel)) {
    throw new Error(`IPC channel is not exposed to the renderer: ${channel}`)
  }
}

contextBridge.exposeInMainWorld('ipcRenderer', {
  on(channel: string, listener: (...args: unknown[]) => void) {
    assertAllowed(RECEIVE_CHANNELS, channel)
    // Never expose IpcRendererEvent: it contains Electron internals that the
    // isolated renderer does not need. Return the exact-wrapper cleanup so
    // future subscribers can reliably detach without retaining the event.
    const subscription = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => {
      listener(...args)
    }
    ipcRenderer.on(channel, subscription)
    return () => ipcRenderer.removeListener(channel, subscription)
  },
  send(channel: string, ...args: unknown[]) {
    assertAllowed(SEND_CHANNELS, channel)
    ipcRenderer.send(channel, ...args)
  },
  invoke(channel: string, ...args: unknown[]) {
    assertAllowed(INVOKE_CHANNELS, channel)
    return ipcRenderer.invoke(channel, ...args)
  },
})

contextBridge.exposeInMainWorld('localFileAccess', {
  register(file: File) {
    // webUtils accepts only a real disk-backed File supplied by Chromium.
    // A renderer-created File has no path, so web content cannot turn an
    // arbitrary string into filesystem authority through this API.
    const filePath = webUtils.getPathForFile(file)
    if (!filePath) return null
    return ipcRenderer.invoke('local-resource:register-dropped', filePath)
  },
  registerOmeCompanion(parentId: string) {
    return ipcRenderer.invoke(
      'local-resource:register-ome-companion',
      parentId,
    )
  },
  release(id: string) {
    return ipcRenderer.invoke('local-resource:release', id)
  },
})
