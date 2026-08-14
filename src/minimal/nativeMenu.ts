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

let lastReportedMenuState: MinimalMenuState | null = null

function minimalMenuStatesEqual(
  a: MinimalMenuState,
  b: MinimalMenuState,
): boolean {
  return (
    a.hasImage === b.hasImage &&
    a.canMirror === b.canMirror &&
    a.canClosePane === b.canClosePane &&
    a.canLink === b.canLink &&
    a.synchronized === b.synchronized &&
    a.activeIsAnchor === b.activeIsAnchor
  )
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
  const ipcRenderer = window.ipcRenderer
  if (!ipcRenderer) return
  // React can re-run the reporting effect with a fresh object whose content
  // has not changed. Avoid making main rebuild the native menu in that case;
  // this becomes especially important once frequently-changing pane tools are
  // added to the minimal workspace.
  if (
    lastReportedMenuState &&
    minimalMenuStatesEqual(lastReportedMenuState, state)
  ) {
    return
  }
  lastReportedMenuState = { ...state }
  ipcRenderer.send('menu:state', {
    surface: 'minimal',
    ...state,
  })
}
