import type { ImageSession } from './imageSession'

export type MinimalPaneState = {
  id: string
  session: ImageSession | null
  initialViewState: object | null
  loading: boolean
  error: string | null
  closing: boolean
}
