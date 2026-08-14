import type { LocalResourceRegistration } from '../lib/localResources'

type MinimalMenuHandlers = {
  openImage: (source: LocalResourceRegistration) => void
  closeImage: () => void
  splitRight: () => void
  splitBelow: () => void
  mirror: () => void
  closePane: () => void
}

export type MinimalMenuState = {
  hasImage: boolean
  canMirror: boolean
  canClosePane: boolean
}

export function subscribeMinimalMenu(
  handlers: MinimalMenuHandlers,
): () => void {
  const offOpen = window.ipcRenderer.on(
    'menu:open-image',
    (source: LocalResourceRegistration) => handlers.openImage(source),
  )
  const offClose = window.ipcRenderer.on(
    'menu:close-image',
    () => handlers.closeImage(),
  )
  const offSplitRight = window.ipcRenderer.on(
    'menu:split-right',
    () => handlers.splitRight(),
  )
  const offSplitBelow = window.ipcRenderer.on(
    'menu:split-below',
    () => handlers.splitBelow(),
  )
  const offMirror = window.ipcRenderer.on(
    'menu:mirror',
    () => handlers.mirror(),
  )
  const offClosePane = window.ipcRenderer.on(
    'menu:close-pane',
    () => handlers.closePane(),
  )
  return () => {
    offOpen()
    offClose()
    offSplitRight()
    offSplitBelow()
    offMirror()
    offClosePane()
  }
}

export function reportMinimalMenuState(state: MinimalMenuState) {
  window.ipcRenderer.send('menu:state', {
    surface: 'minimal',
    ...state,
  })
}
