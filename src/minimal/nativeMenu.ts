import type { LocalResourceRegistration } from '../lib/localResources'

type MinimalMenuHandlers = {
  openImages: (sources: LocalResourceRegistration[]) => void
  closeImage: () => void
  splitRight: () => void
  splitBelow: () => void
  mirror: () => void
  setAnchor: () => void
  matchToAnchor: () => void
  toggleSync: () => void
  closePane: () => void
}

export type MinimalMenuState = {
  hasImage: boolean
  canMirror: boolean
  canClosePane: boolean
  canLink: boolean
  synchronized: boolean
  activeIsAnchor: boolean
}

export function subscribeMinimalMenu(
  handlers: MinimalMenuHandlers,
): () => void {
  const ipcRenderer = window.ipcRenderer
  if (!ipcRenderer) return () => undefined

  const offOpen = ipcRenderer.on(
    'menu:open-image',
    (source: LocalResourceRegistration) => handlers.openImages([source]),
  )
  const offOpenImages = ipcRenderer.on(
    'menu:open-images',
    (sources: LocalResourceRegistration[]) => handlers.openImages(sources),
  )
  const offClose = ipcRenderer.on(
    'menu:close-image',
    () => handlers.closeImage(),
  )
  const offSplitRight = ipcRenderer.on(
    'menu:split-right',
    () => handlers.splitRight(),
  )
  const offSplitBelow = ipcRenderer.on(
    'menu:split-below',
    () => handlers.splitBelow(),
  )
  const offMirror = ipcRenderer.on(
    'menu:mirror',
    () => handlers.mirror(),
  )
  const offSetAnchor = ipcRenderer.on(
    'menu:set-sync-anchor',
    () => handlers.setAnchor(),
  )
  const offMatch = ipcRenderer.on(
    'menu:match-to-anchor',
    () => handlers.matchToAnchor(),
  )
  const offToggleSync = ipcRenderer.on(
    'menu:toggle-sync',
    () => handlers.toggleSync(),
  )
  const offClosePane = ipcRenderer.on(
    'menu:close-pane',
    () => handlers.closePane(),
  )
  return () => {
    offOpen()
    offOpenImages()
    offClose()
    offSplitRight()
    offSplitBelow()
    offMirror()
    offSetAnchor()
    offMatch()
    offToggleSync()
    offClosePane()
  }
}

export function reportMinimalMenuState(state: MinimalMenuState) {
  window.ipcRenderer?.send('menu:state', {
    surface: 'minimal',
    ...state,
  })
}
