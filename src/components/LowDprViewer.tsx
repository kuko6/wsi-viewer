import { useMemo } from 'react'
import {
  ColorPaletteExtension,
  DetailView,
  DETAIL_VIEW_ID,
  VivViewer,
} from '@hms-dbmi/viv'
import { COORDINATE_SYSTEM, GeoJsonLayer } from 'deck.gl'
import type {
  LoadedSegmentation,
  PickedSegmentation,
  SegmentationColorMode,
  SegmentationFeature,
  SegmentationFillMode,
  SegmentationMode,
  SegmentationProperties,
} from '../types'
import {
  hitTestPolygon,
  makeSegmentationColorAccessor,
} from '../lib/geojson'

// Alpha used for the filled polygons in 'filled' mode. Lower than the outline
// alpha so the underlying image stays readable, but high enough that adjacent
// cells of the same class still look like one connected mass.
const FILL_ALPHA = 80

// Stand-out highlight color for the picked cell/nucleus. Bright yellow on a
// dark slide reads as "selection" without colliding with the typical
// red/green/blue IF stains.
const HIGHLIGHT_RGB: [number, number, number] = [255, 235, 0]
const HIGHLIGHT_LINE_ALPHA = 255
const HIGHLIGHT_FILL_ALPHA = 90
const HIGHLIGHT_LINE_WIDTH = 2.5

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
  segmentation: LoadedSegmentation | null
  segmentationVisible: boolean
  segmentationMode: SegmentationMode
  segmentationColorMode: SegmentationColorMode
  segmentationSingleColor: [number, number, number]
  segmentationClassOverrides: Record<string, [number, number, number]>
  segmentationFillMode: SegmentationFillMode
  segmentationOpacity: number
  pickedSegmentation: PickedSegmentation | null
  onViewportLoad?: () => void
  onViewStateChange?: (args: { viewState: object }) => void
  onPickFeature?: (picked: PickedSegmentation | null) => void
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
    // Viv's image layer defaults to pickable: true. With pickingRadius > 0,
    // deck.gl returns the *closest* pickable pixel — and the image covers
    // every pixel, so it'd always win over 1px segmentation strokes nearby.
    // We don't use pixel inspection on the image, so turn picking off.
    pickable: false,
  }
  // Both layers stay mounted across mode/visibility toggles — flipping
  // `visible` is essentially free, while changing `data` re-uploads
  // positions/triangles to the GPU and re-runs every per-feature accessor.
  // The data is binary (Float32 positions, polygon indices, pre-computed
  // triangles from `geojsonToBinary`) so deck.gl skips JSON normalization and
  // earcut entirely. `pickable: false` drops the separate picking render pass.
  // Fills are off — translucent polygon overdraw was the GPU bottleneck when
  // zoomed out across all cells; outlines alone convey shape just fine.
  const segmentationLayers = useMemo(() => {
    const seg = props.segmentation
    if (!seg) return []
    const showCell = props.segmentationVisible && props.segmentationMode !== 'nucleus'
    const showNucleus =
      props.segmentationVisible &&
      props.segmentationMode !== 'cell' &&
      seg.nucleusBinary !== null
    // Two accessors with identical color logic but different alpha: the line
    // accessor is fully opaque so outlines stay crisp, the fill accessor is
    // translucent so the image underneath stays readable in 'filled' mode.
    const colorMode = props.segmentationColorMode
    const getLineColor = makeSegmentationColorAccessor(
      colorMode,
      props.segmentationSingleColor,
      props.segmentationClassOverrides,
      255,
    )
    const getFillColor = makeSegmentationColorAccessor(
      colorMode,
      props.segmentationSingleColor,
      props.segmentationClassOverrides,
      FILL_ALPHA,
    )
    const filled = props.segmentationFillMode === 'filled'
    // Stringified inputs feed `updateTriggers` so deck.gl rebuilds the color
    // attribute whenever the user tweaks the override map or single color.
    const overridesTrigger = JSON.stringify(props.segmentationClassOverrides)
    const singleColorTrigger = props.segmentationSingleColor.join(',')
    const colorTrigger = `${colorMode}|${singleColorTrigger}|${overridesTrigger}`
    // Picking is handled in JS via a deck-level onClick + point-in-polygon hit
    // test (see `onDeckClick` below) so clicks inside a cell — not just on its
    // 1px outline — register. The layers themselves don't need `pickable`.
    const layers: GeoJsonLayer<SegmentationProperties>[] = []
    layers.push(
      new GeoJsonLayer<SegmentationProperties>({
        id: `geojson-segmentation-cell-#${DETAIL_VIEW_ID}#`,
        data: seg.cellBinary as never,
        visible: showCell,
        coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
        pickable: false,
        stroked: true,
        filled,
        lineWidthUnits: 'pixels',
        lineWidthMinPixels: 1,
        getLineWidth: 1,
        getLineColor: getLineColor as never,
        getFillColor: getFillColor as never,
        opacity: props.segmentationOpacity,
        updateTriggers: {
          getLineColor: colorTrigger,
          getFillColor: colorTrigger,
        },
        parameters: {
          depthCompare: 'always',
          depthWriteEnabled: false,
        },
      }),
    )
    if (seg.nucleusBinary) {
      layers.push(
        new GeoJsonLayer<SegmentationProperties>({
          id: `geojson-segmentation-nucleus-#${DETAIL_VIEW_ID}#`,
          data: seg.nucleusBinary as never,
          visible: showNucleus,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          stroked: true,
          filled,
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 1,
          getLineWidth: 1,
          getLineColor: getLineColor as never,
          getFillColor: getFillColor as never,
          opacity: props.segmentationOpacity,
          updateTriggers: {
            getLineColor: colorTrigger,
            getFillColor: colorTrigger,
          },
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    // Highlight overlay for the picked cell/nucleus — drawn last so it sits on
    // top of the main outlines. We pick which shape(s) to highlight from the
    // *current* segmentation mode, not from what was originally clicked, so a
    // mode switch after clicking still highlights the corresponding feature.
    const picked = props.pickedSegmentation
    if (picked && props.segmentationVisible) {
      const highlightFeatures: SegmentationFeature[] = []
      if (showCell) {
        const cf = seg.data.features[picked.cellIndex] as SegmentationFeature | undefined
        if (cf) highlightFeatures.push(cf)
      }
      if (showNucleus && picked.nucleusIndex !== null && seg.nucleusFeatures) {
        const nf = seg.nucleusFeatures[picked.nucleusIndex]
        if (nf) highlightFeatures.push(nf)
      }
      if (highlightFeatures.length > 0) {
        layers.push(
          new GeoJsonLayer<SegmentationProperties>({
            id: `geojson-segmentation-highlight-#${DETAIL_VIEW_ID}#`,
            data: highlightFeatures as never,
            coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
            pickable: false,
            stroked: true,
            filled: true,
            lineWidthUnits: 'pixels',
            lineWidthMinPixels: HIGHLIGHT_LINE_WIDTH,
            getLineWidth: HIGHLIGHT_LINE_WIDTH,
            getLineColor: [...HIGHLIGHT_RGB, HIGHLIGHT_LINE_ALPHA] as never,
            getFillColor: [...HIGHLIGHT_RGB, HIGHLIGHT_FILL_ALPHA] as never,
            parameters: {
              depthCompare: 'always',
              depthWriteEnabled: false,
            },
          }),
        )
      }
    }
    return layers
  }, [
    props.segmentation,
    props.segmentationMode,
    props.segmentationVisible,
    props.segmentationColorMode,
    props.segmentationSingleColor,
    props.segmentationClassOverrides,
    props.segmentationFillMode,
    props.segmentationOpacity,
    props.pickedSegmentation,
  ])

  // deck.gl populates `info.coordinate` by unprojecting the click position
  // through the active viewport, regardless of what (if anything) was picked.
  // We use that world-space coordinate to do a JS point-in-polygon hit-test
  // against the precomputed bbox/ring index, so clicks anywhere inside the
  // polygon area count — not just on the visible 1px stroke.
  const onDeckClick = useMemo(() => {
    const seg = props.segmentation
    const onPickFeature = props.onPickFeature
    if (!seg || !onPickFeature || !props.segmentationVisible) return undefined
    const mode = props.segmentationMode
    return (info: { coordinate?: number[] | null }) => {
      const c = info.coordinate
      if (!c) return
      const x = c[0]
      const y = c[1]
      // Prefer nucleus when it's visible — it sits inside the cell, so a click
      // inside both should resolve to the smaller/inner shape. We resolve the
      // corresponding cell index via `nucleusToCellIdx` so a later mode switch
      // can re-target the highlight.
      if (mode !== 'cell' && seg.nucleusBinary && seg.nucleusHitIndex && seg.nucleusToCellIdx) {
        const nIdx = hitTestPolygon(x, y, seg.nucleusBinary, seg.nucleusHitIndex)
        if (nIdx >= 0) {
          const properties =
            (seg.nucleusBinary.polygons?.properties?.[nIdx] ?? {}) as SegmentationProperties
          onPickFeature({
            source: 'nucleus',
            cellIndex: seg.nucleusToCellIdx[nIdx],
            nucleusIndex: nIdx,
            properties,
          })
          return
        }
      }
      if (mode !== 'nucleus') {
        const cIdx = hitTestPolygon(x, y, seg.cellBinary, seg.cellHitIndex)
        if (cIdx >= 0) {
          const properties =
            (seg.cellBinary.polygons?.properties?.[cIdx] ?? {}) as SegmentationProperties
          const nIdx = seg.cellToNucleusIdx ? seg.cellToNucleusIdx[cIdx] : -1
          onPickFeature({
            source: 'cell',
            cellIndex: cIdx,
            nucleusIndex: nIdx >= 0 ? nIdx : null,
            properties,
          })
          return
        }
      }
      // Click landed on empty canvas — clear the current pick.
      onPickFeature(null)
    }
  }, [
    props.segmentation,
    props.segmentationMode,
    props.segmentationVisible,
    props.onPickFeature,
  ])
  const effective = viewState ?? initialViewState
  return (
    <VivViewer
      layerProps={[layerConfig]}
      views={[detailView]}
      viewStates={[{ ...(effective as object), id: DETAIL_VIEW_ID }]}
      onViewStateChange={onViewStateChange}
      deckProps={{
        layers: segmentationLayers,
        onClick: onDeckClick,
      }}
      // @ts-expect-error VivViewer accepts useDevicePixels but isn't in its .d.ts
      useDevicePixels={false}
    />
  )
}
