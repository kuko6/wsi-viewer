// Module-level bridge between the renderer and the native menu in main.
//
// Two directions:
//   * main → renderer: 'menu:open-image' / 'menu:open-segmentation' /
//     'menu:close-segmentation' / 'menu:close-image' / 'menu:close-pane' /
//     'menu:set-type' / pane splitting / 'menu:morphology' / 'menu:thresholding' /
//     'menu:mirror' / 'menu:rotate' / 'menu:match-to-first' /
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
import type {
  LocalFileRegistration,
  LocalResourceRegistration,
} from './localResources'
import type { SnapshotScale } from './viewSnapshot'

type PaneMenuState = {
  hasImage: boolean
  hasSegmentation: boolean
  downcastEnabled: boolean
  canDowncast: boolean
  isEightBit: boolean
  annotationTool: ActiveAnnotationTool | null
  freehandMode: boolean
  hasAnnotations: boolean
  hasSelectedAnnotation: boolean
  canCopyAnnotationsToPanes: boolean
  canUndoAnnotationAction: boolean
  canCopySelectedAnnotationHistogram: boolean
  canCopyImageAnnotationHistograms: boolean
  canCopyAllAnnotationHistograms: boolean
  selectedAnnotationChannels: {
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
  isEightBit: boolean
  annotationTool: ActiveAnnotationTool | null
  freehandMode: boolean
  hasAnnotations: boolean
  hasSelectedAnnotation: boolean
  canCopyAnnotationsToPanes: boolean
  canUndoAnnotationAction: boolean
  canCopySelectedAnnotationHistogram: boolean
  canCopyImageAnnotationHistograms: boolean
  canCopyAllAnnotationHistograms: boolean
  selectedAnnotationChannels: { channelIndex: number; channelName: string }[]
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
    a.isEightBit === b.isEightBit &&
    a.annotationTool === b.annotationTool &&
    a.freehandMode === b.freehandMode &&
    a.hasAnnotations === b.hasAnnotations &&
    a.hasSelectedAnnotation === b.hasSelectedAnnotation &&
    a.canCopyAnnotationsToPanes === b.canCopyAnnotationsToPanes &&
    a.canUndoAnnotationAction === b.canUndoAnnotationAction &&
    a.canCopySelectedAnnotationHistogram === b.canCopySelectedAnnotationHistogram &&
    a.canCopyImageAnnotationHistograms === b.canCopyImageAnnotationHistograms &&
    a.canCopyAllAnnotationHistograms === b.canCopyAllAnnotationHistograms &&
    a.canClosePane === b.canClosePane &&
    a.canMirror === b.canMirror &&
    a.canLink === b.canLink &&
    a.synchronized === b.synchronized &&
    a.selectedAnnotationChannels.length === b.selectedAnnotationChannels.length &&
    a.selectedAnnotationChannels.every(
      (ch, i) =>
        ch.channelIndex === b.selectedAnnotationChannels[i].channelIndex &&
        ch.channelName === b.selectedAnnotationChannels[i].channelName,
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
    isEightBit: active?.isEightBit ?? false,
    annotationTool: active?.annotationTool ?? null,
    freehandMode: active?.freehandMode ?? false,
    hasAnnotations: active?.hasAnnotations ?? false,
    hasSelectedAnnotation: active?.hasSelectedAnnotation ?? false,
    canCopyAnnotationsToPanes: active?.canCopyAnnotationsToPanes ?? false,
    canUndoAnnotationAction: active?.canUndoAnnotationAction ?? false,
    canCopySelectedAnnotationHistogram: active?.canCopySelectedAnnotationHistogram ?? false,
    canCopyImageAnnotationHistograms:
      active?.canCopyImageAnnotationHistograms ?? false,
    canCopyAllAnnotationHistograms: Array.from(paneStates.values()).some(
      (state) => state.canCopyAllAnnotationHistograms,
    ),
    selectedAnnotationChannels: active?.selectedAnnotationChannels ?? [],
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
ipc?.on('menu:open-image', (source: LocalResourceRegistration) => {
  target.dispatchEvent(new CustomEvent('open-image', { detail: source }))
})
ipc?.on('menu:open-image-folder', () => {
  target.dispatchEvent(new Event('open-image-folder'))
})
ipc?.on('menu:open-segmentation', (source: LocalFileRegistration) => {
  target.dispatchEvent(new CustomEvent('open-segmentation', { detail: source }))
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
ipc?.on('menu:rotate', (degrees: -90 | 90) => {
  target.dispatchEvent(new CustomEvent('rotate', { detail: degrees }))
})
ipc?.on('menu:match-to-first', () => {
  target.dispatchEvent(new Event('match-to-first'))
})
ipc?.on('menu:toggle-sync', () => {
  target.dispatchEvent(new Event('toggle-sync'))
})
ipc?.on('menu:set-freehand-mode', (active: boolean) => {
  target.dispatchEvent(new CustomEvent('set-freehand-mode', { detail: active }))
})
ipc?.on('menu:set-annotation-tool', (tool: ActiveAnnotationTool | null) => {
  target.dispatchEvent(new CustomEvent('set-annotation-tool', { detail: tool }))
})
ipc?.on('menu:undo-annotation-action', () => {
  target.dispatchEvent(new Event('undo-annotation-action'))
})
ipc?.on('menu:delete-selected-annotation', () => {
  target.dispatchEvent(new Event('delete-selected-annotation'))
})
ipc?.on('menu:clear-annotation-selection', () => {
  target.dispatchEvent(new Event('clear-annotation-selection'))
})
ipc?.on('menu:copy-selected-annotation-histogram', () => {
  target.dispatchEvent(new Event('copy-selected-annotation-histogram'))
})
ipc?.on('menu:copy-image-annotation-histograms', () => {
  target.dispatchEvent(new Event('copy-image-annotation-histograms'))
})
ipc?.on('menu:copy-all-annotation-histograms', () => {
  target.dispatchEvent(new Event('copy-all-annotation-histograms'))
})
ipc?.on('menu:open-selected-annotation-channel-histogram', (channelIndex: number) => {
  target.dispatchEvent(new CustomEvent('open-selected-annotation-channel-histogram', { detail: channelIndex }))
})
ipc?.on('menu:open-channel-histogram', (channelIndex: number) => {
  target.dispatchEvent(new CustomEvent('open-channel-histogram', { detail: channelIndex }))
})
ipc?.on('menu:copy-annotations-to-panes', () => {
  target.dispatchEvent(new Event('copy-annotations-to-panes'))
})
ipc?.on('menu:export-annotations', () => {
  target.dispatchEvent(new Event('export-annotations'))
})
ipc?.on('menu:export-view-options', (scale: SnapshotScale) => {
  target.dispatchEvent(new CustomEvent('export-view-options', { detail: scale }))
})

export type MenuEventMap = {
  'open-image': LocalResourceRegistration
  'open-image-folder': void
  'open-segmentation': LocalFileRegistration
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
  'rotate': -90 | 90
  'match-to-first': void
  'toggle-sync': void
  'set-freehand-mode': boolean
  'set-annotation-tool': ActiveAnnotationTool | null
  'undo-annotation-action': void
  'delete-selected-annotation': void
  'clear-annotation-selection': void
  'copy-selected-annotation-histogram': void
  'copy-image-annotation-histograms': void
  'copy-all-annotation-histograms': void
  'open-selected-annotation-channel-histogram': number
  'open-channel-histogram': number
  'copy-annotations-to-panes': void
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
