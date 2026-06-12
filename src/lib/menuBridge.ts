// Module-level bridge between the renderer and the native menu in main.
//
// Two directions:
//   * main → renderer: 'menu:open-image' / 'menu:open-segmentation' /
//     'menu:close-segmentation' / 'menu:close-image' / 'menu:close-pane' /
//     'menu:set-type' / pane splitting / 'menu:morphology' / 'menu:thresholding' /
//     'menu:mirror' / 'menu:match-to-first' /
//     'menu:toggle-sync' plus annotation commands. These are re-emitted on a local EventTarget so
//     multiple React components can subscribe without each touching
//     ipcRenderer directly.
//   * renderer → main: menu state for the *active* pane (hasImage /
//     hasSegmentation / downcastEnabled / canDowncast / annotation state) plus
//     app-global flags (canClosePane / canLink / synchronized). Each pane
//     reports its own slice via `reportPaneMenuState`; the App reports which
//     pane is active via `reportActivePane`. publish() then surfaces only the
//     active pane's state so pane-scoped menu items (Image ▸ Type, Close Image,
//     Annotations ▸ …) target the right pane.

import type { ActiveAnnotationTool } from '../types'
import type { SnapshotScale } from './viewSnapshot'

type PaneMenuState = {
  hasImage: boolean
  hasSegmentation: boolean
  downcastEnabled: boolean
  canDowncast: boolean
  annotationTool: ActiveAnnotationTool | null
  freehandMode: boolean
  hasRois: boolean
  hasSelectedRoi: boolean
  canCopyRoisToPanes: boolean
  canUndoRoiAction: boolean
  canCopySelectedRoiHistogram: boolean
  canCopyImageAnnotationHistograms: boolean
  canCopyAllAnnotationHistograms: boolean
  selectedRoiChannels: {
    channelIndex: number
    channelName: string
  }[]
  // One entry per channel in the active image — drives the native
  // Image ▸ Expand Histogram submenu (open a channel's histogram modal).
  imageChannels: {
    channelIndex: number
    channelName: string
  }[]
}

const paneStates = new Map<string, PaneMenuState>()
let activePaneId: string | null = null
let appCanClosePane = false
let appCanLink = false
let appSynchronized = false

type PublishedMenuState = {
  hasImage: boolean
  hasMultipleImages: boolean
  hasSegmentation: boolean
  downcastEnabled: boolean
  canDowncast: boolean
  annotationTool: ActiveAnnotationTool | null
  freehandMode: boolean
  hasRois: boolean
  hasSelectedRoi: boolean
  canCopyRoisToPanes: boolean
  canUndoRoiAction: boolean
  canCopySelectedRoiHistogram: boolean
  canCopyImageAnnotationHistograms: boolean
  canCopyAllAnnotationHistograms: boolean
  selectedRoiChannels: { channelIndex: number; channelName: string }[]
  imageChannels: { channelIndex: number; channelName: string }[]
  canClosePane: boolean
  canMirror: boolean
  canLink: boolean
  synchronized: boolean
}

// The last payload we shipped to main, kept so we can skip redundant sends.
let lastPublished: PublishedMenuState | null = null

function publishedStateEqual(a: PublishedMenuState, b: PublishedMenuState): boolean {
  return (
    a.hasImage === b.hasImage &&
    a.hasMultipleImages === b.hasMultipleImages &&
    a.hasSegmentation === b.hasSegmentation &&
    a.downcastEnabled === b.downcastEnabled &&
    a.canDowncast === b.canDowncast &&
    a.annotationTool === b.annotationTool &&
    a.freehandMode === b.freehandMode &&
    a.hasRois === b.hasRois &&
    a.hasSelectedRoi === b.hasSelectedRoi &&
    a.canCopyRoisToPanes === b.canCopyRoisToPanes &&
    a.canUndoRoiAction === b.canUndoRoiAction &&
    a.canCopySelectedRoiHistogram === b.canCopySelectedRoiHistogram &&
    a.canCopyImageAnnotationHistograms === b.canCopyImageAnnotationHistograms &&
    a.canCopyAllAnnotationHistograms === b.canCopyAllAnnotationHistograms &&
    a.canClosePane === b.canClosePane &&
    a.canMirror === b.canMirror &&
    a.canLink === b.canLink &&
    a.synchronized === b.synchronized &&
    a.selectedRoiChannels.length === b.selectedRoiChannels.length &&
    a.selectedRoiChannels.every(
      (ch, i) =>
        ch.channelIndex === b.selectedRoiChannels[i].channelIndex &&
        ch.channelName === b.selectedRoiChannels[i].channelName,
    ) &&
    a.imageChannels.length === b.imageChannels.length &&
    a.imageChannels.every(
      (ch, i) =>
        ch.channelIndex === b.imageChannels[i].channelIndex &&
        ch.channelName === b.imageChannels[i].channelName,
    )
  )
}

