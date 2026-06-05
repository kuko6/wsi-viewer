import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ColorPaletteExtension,
  DetailView,
  DETAIL_VIEW_ID,
  VivViewer,
} from '@hms-dbmi/viv'
import {
  COORDINATE_SYSTEM,
  GeoJsonLayer,
  OrthographicView,
  PathLayer,
  ScatterplotLayer,
} from 'deck.gl'
import type { Layer } from 'deck.gl'
import type {
  AnnotationPoint,
  FreehandRoiAnnotation,
  LoadedSegmentation,
  PickedSegmentation,
  SegmentationColorMode,
  SegmentationFeature,
  SegmentationFillMode,
  SegmentationMode,
  SegmentationProperties,
} from '../types'
import {
  buildSegmentationColorBuffer,
  hitTestPolygon,
  makeSegmentationColorAccessor,
} from '../lib/geojson'
import { isPointInAnnotationPolygon } from '../lib/roiQuantification'

// Alpha used for the filled polygons in 'filled' mode. Lower than the outline
// alpha so the underlying image stays readable, but high enough that adjacent
// cells of the same class still look like one connected mass.
const FILL_ALPHA = 80

// When the on-screen size of a typical cell drops below this, the polygon
// outline is just sub-pixel noise and rendering all of them gets expensive.
// Below the threshold we switch to a `ScatterplotLayer` of centroids: one
// colored dot per cell. Above it, the full GeoJsonLayer renders as today.
const LOD_PIXEL_THRESHOLD = 4

// Milliseconds after the last view-state change before segmentation comes
// back. Long enough to cover trackpad inertia on a panning gesture; short
// enough that the layer feels "stuck to" the image when you stop moving.
const INTERACTION_SETTLE_MS = 150
const LOD_DOT_RADIUS_PX = 2
const IMAGE_TILE_CACHE_SIZE = 64

// Stand-out highlight color for the picked cell/nucleus. Bright yellow on a
// dark slide reads as "selection" without colliding with the typical
// red/green/blue IF stains.
const HIGHLIGHT_RGB: [number, number, number] = [255, 235, 0]
const HIGHLIGHT_LINE_ALPHA = 255
const HIGHLIGHT_FILL_ALPHA = 90
const HIGHLIGHT_LINE_WIDTH = 2.5
const ROI_LINE_ALPHA = 230
const ROI_FILL_ALPHA = 45
const ROI_SELECTED_FILL_ALPHA = 70
const ROI_DRAFT_COLOR: [number, number, number, number] = [255, 255, 255, 230]

type RoiFeature = {
  type: 'Feature'
  geometry: {
    type: 'Polygon'
    coordinates: AnnotationPoint[][]
  }
  properties: {
    id: string
    color: [number, number, number]
    selected: boolean
  }
}

class AnnotatableDetailView extends DetailView {
  freehandMode: boolean

  constructor(args: { id: string; height: number; width: number; freehandMode: boolean }) {
    const { freehandMode, ...viewArgs } = args
    super(viewArgs)
    this.freehandMode = freehandMode
  }

  getDeckGlView() {
    return new OrthographicView({
      controller: this.freehandMode
        ? {
            dragPan: false,
            dragRotate: false,
            scrollZoom: true,
            doubleClickZoom: true,
            touchZoom: true,
            touchRotate: false,
            keyboard: true,
          }
        : true,
      id: this.id,
      height: this.height,
      width: this.width,
      x: this.x,
      y: this.y,
    })
  }
}

// Stand-in loader used whenever the pane is image-less. Satisfies Viv's
// expectations (loader[0].shape/labels/dtype/tileSize) so VivViewer can stay
// mounted across image close — keeping the same Deck instance avoids the
// luma.gl 9.x WebGLDevice resize-listener leak that triggers on full teardown.
// With `selections=[]` (which Pane already sets when there's no image),
// MultiscaleImageLayer's getTileData short-circuits to `null` before ever
// touching loader[0].getTile, so the placeholder never has to produce data.
const BLANK_LOADER: any[] = [
  {
    shape: [1, 1, 1, 1, 1],
    labels: ['t', 'c', 'z', 'y', 'x'],
    dtype: 'Uint8',
    tileSize: 256,
    meta: { photometricInterpretation: 0 },
    getTile: async () => ({ data: new Uint8Array(0), width: 0, height: 0 }),
    getRaster: async () => ({ data: new Uint8Array(0), width: 0, height: 0 }),
  },
]

const BLANK_VIEW_STATE = { target: [0, 0, 0], zoom: 0 }

