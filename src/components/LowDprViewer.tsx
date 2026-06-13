import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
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
  ActiveAnnotationTool,
  AnnotationFillMode,
  AnnotationPoint,
  AnnotationTool,
  ImageAnnotation,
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
import { InvertColorExtension } from '../lib/invert'
import { isPointInAnnotationPolygon } from '../lib/annotationQuantification'
import { calculateViewScaleBar } from '../lib/viewScale'
import { physicalPixelSizeMicrons } from '../lib/physicalUnits'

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
const ANNOTATION_LINE_ALPHA = 230
const ANNOTATION_FILL_ALPHA = 45
const ANNOTATION_SELECTED_FILL_ALPHA = 70
const ANNOTATION_DRAFT_COLOR: [number, number, number, number] = [255, 255, 255, 230]

type ManualPanState = {
  pointerId: number
  screenX: number
  screenY: number
  viewState: any
}

type AnnotationFeature = {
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

type AnnotationVertexHandle = {
  annotationId: string
  index: number
  position: AnnotationPoint
  color: [number, number, number]
  tool: AnnotationTool
  kind: 'vertex' | 'insert'
}

function validPoint(coordinate?: number[] | null): AnnotationPoint | null {
  if (!coordinate || !Number.isFinite(coordinate[0]) || !Number.isFinite(coordinate[1])) {
    return null
  }
  return [coordinate[0], coordinate[1]]
}

function isRightButtonEvent(event?: Event): boolean {
  if (!event || (!('button' in event) && !('buttons' in event))) return false
  const button = 'button' in event ? event.button : undefined
  const buttons = 'buttons' in event ? event.buttons : undefined
  return button === 2 || (typeof buttons === 'number' && (buttons & 2) !== 0)
}

function makeRectanglePoints(
  start: AnnotationPoint,
  end: AnnotationPoint,
  constrainSquare: boolean,
): AnnotationPoint[] {
  let endX = end[0]
  let endY = end[1]
  if (constrainSquare) {
    const dx = endX - start[0]
    const dy = endY - start[1]
    const side = Math.max(Math.abs(dx), Math.abs(dy))
    endX = start[0] + Math.sign(dx || 1) * side
    endY = start[1] + Math.sign(dy || 1) * side
  }
  if (Math.abs(endX - start[0]) < 0.5 || Math.abs(endY - start[1]) < 0.5) {
    return []
  }
  return [
    [start[0], start[1]],
    [endX, start[1]],
    [endX, endY],
    [start[0], endY],
  ]
}

function makeEllipsePoints(
  start: AnnotationPoint,
  end: AnnotationPoint,
  constrainCircle: boolean,
): AnnotationPoint[] {
  let endX = end[0]
  let endY = end[1]
  if (constrainCircle) {
    const dx = endX - start[0]
    const dy = endY - start[1]
    const side = Math.max(Math.abs(dx), Math.abs(dy))
    endX = start[0] + Math.sign(dx || 1) * side
    endY = start[1] + Math.sign(dy || 1) * side
  }
  const cx = (start[0] + endX) / 2
  const cy = (start[1] + endY) / 2
  const rx = Math.abs(endX - start[0]) / 2
  const ry = Math.abs(endY - start[1]) / 2
  if (rx < 0.25 || ry < 0.25) return []
  const points: AnnotationPoint[] = []
  const segments = 72
  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2
    points.push([cx + Math.cos(theta) * rx, cy + Math.sin(theta) * ry])
  }
  return points
}

function makeShapePoints(
  tool: AnnotationTool,
  start: AnnotationPoint,
  end: AnnotationPoint,
  shiftKey: boolean,
): AnnotationPoint[] {
  if (tool === 'rectangle') return makeRectanglePoints(start, end, shiftKey)
  if (tool === 'ellipse') return makeEllipsePoints(start, end, shiftKey)
  return []
}