function publish() {
  const active = activePaneId ? paneStates.get(activePaneId) : undefined
  const next: PublishedMenuState = {
    hasImage: active?.hasImage ?? false,
    hasMultipleImages:
      Array.from(paneStates.values()).filter((state) => state.hasImage).length > 1,
    hasSegmentation: active?.hasSegmentation ?? false,
    downcastEnabled: active?.downcastEnabled ?? false,
    canDowncast: active?.canDowncast ?? false,
    annotationTool: active?.annotationTool ?? null,
    freehandMode: active?.freehandMode ?? false,
    hasRois: active?.hasRois ?? false,
    hasSelectedRoi: active?.hasSelectedRoi ?? false,
    canCopyRoisToPanes: active?.canCopyRoisToPanes ?? false,
    canUndoRoiAction: active?.canUndoRoiAction ?? false,
    canCopySelectedRoiHistogram: active?.canCopySelectedRoiHistogram ?? false,
    canCopyImageAnnotationHistograms:
      active?.canCopyImageAnnotationHistograms ?? false,
    canCopyAllAnnotationHistograms: Array.from(paneStates.values()).some(
      (state) => state.canCopyAllAnnotationHistograms,
    ),
    selectedRoiChannels: active?.selectedRoiChannels ?? [],
    imageChannels: active?.imageChannels ?? [],
    canClosePane: appCanClosePane,
    canMirror: active?.hasImage ?? false,
    canLink: appCanLink,
    synchronized: appSynchronized,
  }

  // Dragging a vertex re-runs the renderer's menu-state effect on every frame
  // with identical content (only array identities change). Skipping the IPC
  // when nothing actually changed stops main from rebuilding the native menu
  // each frame, which is what makes the macOS menubar blink during edits.
  if (lastPublished && publishedStateEqual(lastPublished, next)) return
  lastPublished = next
  window.ipcRenderer?.send('menu:state', next)
}

export function reportPaneMenuState(paneId: string, state: PaneMenuState) {
  paneStates.set(paneId, state)
  publish()
}

export function removePaneMenuState(paneId: string) {
  paneStates.delete(paneId)
  publish()
}

export function reportActivePane(id: string | null) {
  if (activePaneId === id) return
  activePaneId = id
  publish()
}

export function reportCanClosePane(value: boolean) {
  if (appCanClosePane === value) return
  appCanClosePane = value
  publish()
}

// Whether "Match to First" / "Synchronize Movement" apply: more than one pane
// and every pane has an image loaded. Mirrors the FAB visibility in App.
export function reportCanLink(value: boolean) {
  if (appCanLink === value) return
  appCanLink = value
  publish()
}

export function reportSynchronized(value: boolean) {
  if (appSynchronized === value) return
  appSynchronized = value
  publish()
}

// Local fan-out for the incoming menu:* IPC events. Using EventTarget keeps
// the typing tidy and lets us synthesize events in tests without faking
// ipcRenderer.
const target = new EventTarget()

