import type { ImageSession } from './imageSession'
import type { PanZoomViewState } from './viewport'

export type PaneState = {
  id: string
  session: ImageSession | null
  initialViewState: PanZoomViewState | null
  loading: boolean
  // The file being opened, so its tab has a name before (or if) loading
  // fails; the session's fileName takes over once it is open.
  sourceName: string | null
  error: string | null
  closing: boolean
}

// A pane with nothing in it: no image, none on its way, no error to show.
// An empty split's own pane gives way to an image arriving in that split.
export function isEmptyPane(pane: PaneState): boolean {
  return !pane.session && !pane.loading && pane.error === null
}
