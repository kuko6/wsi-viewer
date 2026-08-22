import type { ImageSession } from './imageSession'
import type { PanZoomViewState } from './viewport'

export type MinimalPaneState = {
  id: string
  session: ImageSession | null
  initialViewState: PanZoomViewState | null
  loading: boolean
  error: string | null
  closing: boolean
}