// Viv's high-level viewer components hardcode `useDevicePixels: true`, which
// makes deck.gl render at the device pixel ratio (2x on Retina) and quadruples
// texture VRAM. We drop one level to `VivViewer` so we can force it to false.
export function LowDprViewer(props: {
  loader: any[] | null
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
  rois: FreehandRoiAnnotation[]
  selectedRoiId: string | null
  freehandMode: boolean
  onViewportLoad?: () => void
  onViewStateChange?: (args: { viewState: object }) => void
  onPickFeature?: (picked: PickedSegmentation | null) => void
  onCreateRoi?: (points: AnnotationPoint[]) => void
  onSelectRoi?: (id: string | null) => void
}) {
  const {
    height,
    width,
    initialViewState,
    viewState,
    onViewStateChange,
    freehandMode,
    loader,
    onCreateRoi,
  } = props
  const detailView = useMemo(
    () =>
      new AnnotatableDetailView({
        id: DETAIL_VIEW_ID,
        height,
        width,
        freehandMode,
      }),
    [height, width, freehandMode],
  )
  const extensions = useMemo(() => [new ColorPaletteExtension()], [])

  // Segmentation layers are the most expensive thing in the scene at moderate
  // zoom. While the user is actively panning/zooming we swap polygons for the
  // cheap dot layer and bring polygons back ~150 ms after the last view-state
  // event. React's "same value" bailout keeps the rerender count low — two
  // per gesture in steady state.
  const [isInteracting, setIsInteracting] = useState(false)
  const settleTimer = useRef<number | null>(null)
  const startSettle = useCallback(() => {
    setIsInteracting(true)
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current)
    settleTimer.current = window.setTimeout(() => {
      setIsInteracting(false)
      settleTimer.current = null
    }, INTERACTION_SETTLE_MS)
  }, [])
  useEffect(() => {
    return () => {
      if (settleTimer.current !== null) {
        window.clearTimeout(settleTimer.current)
        settleTimer.current = null
      }
    }
  }, [])
  const handleViewStateChange = useCallback(
    (args: { viewState: object }) => {
      startSettle()
      onViewStateChange?.(args)
    },
    [onViewStateChange, startSettle],
  )
  // When the parent syncs viewState from a different pane the deck.gl
  // callback above doesn't fire here — the view just gets pushed in via the
  // `viewState` prop. Treat any change to that prop as an interaction too, so
  // the segmentation drops to dots while the sync'd pane is being driven.
  // The first render is skipped to avoid a 150 ms blink on mount.
  const initialViewStateRef = useRef(true)
  useEffect(() => {
    if (initialViewStateRef.current) {
      initialViewStateRef.current = false
      return
    }
    startSettle()
  }, [viewState, startSettle])

  const [draftPoints, setDraftPoints] = useState<AnnotationPoint[]>([])
  const draftRef = useRef<AnnotationPoint[]>([])
  const drawingRef = useRef(false)

  useEffect(() => {
    if (!freehandMode || !loader) {
      drawingRef.current = false
      draftRef.current = []
      setDraftPoints([])
    }
  }, [freehandMode, loader])

  const appendDraftPoint = useCallback((coordinate?: number[] | null) => {
    if (!coordinate || !Number.isFinite(coordinate[0]) || !Number.isFinite(coordinate[1])) {
      return
    }
    const point: AnnotationPoint = [coordinate[0], coordinate[1]]
    const prev = draftRef.current[draftRef.current.length - 1]
    if (prev && Math.hypot(point[0] - prev[0], point[1] - prev[1]) < 0.5) {
      return
    }
    const next = [...draftRef.current, point]
    draftRef.current = next
    setDraftPoints(next)
  }, [])

  const handleFreehandDragStart = useCallback(
    (info: { coordinate?: number[] | null }, event: { srcEvent?: Event }) => {
      if (!freehandMode || !loader) return
      event.srcEvent?.preventDefault()
      drawingRef.current = true
      draftRef.current = []
      setDraftPoints([])
      appendDraftPoint(info.coordinate)
    },
    [appendDraftPoint, freehandMode, loader],
  )

  const handleFreehandDrag = useCallback(
    (info: { coordinate?: number[] | null }, event: { srcEvent?: Event }) => {
      if (!drawingRef.current || !freehandMode) return
      event.srcEvent?.preventDefault()
      appendDraftPoint(info.coordinate)
    },
    [appendDraftPoint, freehandMode],
  )

  const handleFreehandDragEnd = useCallback(
    (info: { coordinate?: number[] | null }, event: { srcEvent?: Event }) => {
      if (!drawingRef.current) return
      event.srcEvent?.preventDefault()
      appendDraftPoint(info.coordinate)
      drawingRef.current = false
      const completed = draftRef.current
      draftRef.current = []
      setDraftPoints([])
      if (completed.length >= 3) onCreateRoi?.(completed)
    },
    [appendDraftPoint, onCreateRoi],
  )
  const layerConfig = {
    loader: props.loader ?? BLANK_LOADER,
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
    maxCacheSize: IMAGE_TILE_CACHE_SIZE,
  }
  // Reading just `zoom` (a number) instead of `viewState` itself keeps the
  // memoized LOD decision and color buffers stable across pan events — viewer
  // panning emits a new viewState object on every mousemove, but `zoom` only
  // actually changes on scroll/pinch.
  const zoom = (viewState ?? initialViewState)?.zoom ?? 0

  // `useDots` is a boolean, so even continuous zoom gestures only re-trigger
  // the layer-rebuilding useMemo when the zoom actually crosses the threshold.
  const useDots = useMemo(() => {
    const seg = props.segmentation
    if (!seg || seg.avgCellSize <= 0) return false
    const px = seg.avgCellSize * Math.pow(2, zoom)
    return px > 0 && px < LOD_PIXEL_THRESHOLD
  }, [props.segmentation, zoom])

  // Packed RGBA buffers for the low-zoom dot rendering. Built once per
  // segmentation load and rebuilt only when the color mode / single color /
  // override map changes — so a zoom that crosses the LOD threshold doesn't
  // pay the O(N) accessor walk.
  const cellColorBuf = useMemo(() => {
    const seg = props.segmentation
    if (!seg) return null
    return buildSegmentationColorBuffer(
      seg.data.features as SegmentationFeature[],
      seg.cellBinary,
      props.segmentationColorMode,
      props.segmentationSingleColor,
      props.segmentationClassOverrides,
    )
  }, [
    props.segmentation,
    props.segmentationColorMode,
    props.segmentationSingleColor,
    props.segmentationClassOverrides,
  ])
  const nucleusColorBuf = useMemo(() => {
    const seg = props.segmentation
    if (!seg || !seg.nucleusFeatures || !seg.nucleusBinary) return null
    // Pass `nucleusToCellIdx` so 'unique' mode seeds each nucleus dot from its
    // parent cell's index — otherwise the nucleus picks up its own position
    // in the (filtered) nucleus array and ends up a different color than the
    // surrounding cell.
    return buildSegmentationColorBuffer(
      seg.nucleusFeatures,
      seg.nucleusBinary,
      props.segmentationColorMode,
      props.segmentationSingleColor,
      props.segmentationClassOverrides,
      seg.nucleusToCellIdx,
    )
  }, [
    props.segmentation,
    props.segmentationColorMode,
    props.segmentationSingleColor,
    props.segmentationClassOverrides,
  ])

  // Both layers stay mounted across mode/visibility toggles — flipping
  // `visible` is essentially free, while changing `data` re-uploads
  // positions/triangles to the GPU and re-runs every per-feature accessor.
  // The data is binary (Float32 positions, polygon indices, pre-computed
  // triangles from `geojsonToBinary`) so deck.gl skips JSON normalization and
  // earcut entirely. `pickable: false` drops the separate picking render pass.
  // Below `LOD_PIXEL_THRESHOLD` we swap polygons for a `ScatterplotLayer` of
  // centroids — at that zoom each cell would only span a couple of pixels
  // anyway, so the outline carries no information and burns a lot of GPU.
  const segmentationLayers = useMemo(() => {
    // No real image → no segmentation overlay. App.setPaneImage(null) commits
    // synchronously via flushSync in closePane, so loader becomes null in the
    // same render. Bailing here makes deck.gl diff the GeoJsonLayer out
    // immediately, before Pane's async useEffect gets a chance to clear the
    // segmentation state — which means the layer goes through the working
    // finalize-on-diff path instead of the leaky finalize-on-unmount path.
    if (!props.loader) return []
    const seg = props.segmentation
    if (!seg) return []
    const baseVisible = props.segmentationVisible
    const wantsCell = baseVisible && props.segmentationMode !== 'nucleus'
    const wantsNucleus =
      baseVisible && props.segmentationMode !== 'cell' && seg.nucleusBinary !== null
    // Dots replace polygons in two cases: (a) the on-screen cell size has
    // crossed the LOD threshold, (b) the user is actively panning/zooming and
    // we want to ditch the expensive stroke rendering for the duration of the
    // gesture. Polygons come back when the gesture settles.
    const dotsActive = useDots || isInteracting
    const showCellPoly = wantsCell && !dotsActive
    const showNucleusPoly = wantsNucleus && !dotsActive
    const showCellDot = wantsCell && dotsActive
    const showNucleusDot = wantsNucleus && dotsActive
    // Two accessors with identical color logic but different alpha: the line
    // accessor is fully opaque so outlines stay crisp, the fill accessor is
    // translucent so the image underneath stays readable in 'filled' mode.
    // Cells and nuclei need their own accessor pair because in 'unique' mode
    // the nucleus must inherit its parent cell's hue — see `nucleusToCellIdx`.
    const colorMode = props.segmentationColorMode
    const cellGetLineColor = makeSegmentationColorAccessor(
      colorMode,
      props.segmentationSingleColor,
      props.segmentationClassOverrides,
      255,
    )
    const cellGetFillColor = makeSegmentationColorAccessor(
      colorMode,
      props.segmentationSingleColor,
      props.segmentationClassOverrides,
      FILL_ALPHA,
    )
    const nucleusGetLineColor = makeSegmentationColorAccessor(
      colorMode,
      props.segmentationSingleColor,
      props.segmentationClassOverrides,
      255,
      seg.nucleusToCellIdx,
    )
    const nucleusGetFillColor = makeSegmentationColorAccessor(
      colorMode,
      props.segmentationSingleColor,
      props.segmentationClassOverrides,
      FILL_ALPHA,
      seg.nucleusToCellIdx,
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
    // Both polygon and dot layer pairs stay mounted; we just flip `visible`
    // when switching between them so the GPU keeps the buffers and the
    // transition is instant — no remount, no re-upload.
    const layers: Layer[] = []
    layers.push(
      new GeoJsonLayer<SegmentationProperties>({
        id: `geojson-segmentation-cell-#${DETAIL_VIEW_ID}#`,
        data: seg.cellBinary as never,
        visible: showCellPoly,
        coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
        pickable: false,
        stroked: true,
        filled,
        lineWidthUnits: 'pixels',
        lineWidthMinPixels: 1,
        getLineWidth: 1,
        getLineColor: cellGetLineColor as never,
        getFillColor: cellGetFillColor as never,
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
          visible: showNucleusPoly,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          stroked: true,
          filled,
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 1,
          getLineWidth: 1,
          getLineColor: nucleusGetLineColor as never,
          getFillColor: nucleusGetFillColor as never,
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
    if (cellColorBuf) {
      layers.push(
        new ScatterplotLayer({
          id: `scatterplot-segmentation-cell-#${DETAIL_VIEW_ID}#`,
          data: {
            length: seg.cellCentroids.length / 2,
            attributes: {
              getPosition: { value: seg.cellCentroids, size: 2 },
              getFillColor: { value: cellColorBuf, size: 4 },
            },
          },
          visible: showCellDot,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          radiusUnits: 'pixels',
          getRadius: LOD_DOT_RADIUS_PX,
          radiusMinPixels: 1,
          opacity: props.segmentationOpacity,
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    if (seg.nucleusCentroids && nucleusColorBuf) {
      layers.push(
        new ScatterplotLayer({
          id: `scatterplot-segmentation-nucleus-#${DETAIL_VIEW_ID}#`,
          data: {
            length: seg.nucleusCentroids.length / 2,
            attributes: {
              getPosition: { value: seg.nucleusCentroids, size: 2 },
              getFillColor: { value: nucleusColorBuf, size: 4 },
            },
          },
          visible: showNucleusDot,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          radiusUnits: 'pixels',
          getRadius: LOD_DOT_RADIUS_PX,
          radiusMinPixels: 1,
          opacity: props.segmentationOpacity,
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
    if (picked && baseVisible) {
      const highlightFeatures: SegmentationFeature[] = []
      if (wantsCell) {
        const cf = seg.data.features[picked.cellIndex] as SegmentationFeature | undefined
        if (cf) highlightFeatures.push(cf)
      }
      if (wantsNucleus && picked.nucleusIndex !== null && seg.nucleusFeatures) {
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
    props.loader,
    props.segmentation,
    props.segmentationMode,
    props.segmentationVisible,
    props.segmentationColorMode,
    props.segmentationSingleColor,
    props.segmentationClassOverrides,
    props.segmentationFillMode,
    props.segmentationOpacity,
    props.pickedSegmentation,
    useDots,
    cellColorBuf,
    nucleusColorBuf,
    isInteracting,
  ])

  const annotationLayers = useMemo(() => {
    if (!props.loader) return []
    const layers: Layer[] = []
    if (props.rois.length > 0) {
      const features: RoiFeature[] = props.rois.map((roi) => {
        const ring = [...roi.points, roi.points[0]]
        return {
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: [ring] },
          properties: {
            id: roi.id,
            color: roi.color,
            selected: roi.id === props.selectedRoiId,
          },
        }
      })
      layers.push(
        new GeoJsonLayer({
          id: `geojson-freehand-rois-#${DETAIL_VIEW_ID}#`,
          data: features as never,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          stroked: true,
          filled: true,
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 1,
          getLineWidth: ((feature: RoiFeature) =>
            feature.properties.selected ? 2.5 : 1.5) as never,
          getLineColor: ((feature: RoiFeature) => {
            const color = feature.properties.color as [number, number, number]
            return feature.properties.selected
              ? [...HIGHLIGHT_RGB, HIGHLIGHT_LINE_ALPHA]
              : [...color, ROI_LINE_ALPHA]
          }) as never,
          getFillColor: ((feature: RoiFeature) => {
            const color = feature.properties.color as [number, number, number]
            return [
              ...color,
              feature.properties.selected ? ROI_SELECTED_FILL_ALPHA : ROI_FILL_ALPHA,
            ]
          }) as never,
          updateTriggers: {
            getLineWidth: props.selectedRoiId,
            getLineColor: props.selectedRoiId,
            getFillColor: props.selectedRoiId,
          },
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    if (draftPoints.length > 1) {
      layers.push(
        new PathLayer<{ path: AnnotationPoint[] }>({
          id: `path-freehand-draft-#${DETAIL_VIEW_ID}#`,
          data: [{ path: draftPoints }],
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          getPath: (d) => d.path,
          getColor: ROI_DRAFT_COLOR,
          getWidth: 2,
          widthUnits: 'pixels',
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    return layers
  }, [props.loader, props.rois, props.selectedRoiId, draftPoints])

  const overlayLayers = useMemo(
    () => [...segmentationLayers, ...annotationLayers],
    [segmentationLayers, annotationLayers],
  )

  // deck.gl populates `info.coordinate` by unprojecting the click position
  // through the active viewport, regardless of what (if anything) was picked.
  // We use that world-space coordinate to do a JS point-in-polygon hit-test
  // against the precomputed bbox/ring index, so clicks anywhere inside the
  // polygon area count — not just on the visible 1px stroke.
  const onDeckClick = useMemo(() => {
    if (freehandMode) return undefined
    const seg = props.segmentation
    const onPickFeature = props.onPickFeature
    const onSelectRoi = props.onSelectRoi
    const hasSelectableRois = props.rois.length > 0 && !!onSelectRoi
    const hasSelectableSegmentation =
      !!seg && !!onPickFeature && props.segmentationVisible
    if (!hasSelectableRois && !hasSelectableSegmentation) return undefined
    const mode = props.segmentationMode
    return (info: { coordinate?: number[] | null }) => {
      const c = info.coordinate
      if (!c) return
      const x = c[0]
      const y = c[1]
      if (hasSelectableRois && onSelectRoi) {
        for (let i = props.rois.length - 1; i >= 0; i--) {
          const roi = props.rois[i]
          if (isPointInAnnotationPolygon(x, y, roi.points)) {
            onSelectRoi(roi.id)
            onPickFeature?.(null)
            return
          }
        }
        if (props.selectedRoiId) onSelectRoi(null)
      }
      if (!seg || !onPickFeature || !props.segmentationVisible) return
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
    props.rois,
    props.selectedRoiId,
    props.onSelectRoi,
    freehandMode,
  ])
  // Falls back to a neutral view state when both real and computed are null
  // (which is the image-less case, hidden under the dropzone anyway).
  const effective = viewState ?? initialViewState ?? BLANK_VIEW_STATE
  return (
    <VivViewer
      layerProps={[layerConfig]}
      views={[detailView]}
      viewStates={[{ ...(effective as object), id: DETAIL_VIEW_ID }]}
      onViewStateChange={handleViewStateChange}
      deckProps={{
        layers: overlayLayers,
        onClick: onDeckClick,
        onDragStart: freehandMode ? handleFreehandDragStart : undefined,
        onDrag: freehandMode ? handleFreehandDrag : undefined,
        onDragEnd: freehandMode ? handleFreehandDragEnd : undefined,
        // NB: VivViewer hardcodes deck's `getCursor` *after* spreading
        // deckProps, so passing one here is ignored — it always renders
        // crosshair/grabbing regardless of mode. The annotate-vs-pan cursor is
        // therefore driven from CSS via the `.pane.annotating` class (which
        // beats deck's inline canvas cursor with !important). See index.css.
      }}
      // @ts-expect-error VivViewer accepts useDevicePixels but isn't in its .d.ts
      useDevicePixels={false}
    />
  )
}
