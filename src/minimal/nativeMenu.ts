import type { LocalResourceRegistration } from '../lib/localResources'

type MinimalMenuHandlers = {
  openImages: (sources: LocalResourceRegistration[]) => void
  closeImage: () => void
  nextTab: () => void
  previousTab: () => void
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
  canCloseTab: boolean
  canSwitchTabs: boolean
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
    a.canCloseTab === b.canCloseTab &&
    a.canSwitchTabs === b.canSwitchTabs &&
    a.canMirror === b.canMirror &&
    a.canClosePane === b.canClosePane &&
    a.canLink === b.canLink &&
    a.synchronized === b.synchronized &&
    a.activeIsAnchor === b.activeIsAnchor
  )
}

const MENU_EVENTS = [
  'menu:open-image',
  'menu:open-images',
  'menu:close-image',
  'menu:next-tab',
  'menu:previous-tab',
  'menu:split-right',
  'menu:split-below',
  'menu:mirror',
  'menu:set-sync-anchor',
  'menu:match-to-anchor',
  'menu:toggle-sync',
  'menu:close-pane',
] as const

const MENU_EVENT_HANDLERS: Record<
  (typeof MENU_EVENTS)[number],
  (handlers: MinimalMenuHandlers, payload: unknown) => void
> = {
  'menu:open-image': (h, source) =>
    h.openImages([source as LocalResourceRegistration]),
  'menu:open-images': (h, sources) =>
    h.openImages(sources as LocalResourceRegistration[]),
  'menu:close-image': (h) => h.closeImage(),
  'menu:next-tab': (h) => h.nextTab(),
  'menu:previous-tab': (h) => h.previousTab(),
  'menu:split-right': (h) => h.splitRight(),
  'menu:split-below': (h) => h.splitBelow(),
  'menu:mirror': (h) => h.mirror(),
  'menu:set-sync-anchor': (h) => h.setAnchor(),
  'menu:match-to-anchor': (h) => h.matchToAnchor(),
  'menu:toggle-sync': (h) => h.toggleSync(),
  'menu:close-pane': (h) => h.closePane(),
}

export function subscribeMinimalMenu(
  handlers: MinimalMenuHandlers,
): () => void {
  const ipcRenderer = window.ipcRenderer
  if (!ipcRenderer) return () => undefined

  // Menu clicks arrive as one IPC event per action; map each channel onto its
  // handler key so adding an item is one row here, not two copy-pasted calls.
  const offs = MENU_EVENTS.map((event) =>
    ipcRenderer.on(event, (payload) =>
      MENU_EVENT_HANDLERS[event](handlers, payload),
    ),
  )
  return () => offs.forEach((off) => off())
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
  ipcRenderer.send('menu:state', state)
}