const ipc = typeof window !== 'undefined' ? window.ipcRenderer : undefined
ipc?.on('menu:open-image', (_e: unknown, filePath: string) => {
  target.dispatchEvent(new CustomEvent('open-image', { detail: filePath }))
})
ipc?.on('menu:open-segmentation', (_e: unknown, filePath: string) => {
  target.dispatchEvent(new CustomEvent('open-segmentation', { detail: filePath }))
})
ipc?.on('menu:close-segmentation', () => {
  target.dispatchEvent(new Event('close-segmentation'))
})
ipc?.on('menu:close-image', () => {
  target.dispatchEvent(new Event('close-image'))
})
ipc?.on('menu:close-pane', () => {
  target.dispatchEvent(new Event('close-pane'))
})
ipc?.on(
  'menu:set-type',
  (
    _e: unknown,
    type: 'uint8' | 'uint16',
    scope: 'active' | 'all',
  ) => {
    target.dispatchEvent(
      new CustomEvent('set-type', { detail: { type, scope } }),
    )
  },
)
ipc?.on('menu:morphology', () => {
  target.dispatchEvent(new Event('morphology'))
})
ipc?.on('menu:thresholding', () => {
  target.dispatchEvent(new Event('thresholding'))
})
ipc?.on('menu:split-right', () => {
  target.dispatchEvent(new Event('split-right'))
})
ipc?.on('menu:split-below', () => {
  target.dispatchEvent(new Event('split-below'))
})
ipc?.on('menu:mirror', () => {
  target.dispatchEvent(new Event('mirror'))
})
ipc?.on('menu:match-to-first', () => {
  target.dispatchEvent(new Event('match-to-first'))
})
ipc?.on('menu:toggle-sync', () => {
  target.dispatchEvent(new Event('toggle-sync'))
})
ipc?.on('menu:set-freehand-mode', (_e: unknown, active: boolean) => {
  target.dispatchEvent(new CustomEvent('set-freehand-mode', { detail: active }))
})
ipc?.on('menu:set-annotation-tool', (_e: unknown, tool: ActiveAnnotationTool | null) => {
  target.dispatchEvent(new CustomEvent('set-annotation-tool', { detail: tool }))
})
ipc?.on('menu:undo-roi-action', () => {
  target.dispatchEvent(new Event('undo-roi-action'))
})
ipc?.on('menu:delete-selected-roi', () => {
  target.dispatchEvent(new Event('delete-selected-roi'))
})
ipc?.on('menu:clear-roi-selection', () => {
  target.dispatchEvent(new Event('clear-roi-selection'))
})
ipc?.on('menu:copy-selected-roi-histogram', () => {
  target.dispatchEvent(new Event('copy-selected-roi-histogram'))
})
ipc?.on('menu:copy-image-annotation-histograms', () => {
  target.dispatchEvent(new Event('copy-image-annotation-histograms'))
})
ipc?.on('menu:copy-all-annotation-histograms', () => {
  target.dispatchEvent(new Event('copy-all-annotation-histograms'))
})
ipc?.on('menu:open-selected-roi-channel-histogram', (_e: unknown, channelIndex: number) => {
  target.dispatchEvent(new CustomEvent('open-selected-roi-channel-histogram', { detail: channelIndex }))
})
ipc?.on('menu:open-channel-histogram', (_e: unknown, channelIndex: number) => {
  target.dispatchEvent(new CustomEvent('open-channel-histogram', { detail: channelIndex }))
})
ipc?.on('menu:copy-rois-to-panes', () => {
  target.dispatchEvent(new Event('copy-rois-to-panes'))
})
ipc?.on('menu:export-annotations', () => {
  target.dispatchEvent(new Event('export-annotations'))
})
ipc?.on('menu:export-view-options', (_e: unknown, scale: SnapshotScale) => {
  target.dispatchEvent(new CustomEvent('export-view-options', { detail: scale }))
})

export type MenuEventMap = {
  'open-image': string
  'open-segmentation': string
  'close-segmentation': void
  'close-image': void
  'close-pane': void
  'set-type': {
    type: 'uint8' | 'uint16'
    scope: 'active' | 'all'
  }
  'morphology': void
  'thresholding': void
  'split-right': void
  'split-below': void
  'mirror': void
  'match-to-first': void
  'toggle-sync': void
  'set-freehand-mode': boolean
  'set-annotation-tool': ActiveAnnotationTool | null
  'undo-roi-action': void
  'delete-selected-roi': void
  'clear-roi-selection': void
  'copy-selected-roi-histogram': void
  'copy-image-annotation-histograms': void
  'copy-all-annotation-histograms': void
  'open-selected-roi-channel-histogram': number
  'open-channel-histogram': number
  'copy-rois-to-panes': void
  'export-annotations': void
  'export-view-options': SnapshotScale
}

export function onMenuEvent<K extends keyof MenuEventMap>(
  name: K,
  handler: (detail: MenuEventMap[K]) => void,
): () => void {
  const listener = (e: Event) => {
    handler((e as CustomEvent).detail as MenuEventMap[K])
  }
  target.addEventListener(name, listener)
  return () => target.removeEventListener(name, listener)
}

// Turn an absolute filesystem path into a viv-file:// URL that the renderer
// can hand to Viv's URL-based loaders. The protocol handler in main streams
// from disk and honors Range requests, so GeoTIFF.js / loadOmeTiff only pull
// the bytes they need — same lazy behavior as a drag-dropped File and
// dramatically faster than reading the whole file across IPC.
export function pathToLocalUrl(filePath: string): string {
  // Encode the entire absolute path as a single opaque path segment under a
  // fixed host. We can't put the raw path after 'viv-file://' because
  // viv-file is a standard scheme — Chromium would treat the first segment
  // ('/Users/...' → 'Users') as the host and drop it. encodeURIComponent
  // turns the slashes into %2F so the whole path survives as one segment;
  // the main-side handler reverses it with decodeURIComponent.
  return 'viv-file://local/' + encodeURIComponent(filePath)
}

export function nameFromPath(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? 'unknown'
}
