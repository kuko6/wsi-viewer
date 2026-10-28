import type { ImageSession } from './imageSession'
import type { PanZoomViewState } from './viewport'

export type MinimalPaneState = {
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
