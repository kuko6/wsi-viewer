import type { SegmentationSource } from './geojson'
import type { ImageSource } from './loaders'

// Image and matching GeoJSON must travel as one command. Keeping them in
// separate pane slots lets the segmentation effect observe the old image while
// an asynchronous replacement is still loading.
export type PendingImageLoad = {
  source: ImageSource
  segmentation?: SegmentationSource
}
