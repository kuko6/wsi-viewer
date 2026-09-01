import { ipcRenderer, contextBridge, webUtils } from 'electron'

const RECEIVE_CHANNELS = new Set([
  'menu:clear-annotation-selection',
  'menu:close-image',
  'menu:close-pane',
  'menu:close-segmentation',
  'menu:copy-all-annotation-histograms',
  'menu:copy-image-annotation-histograms',
  'menu:copy-annotations-to-panes',
  'menu:copy-selected-annotation-histogram',
  'menu:delete-selected-annotation',
  'menu:export-annotations',
  'menu:export-view-options',
  'menu:match-to-first',
  'menu:match-to-anchor',
  'menu:mirror',
  'menu:rotate',
  'menu:morphology',
  'menu:open-channel-histogram',
  'menu:open-image',
  'menu:open-images',
  'menu:open-image-folder',
  'menu:open-segmentation',
  'menu:open-selected-annotation-channel-histogram',
  'menu:set-annotation-tool',
  'menu:set-freehand-mode',
  'menu:set-sync-anchor',
  'menu:set-type',
  'menu:split-below',
  'menu:split-right',
  'menu:thresholding',
  'menu:toggle-sync',
  'menu:undo-annotation-action',
  'smart-segmentation:status',
])

const SEND_CHANNELS = new Set([
  'image:pick-zarr',
  'menu:state',
])

const INVOKE_CHANNELS = new Set([
  'annotations:save',
  'annotations:stream-abort',
  'annotations:stream-append',
  'annotations:stream-finish',
  'annotations:stream-start',
  'image:close-slide',
  'image-directory:close',
  'image-directory:open-entry',
  'image-directory:pick',
  'image:open-slide',
  'smart-segmentation:download-model',
  'smart-segmentation:hardware',
  'smart-segmentation:import-model',
  'smart-segmentation:list-models',
  'smart-segmentation:remove-model',
  'smart-segmentation:release-working-memory',
  'smart-segmentation:segment',
  'snapshot:save',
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

contextBridge.exposeInMainWorld('imageDirectory', {
  pick() {
    return ipcRenderer.invoke('image-directory:pick')
  },
  openEntry(directoryId: string, entryId: string) {
    return ipcRenderer.invoke('image-directory:open-entry', directoryId, entryId)
  },
  close(directoryId: string) {
    return ipcRenderer.invoke('image-directory:close', directoryId)
  },
})
