import type { LocalResourceRegistration } from '../lib/localResources'

type MinimalMenuHandlers = {
  openImage: (source: LocalResourceRegistration) => void
  closeImage: () => void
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
  return () => {
    offOpen()
    offClose()
  }
}

export function reportMinimalMenuState(hasImage: boolean) {
  window.ipcRenderer.send('menu:state', {
    surface: 'minimal',
    hasImage,
  })
}