function makeRectanglePointsFromDraggedCorner(
  current: AnnotationPoint[],
  draggedIndex: number,
  dragged: AnnotationPoint,
  constrainSquare: boolean,
): AnnotationPoint[] {
  if (current.length < 4) return []
  const oppositeIndex = (draggedIndex + 2) % 4
  const opposite = current[oppositeIndex]
  const base = makeRectanglePoints(opposite, dragged, constrainSquare)
  if (base.length < 4) return []
  const next: AnnotationPoint[] = new Array(4) as AnnotationPoint[]
  for (let i = 0; i < 4; i++) {
    next[(oppositeIndex + i) % 4] = base[i]
  }
  return next
}

function editableAnnotationTool(annotation: ImageAnnotation | null | undefined): AnnotationTool | null {
  if (!annotation) return null
  const tool = annotation.tool ?? 'freehand'
  return tool === 'freehand' || tool === 'polygon' || tool === 'rectangle' ? tool : null
}

function panViewStateByScreenDelta(viewState: any, dx: number, dy: number): any {
  const target = viewState?.target
  if (!Array.isArray(target)) return viewState
  const scale = Math.pow(2, viewState?.zoom ?? 0)
  return {
    ...viewState,
    target: [
      (target[0] ?? 0) - dx / scale,
      (target[1] ?? 0) - dy / scale,
      target[2] ?? 0,
    ],
  }
}

class AnnotatableDetailView extends DetailView {
  annotationMode: boolean

  constructor(args: { id: string; height: number; width: number; annotationMode: boolean }) {
    const { annotationMode, ...viewArgs } = args
    super(viewArgs)
    this.annotationMode = annotationMode
  }

