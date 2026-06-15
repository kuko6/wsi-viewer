import {
  AnnotationControls,
  type AnnotationControlsProps,
} from './controls/AnnotationControls'
import {
  ChannelControls,
  type ChannelControlsProps,
} from './controls/ChannelControls'
import {
  ImageDisplayControls,
  type ImageDisplayControlsProps,
} from './controls/ImageDisplayControls'
import {
  SegmentationControls,
  type SegmentationControlsProps,
} from './controls/SegmentationControls'

export type ControlsPanelProps = {
  display: ImageDisplayControlsProps
  channels: ChannelControlsProps
  annotations: AnnotationControlsProps
  segmentation: SegmentationControlsProps
  onHide: () => void
  onClose: () => void
}

export function ControlsPanel({
  display,
  channels,
  annotations,
  segmentation,
  onHide,
  onClose,
}: ControlsPanelProps) {
  return (
    <div className="controls">
      <button
        className="controls-close-image"
        onClick={onClose}
        title="Close image"
      >
        ×
      </button>
      <button
        className="controls-toggle controls-toggle-inside"
        onClick={onHide}
        title="Hide controls"
      >
        {'>'}
      </button>

      <ImageDisplayControls {...display} />
      <AnnotationControls {...annotations} />
      <SegmentationControls {...segmentation} />
      <ChannelControls {...channels} />
    </div>
  )
}
