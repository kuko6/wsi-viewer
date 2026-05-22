import { useMemo } from 'react'
import {
  ColorPaletteExtension,
  DetailView,
  DETAIL_VIEW_ID,
  VivViewer,
} from '@hms-dbmi/viv'

// Viv's high-level viewer components hardcode `useDevicePixels: true`, which
// makes deck.gl render at the device pixel ratio (2x on Retina) and quadruples
// texture VRAM. We drop one level to `VivViewer` so we can force it to false.
export function LowDprViewer(props: {
  loader: any[]
  contrastLimits: [number, number][]
  colors: [number, number, number][]
  channelsVisible: boolean[]
  selections: any[]
  height: number
  width: number
  initialViewState: any
  viewState: any | null
  onViewportLoad?: () => void
  onViewStateChange?: (args: { viewState: object }) => void
}) {
  const { height, width, initialViewState, viewState, onViewStateChange } = props
  const detailView = useMemo(
    () => new DetailView({ id: DETAIL_VIEW_ID, height, width }),
    [height, width],
  )
  const extensions = useMemo(() => [new ColorPaletteExtension()], [])
  const layerConfig = {
    loader: props.loader,
    contrastLimits: props.contrastLimits,
    colors: props.colors,
    channelsVisible: props.channelsVisible,
    selections: props.selections,
    onViewportLoad: props.onViewportLoad,
    extensions,
  }
  const effective = viewState ?? initialViewState
  return (
    <VivViewer
      layerProps={[layerConfig]}
      views={[detailView]}
      viewStates={[{ ...(effective as object), id: DETAIL_VIEW_ID }]}
      onViewStateChange={onViewStateChange}
      // @ts-expect-error VivViewer accepts useDevicePixels but isn't in its .d.ts
      useDevicePixels={false}
    />
  )
}