  getDeckGlView() {
    return new OrthographicView({
      controller: this.annotationMode
        ? {
            dragPan: false,
            dragRotate: false,
            scrollZoom: true,
            doubleClickZoom: false,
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
  imageMetadata: unknown
  contrastLimits: [number, number][]
  colors: [number, number, number][]
  channelsVisible: boolean[]
  selections: any[]
  invertBackground: boolean
  exportOverlaysVisible: boolean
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
  annotations: ImageAnnotation[]
  selectedAnnotationId: string | null
  annotationFillMode: AnnotationFillMode
  annotationTool: ActiveAnnotationTool | null
  smartSegmentationBusy: boolean
  onViewportLoad?: () => void
  onViewStateChange?: (args: { viewState: object }) => void
  onPickFeature?: (picked: PickedSegmentation | null) => void
  onCreateAnnotation?: (points: AnnotationPoint[], tool: AnnotationTool) => void
  onSmartSegment?: (point: AnnotationPoint) => void
  onUpdateAnnotationPoints?: (id: string, points: AnnotationPoint[]) => void
  onCommitAnnotationEdit?: (previous: ImageAnnotation) => void
  onSelectAnnotation?: (id: string | null) => void
  onAfterRender?: (canvas: HTMLCanvasElement) => void
}) {
  const {
    height,
    width,
    initialViewState,
    viewState,
    onViewStateChange,
    annotationTool,
    loader,
    onCreateAnnotation,
    onSmartSegment,
    smartSegmentationBusy,
    onUpdateAnnotationPoints,
    onCommitAnnotationEdit,
  } = props
  const annotationMode = annotationTool !== null
  const extensions = useMemo(
    () => [
      new ColorPaletteExtension(),
      ...(props.invertBackground ? [new InvertColorExtension()] : []),
    ],
    [props.invertBackground],
  )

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
  const [cursorPosition, setCursorPosition] = useState<AnnotationPoint | null>(null)
  const [hoveringVertexHandle, setHoveringVertexHandle] = useState(false)
  const [rightButtonPanning, setRightButtonPanning] = useState(false)
  const draftRef = useRef<AnnotationPoint[]>([])
  const draftStartRef = useRef<AnnotationPoint | null>(null)
  const drawingRef = useRef(false)
  const manualPanRef = useRef<ManualPanState | null>(null)
  const editingHandleRef = useRef<{
    annotationId: string
    index: number
    tool: AnnotationTool
    previous: ImageAnnotation
  } | null>(null)

  useEffect(() => {
    if (!annotationMode || !loader) {
      drawingRef.current = false
      draftStartRef.current = null
      draftRef.current = []
      setDraftPoints([])
    }
  }, [annotationMode, loader])

  useEffect(() => {
    if (!rightButtonPanning) return
    const stopRightButtonPanning = () => {
      manualPanRef.current = null
      setRightButtonPanning(false)
    }
    window.addEventListener('pointerup', stopRightButtonPanning)
    window.addEventListener('mouseup', stopRightButtonPanning)
    window.addEventListener('blur', stopRightButtonPanning)
    return () => {
      window.removeEventListener('pointerup', stopRightButtonPanning)
      window.removeEventListener('mouseup', stopRightButtonPanning)
      window.removeEventListener('blur', stopRightButtonPanning)
    }
  }, [rightButtonPanning])

  const appendDraftPoint = useCallback((coordinate?: number[] | null) => {
    const point = validPoint(coordinate)
    if (!point) return
    const prev = draftRef.current[draftRef.current.length - 1]
    if (prev && Math.hypot(point[0] - prev[0], point[1] - prev[1]) < 0.5) {
      return
    }
    const next = [...draftRef.current, point]
    draftRef.current = next
    setDraftPoints(next)
  }, [])

  const handleAnnotationDragStart = useCallback(
    (info: { coordinate?: number[] | null }, event: { srcEvent?: Event }) => {
      if (isRightButtonEvent(event.srcEvent)) return
      if (
        editingHandleRef.current ||
        !annotationTool ||
        annotationTool === 'polygon' ||
        annotationTool === 'smart' ||
        !loader
      ) return
      const point = validPoint(info.coordinate)
      if (!point) return
      event.srcEvent?.preventDefault()
      drawingRef.current = true
      draftStartRef.current = point
      draftRef.current = annotationTool === 'freehand' ? [point] : []
      setDraftPoints(annotationTool === 'freehand' ? [point] : [])
    },
    [annotationTool, loader],
  )

  const handleAnnotationDrag = useCallback(
    (info: { coordinate?: number[] | null }, event: { srcEvent?: Event }) => {
      if (isRightButtonEvent(event.srcEvent)) return
      if (
        !drawingRef.current ||
        !annotationTool ||
        annotationTool === 'polygon' ||
        annotationTool === 'smart'
      ) return
      event.srcEvent?.preventDefault()
      if (annotationTool === 'freehand') {
        appendDraftPoint(info.coordinate)
        return
      }
      const start = draftStartRef.current
      const end = validPoint(info.coordinate)
      if (!start || !end) return
      const shiftKey = !!(event.srcEvent && 'shiftKey' in event.srcEvent && event.srcEvent.shiftKey)
      const next = makeShapePoints(annotationTool, start, end, shiftKey)
      draftRef.current = next
      setDraftPoints(next)
    },
    [annotationTool, appendDraftPoint],
  )

  const handleAnnotationDragEnd = useCallback(
    (info: { coordinate?: number[] | null }, event: { srcEvent?: Event }) => {
      if (isRightButtonEvent(event.srcEvent) && !drawingRef.current) return
      if (!drawingRef.current) return
      event.srcEvent?.preventDefault()
      if (annotationTool === 'freehand') {
        appendDraftPoint(info.coordinate)
      } else if (
        annotationTool &&
        annotationTool !== 'polygon' &&
        annotationTool !== 'smart'
      ) {
        const start = draftStartRef.current
        const end = validPoint(info.coordinate)
        if (start && end) {
          const shiftKey = !!(event.srcEvent && 'shiftKey' in event.srcEvent && event.srcEvent.shiftKey)
          const next = makeShapePoints(annotationTool, start, end, shiftKey)
          draftRef.current = next
          setDraftPoints(next)
        }
      }
      drawingRef.current = false
      draftStartRef.current = null
      const completed = draftRef.current
      draftRef.current = []
      setDraftPoints([])
      if (
        completed.length >= 3 &&
        annotationTool &&
        annotationTool !== 'smart'
      ) {
        onCreateAnnotation?.(completed, annotationTool)
      }
    },
    [annotationTool, appendDraftPoint, onCreateAnnotation],
  )

  const finishPolygonDraft = useCallback(() => {
    if (draftRef.current.length < 3) return
    const completed = draftRef.current
    draftRef.current = []
    setDraftPoints([])
    onCreateAnnotation?.(completed, 'polygon')
  }, [onCreateAnnotation])

  useEffect(() => {
    if (annotationTool !== 'polygon') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter') {
        if (draftRef.current.length >= 3) {
          event.preventDefault()
          finishPolygonDraft()
        }
      } else if (event.key === 'Escape' && draftRef.current.length > 0) {
        event.preventDefault()
        draftRef.current = []
        setDraftPoints([])
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [annotationTool, finishPolygonDraft])

  const selectedEditableAnnotation = useMemo(() => {
    if (!props.selectedAnnotationId) return null
    const annotation = props.annotations.find((candidate) => candidate.id === props.selectedAnnotationId)
    return editableAnnotationTool(annotation) ? annotation : null
  }, [props.annotations, props.selectedAnnotationId])

  const vertexHandles = useMemo<AnnotationVertexHandle[]>(() => {
    const tool = editableAnnotationTool(selectedEditableAnnotation)
    if (!selectedEditableAnnotation || !tool) return []
    const handles: AnnotationVertexHandle[] = selectedEditableAnnotation.points.map((position, index) => ({
      annotationId: selectedEditableAnnotation.id,
      index,
      position,
      color: selectedEditableAnnotation.color,
      tool,
      kind: 'vertex',
    }))
    if (tool === 'freehand' || tool === 'polygon') {
      for (let i = 0; i < selectedEditableAnnotation.points.length; i++) {
        const current = selectedEditableAnnotation.points[i]
        const next = selectedEditableAnnotation.points[(i + 1) % selectedEditableAnnotation.points.length]
        handles.push({
          annotationId: selectedEditableAnnotation.id,
          index: i + 1,
          position: [(current[0] + next[0]) / 2, (current[1] + next[1]) / 2],
          color: selectedEditableAnnotation.color,
          tool,
          kind: 'insert',
        })
      }
    }
    return handles
  }, [selectedEditableAnnotation])

  const panBlockedByVertexHandles = vertexHandles.length > 0 || hoveringVertexHandle
  useEffect(() => {
    if (vertexHandles.length === 0 && hoveringVertexHandle) {
      setHoveringVertexHandle(false)
    }
  }, [hoveringVertexHandle, vertexHandles.length])
  const controllerAnnotationMode = annotationMode || panBlockedByVertexHandles
  const detailView = useMemo(
    () =>
      new AnnotatableDetailView({
        id: DETAIL_VIEW_ID,
        height,
        width,
        annotationMode: controllerAnnotationMode,
      }),
    [height, width, controllerAnnotationMode],
  )

  const updateDraggedHandle = useCallback(
    (
      handle: AnnotationVertexHandle,
      coordinate?: number[] | null,
      srcEvent?: Event,
    ) => {
      const point = validPoint(coordinate)
      if (!point) return
      const annotation = props.annotations.find((candidate) => candidate.id === handle.annotationId)
      if (!annotation) return
      if (handle.kind === 'insert') {
        const insertAt = Math.min(Math.max(handle.index, 0), annotation.points.length)
        const next = [
          ...annotation.points.slice(0, insertAt),
          point,
          ...annotation.points.slice(insertAt),
        ]
        onUpdateAnnotationPoints?.(handle.annotationId, next)
        return
      }
      const next =
        handle.tool === 'rectangle'
          ? makeRectanglePointsFromDraggedCorner(
              annotation.points,
              handle.index,
              point,
              !!(srcEvent && 'shiftKey' in srcEvent && srcEvent.shiftKey),
            )
          : annotation.points.map((p, i) =>
              i === handle.index ? point : ([p[0], p[1]] as AnnotationPoint),
            )
      if (next.length >= 3) onUpdateAnnotationPoints?.(handle.annotationId, next)
    },
    [onUpdateAnnotationPoints, props.annotations],
  )

  const handleVertexDragStart = useCallback(
    (
      info: { object?: AnnotationVertexHandle; coordinate?: number[] | null },
      event: { srcEvent?: Event },
    ) => {
      const handle = info.object
      if (!handle) return false
      if (isRightButtonEvent(event.srcEvent)) return false
      if (
        handle.kind === 'vertex' &&
        (handle.tool === 'freehand' || handle.tool === 'polygon') &&
        event.srcEvent &&
        'altKey' in event.srcEvent &&
        event.srcEvent.altKey
      ) {
        return false
      }
      const annotation = props.annotations.find((candidate) => candidate.id === handle.annotationId)
      if (!annotation) return false
      event.srcEvent?.preventDefault()
      event.srcEvent?.stopPropagation()
      setHoveringVertexHandle(true)
      editingHandleRef.current = {
        annotationId: handle.annotationId,
        index: handle.index,
        tool: handle.tool,
        previous: {
          ...annotation,
          points: annotation.points.map((p) => [p[0], p[1]] as AnnotationPoint),
        },
      }
      updateDraggedHandle(handle, info.coordinate ?? handle.position, event.srcEvent)
      return true
    },
    [props.annotations, updateDraggedHandle],
  )

  const handleVertexDrag = useCallback(
    (
      info: { object?: AnnotationVertexHandle; coordinate?: number[] | null },
      event: { srcEvent?: Event },
    ) => {
      const handle = info.object
      if (!handle || !editingHandleRef.current) return false
      if (isRightButtonEvent(event.srcEvent)) return false
      event.srcEvent?.preventDefault()
      event.srcEvent?.stopPropagation()
      const edit = editingHandleRef.current
      updateDraggedHandle(
        handle.kind === 'insert'
          ? { ...handle, kind: 'vertex', index: edit.index }
          : handle,
        info.coordinate,
        event.srcEvent,
      )
      return true
    },
    [updateDraggedHandle],
  )

  const handleVertexDragEnd = useCallback(
    (_info: { object?: AnnotationVertexHandle }, event: { srcEvent?: Event }) => {
      const edit = editingHandleRef.current
      if (!edit) return false
      event.srcEvent?.preventDefault()
      event.srcEvent?.stopPropagation()
      editingHandleRef.current = null
      setHoveringVertexHandle(false)
      onCommitAnnotationEdit?.(edit.previous)
      return true
    },
    [onCommitAnnotationEdit],
  )

  const handleVertexClick = useCallback(
    (
      info: { object?: AnnotationVertexHandle; coordinate?: number[] | null },
      event: { srcEvent?: Event },
    ) => {
      const handle = info.object
      if (!handle) return false
      if (isRightButtonEvent(event.srcEvent)) return false
      const annotation = props.annotations.find((candidate) => candidate.id === handle.annotationId)
      if (!annotation) return false
      const srcEvent = event.srcEvent
      const altKey = !!(srcEvent && 'altKey' in srcEvent && srcEvent.altKey)
      if (handle.kind === 'vertex') {
        if (
          !altKey ||
          (handle.tool !== 'freehand' && handle.tool !== 'polygon') ||
          annotation.points.length <= 3
        ) {
          return false
        }
        event.srcEvent?.preventDefault()
        event.srcEvent?.stopPropagation()
        onUpdateAnnotationPoints?.(
          handle.annotationId,
          annotation.points.filter((_point, index) => index !== handle.index),
        )
        onCommitAnnotationEdit?.({
          ...annotation,
          points: annotation.points.map((p) => [p[0], p[1]] as AnnotationPoint),
        })
        return true
      }
      if (handle.kind !== 'insert') return false
      const point = validPoint(info.coordinate) ?? handle.position
      const insertAt = Math.min(Math.max(handle.index, 0), annotation.points.length)
      event.srcEvent?.preventDefault()
      event.srcEvent?.stopPropagation()
      onUpdateAnnotationPoints?.(handle.annotationId, [
        ...annotation.points.slice(0, insertAt),
        point,
        ...annotation.points.slice(insertAt),
      ])
      onCommitAnnotationEdit?.({
        ...annotation,
        points: annotation.points.map((p) => [p[0], p[1]] as AnnotationPoint),
      })
      return true
    },
    [onCommitAnnotationEdit, onUpdateAnnotationPoints, props.annotations],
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
  const scaleBar = useMemo(
    () => calculateViewScaleBar(zoom, props.imageMetadata),
    [props.imageMetadata, zoom],
  )
  const physicalPixelSize = useMemo(
    () => ({
      x: physicalPixelSizeMicrons(props.imageMetadata, 'X'),
      y: physicalPixelSizeMicrons(props.imageMetadata, 'Y'),
    }),
    [props.imageMetadata],
  )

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
    if (props.annotations.length > 0) {
      const features: AnnotationFeature[] = props.annotations.map((annotation) => {
        const ring = [...annotation.points, annotation.points[0]]
        return {
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: [ring] },
          properties: {
            id: annotation.id,
            color: annotation.color,
            selected: annotation.id === props.selectedAnnotationId,
          },
        }
      })
      // In 'outline' mode we drop the translucent fill entirely; the selection
      // highlight then reads purely from the thicker, brighter stroke. Picking is
      // JS point-in-polygon (pickable:false), so clicking inside still works
      // regardless of whether the polygon is filled.
      const annotationsFilled = props.annotationFillMode === 'filled'
      layers.push(
        new GeoJsonLayer({
          id: `geojson-freehand-annotations-#${DETAIL_VIEW_ID}#`,
          data: features as never,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          stroked: true,
          filled: annotationsFilled,
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 1,
          getLineWidth: ((feature: AnnotationFeature) =>
            feature.properties.selected ? 2.5 : 1.5) as never,
          getLineColor: ((feature: AnnotationFeature) => {
            const color = feature.properties.color as [number, number, number]
            return feature.properties.selected
              ? [...HIGHLIGHT_RGB, HIGHLIGHT_LINE_ALPHA]
              : [...color, ANNOTATION_LINE_ALPHA]
          }) as never,
          getFillColor: ((feature: AnnotationFeature) => {
            const color = feature.properties.color as [number, number, number]
            return [
              ...color,
              feature.properties.selected ? ANNOTATION_SELECTED_FILL_ALPHA : ANNOTATION_FILL_ALPHA,
            ]
          }) as never,
          updateTriggers: {
            getLineWidth: props.selectedAnnotationId,
            getLineColor: props.selectedAnnotationId,
            getFillColor: props.selectedAnnotationId,
          },
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    if (vertexHandles.length > 0) {
      layers.push(
        new ScatterplotLayer<AnnotationVertexHandle>({
          id: `scatterplot-annotation-vertex-handles-#${DETAIL_VIEW_ID}#`,
          data: vertexHandles,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: true,
          radiusUnits: 'pixels',
          getPosition: (handle) => handle.position,
          getRadius: (handle) => (handle.kind === 'insert' ? 2.5 : 3.5),
          stroked: true,
          filled: true,
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 1.5,
          getLineColor: (handle) =>
            handle.kind === 'insert' ? [255, 255, 255, 230] : [...handle.color, 255],
          getFillColor: (handle) =>
            handle.kind === 'insert' ? [...handle.color, 220] : [255, 255, 255, 235],
          onHover: (info) => setHoveringVertexHandle(!!info.object),
          onClick: handleVertexClick,
          onDragStart: handleVertexDragStart,
          onDrag: handleVertexDrag,
          onDragEnd: handleVertexDragEnd,
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    if (draftPoints.length > 1) {
      const draftPath =
        annotationTool &&
        annotationTool !== 'freehand' &&
        annotationTool !== 'smart' &&
        draftPoints.length > 2
          ? [...draftPoints, draftPoints[0]]
          : draftPoints
      layers.push(
        new PathLayer<{ path: AnnotationPoint[] }>({
          id: `path-annotation-draft-#${DETAIL_VIEW_ID}#`,
          data: [{ path: draftPath }],
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          getPath: (d) => d.path,
          getColor: ANNOTATION_DRAFT_COLOR,
          getWidth: 2,
          widthUnits: 'pixels',
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    if (annotationTool === 'polygon' && draftPoints.length > 0) {
      layers.push(
        new ScatterplotLayer<AnnotationPoint>({
          id: `scatterplot-polygon-draft-points-#${DETAIL_VIEW_ID}#`,
          data: draftPoints,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          radiusUnits: 'pixels',
          getPosition: (point) => point,
          getRadius: 3,
          stroked: true,
          filled: true,
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 1.5,
          getLineColor: ANNOTATION_DRAFT_COLOR,
          getFillColor: [20, 20, 20, 230],
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    return layers
  }, [
    props.loader,
    props.annotations,
    props.selectedAnnotationId,
    props.annotationFillMode,
    draftPoints,
    annotationTool,
    vertexHandles,
    handleVertexDragStart,
    handleVertexDrag,
    handleVertexDragEnd,
    handleVertexClick,
  ])

  const overlayLayers = useMemo(
    () =>
      props.exportOverlaysVisible
        ? [...segmentationLayers, ...annotationLayers]
        : [],
    [props.exportOverlaysVisible, segmentationLayers, annotationLayers],
  )

  // deck.gl populates `info.coordinate` by unprojecting the click position
  // through the active viewport, regardless of what (if anything) was picked.
  // We use that world-space coordinate to do a JS point-in-polygon hit-test
  // against the precomputed bbox/ring index, so clicks anywhere inside the
  // polygon area count — not just on the visible 1px stroke.
  const onDeckClick = useMemo(() => {
    if (annotationTool === 'smart') {
      return (
        info: { coordinate?: number[] | null },
        event?: { srcEvent?: MouseEvent },
      ) => {
        if (isRightButtonEvent(event?.srcEvent) || smartSegmentationBusy) return
        const point = validPoint(info.coordinate)
        if (!point || !loader) return
        event?.srcEvent?.preventDefault()
        onSmartSegment?.(point)
      }
    }
    if (annotationTool === 'polygon') {
      return (
        info: { coordinate?: number[] | null },
        event?: { srcEvent?: MouseEvent },
      ) => {
        if (isRightButtonEvent(event?.srcEvent)) return
        const point = validPoint(info.coordinate)
        if (!point || !loader) return
        event?.srcEvent?.preventDefault()
        const prev = draftRef.current[draftRef.current.length - 1]
        const next =
          prev && Math.hypot(point[0] - prev[0], point[1] - prev[1]) < 0.5
            ? draftRef.current
            : [...draftRef.current, point]
        if ((event?.srcEvent?.detail ?? 1) >= 2) {
          if (next.length >= 3) {
            draftRef.current = next
            finishPolygonDraft()
          }
          return
        }
        draftRef.current = next
        setDraftPoints(next)
      }
    }
    if (annotationTool) return undefined
    const seg = props.segmentation
    const onPickFeature = props.onPickFeature
    const onSelectAnnotation = props.onSelectAnnotation
    const hasSelectableAnnotations = props.annotations.length > 0 && !!onSelectAnnotation
    const hasSelectableSegmentation =
      !!seg && !!onPickFeature && props.segmentationVisible
    if (!hasSelectableAnnotations && !hasSelectableSegmentation) return undefined
    const mode = props.segmentationMode
    return (
      info: { coordinate?: number[] | null },
      event?: { srcEvent?: MouseEvent },
    ) => {
      if (isRightButtonEvent(event?.srcEvent)) return
      const c = info.coordinate
      if (!c) return
      const x = c[0]
      const y = c[1]
      if (hasSelectableAnnotations && onSelectAnnotation) {
        for (let i = props.annotations.length - 1; i >= 0; i--) {
          const annotation = props.annotations[i]
          if (isPointInAnnotationPolygon(x, y, annotation.points)) {
            onSelectAnnotation(annotation.id)
            onPickFeature?.(null)
            return
          }
        }
        if (props.selectedAnnotationId) onSelectAnnotation(null)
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
    props.annotations,
    props.selectedAnnotationId,
    props.onSelectAnnotation,
    onSmartSegment,
    smartSegmentationBusy,
    annotationTool,
    loader,
    finishPolygonDraft,
  ])
  // Falls back to a neutral view state when both real and computed are null
  // (which is the image-less case, hidden under the dropzone anyway).
  const effective = viewState ?? initialViewState ?? BLANK_VIEW_STATE
  const beginManualPan = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 2) return
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.setPointerCapture(event.pointerId)
      setRightButtonPanning(true)
      manualPanRef.current = {
        pointerId: event.pointerId,
        screenX: event.clientX,
        screenY: event.clientY,
        viewState: effective,
      }
    },
    [effective],
  )
  const updateManualPan = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const pan = manualPanRef.current
      if (!pan || pan.pointerId !== event.pointerId) return
      event.preventDefault()
      event.stopPropagation()
      const nextViewState = panViewStateByScreenDelta(
        pan.viewState,
        event.clientX - pan.screenX,
        event.clientY - pan.screenY,
      )
      handleViewStateChange({ viewState: nextViewState })
    },
    [handleViewStateChange],
  )
  const endManualPan = useCallback((event?: ReactPointerEvent<HTMLDivElement>) => {
    if (event && manualPanRef.current?.pointerId !== event.pointerId) return
    event?.preventDefault()
    event?.stopPropagation()
    manualPanRef.current = null
    setRightButtonPanning(false)
  }, [])
  return (
    <div
      className={`viewer-interaction-shell${rightButtonPanning ? ' right-button-panning' : ''}`}
      onPointerDownCapture={beginManualPan}
      onPointerMoveCapture={updateManualPan}
      onPointerUpCapture={endManualPan}
      onPointerCancelCapture={endManualPan}
      onPointerLeave={() => setCursorPosition(null)}
      onContextMenu={(event) => {
        if (annotationMode || panBlockedByVertexHandles) event.preventDefault()
      }}
    >
      <VivViewer
        layerProps={[layerConfig]}
        views={[detailView]}
        viewStates={[{ ...(effective as object), id: DETAIL_VIEW_ID }]}
        onViewStateChange={handleViewStateChange}
        deckProps={{
          layers: overlayLayers,
          onClick: onDeckClick,
          onHover: (info: { coordinate?: number[] | null }) => {
            setCursorPosition(validPoint(info.coordinate))
          },
          onDragStart:
            annotationTool &&
            annotationTool !== 'polygon' &&
            annotationTool !== 'smart'
              ? handleAnnotationDragStart
              : undefined,
          onDrag:
            annotationTool &&
            annotationTool !== 'polygon' &&
            annotationTool !== 'smart'
              ? handleAnnotationDrag
              : undefined,
          onDragEnd:
            annotationTool &&
            annotationTool !== 'polygon' &&
            annotationTool !== 'smart'
              ? handleAnnotationDragEnd
              : undefined,
          onAfterRender: ({ gl }: { gl: WebGL2RenderingContext }) => {
            props.onAfterRender?.(gl.canvas as HTMLCanvasElement)
          },
          // NB: VivViewer hardcodes deck's `getCursor` *after* spreading
          // deckProps, so passing one here is ignored — it always renders
          // crosshair/grabbing regardless of mode. The annotate-vs-pan cursor is
          // therefore driven from CSS via the `.pane.annotating` class (which
          // beats deck's inline canvas cursor with !important). See index.css.
        }}
        // @ts-expect-error VivViewer accepts useDevicePixels but isn't in its .d.ts
        useDevicePixels={false}
      />
      {loader && (
        <>
          <div className="viewer-scale-bar" aria-label={`Scale: ${scaleBar.label}`}>
            <div
              className="viewer-scale-bar-line"
              style={{ width: scaleBar.width }}
            />
            <span>{scaleBar.label}</span>
          </div>
          <div className="viewer-cursor-position">
            {cursorPosition ? (
              <>
                <span>
                  x {cursorPosition[0].toFixed(1)} px
                  {physicalPixelSize.x
                    ? ` / ${(cursorPosition[0] * physicalPixelSize.x).toFixed(1)} µm`
                    : ''}
                </span>
                <span>
                  y {cursorPosition[1].toFixed(1)} px
                  {physicalPixelSize.y
                    ? ` / ${(cursorPosition[1] * physicalPixelSize.y).toFixed(1)} µm`
                    : ''}
                </span>
              </>
            ) : (
              <span>x -- px  y -- px</span>
            )}
          </div>
        </>
      )}
    </div>
  )
}
