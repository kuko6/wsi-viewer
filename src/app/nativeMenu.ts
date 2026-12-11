import type { LocalResourceRegistration } from '../lib/localResources'
import type { PaneCommandState } from './model/paneCommands'

type MenuHandlers = {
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
  toggleMaximized: () => void
  toggleFloating: () => void
  closePane: () => void
}

// The focused pane's commands (model/paneCommands.ts, which the pane menus
// read too) plus its split's tab commands. electron/main.ts rebuilds the
// menu from it (RendererMenuState there).
export type MenuState = PaneCommandState & {
  // The active tab can close: it has an image, or it is one of several tabs.
  canCloseTab: boolean
  // The active split has more than one tab.
  canSwitchTabs: boolean
}

let lastReportedMenuState: MenuState | null = null

// Every field is a flag, so field by field is all equality needs.
function menuStatesEqual(a: MenuState, b: MenuState): boolean {
  return (Object.keys(a) as (keyof MenuState)[]).every(
    (key) => a[key] === b[key],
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
  'menu:toggle-maximize',
  'menu:toggle-float',
  'menu:close-pane',
] as const

const MENU_EVENT_HANDLERS: Record<
  (typeof MENU_EVENTS)[number],
  (handlers: MenuHandlers, payload: unknown) => void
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
  'menu:toggle-maximize': (h) => h.toggleMaximized(),
  'menu:toggle-float': (h) => h.toggleFloating(),
  'menu:close-pane': (h) => h.closePane(),
}

export function subscribeNativeMenu(
  handlers: MenuHandlers,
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

export function reportMenuState(state: MenuState) {
  const ipcRenderer = window.ipcRenderer
  if (!ipcRenderer) return
  // React can re-run the reporting effect with a fresh object whose content
  // has not changed. Avoid making main rebuild the native menu in that case;
  // this becomes especially important once frequently-changing pane tools are
  // added to the workspace.
  if (
    lastReportedMenuState &&
    menuStatesEqual(lastReportedMenuState, state)
  ) {
    return
  }
  lastReportedMenuState = { ...state }
  ipcRenderer.send('menu:state', state)
}
