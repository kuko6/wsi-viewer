import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { getDefaultInitialViewState } from '@hms-dbmi/viv'
import { MAX_VIV_CHANNELS } from '../constants'
import type {
  ActiveAnnotationTool,
  AnnotationFillMode,
  AnnotationPoint,
  AnnotationTool,
  FreehandRoiAnnotation,
  LoadedImage,
  LoadedSegmentation,
  PaneDropZone,
  PickedSegmentation,
  SegmentationColorMode,
  SegmentationFillMode,
  SegmentationMode,
  SmartSegmentationMode,
  SmartSegmentationProvenance,
} from '../types'
import { COLOR_PALETTE, NAMED_CHANNEL_COLORS, hexToRgb } from '../lib/color'
import { estimateContrastLimits, getDomainMax } from '../lib/contrast'
import { loadImage, type ImageSource } from '../lib/loaders'
import { releaseLoaderArray, releaseSegmentation } from '../lib/imageLifecycle'
import {
  buildGeoJsonSegmentation,
  DEFAULT_SEGMENTATION_COLOR,
  enumerateSegmentationClasses,
  partitionGeoJsonFeatures,
  readGeoJsonFeatureCollection,
  type SegmentationSource,
} from '../lib/geojson'
import { buildDowncastLoader, type DowncastWindow } from '../lib/downcast'
import { buildMorphologyLoader, type MorphologyConfig } from '../lib/morphology'
import {
  computeFullResHistogramForChannel,
  computeHistogramsForChannels,
  histogramToCsv,
  type ChannelHistogram,
} from '../lib/histogram'
import {
  computeRoiHistogramForChannel,
  quantifyFreehandRoi,
} from '../lib/roiQuantification'
import {
  onMenuEvent,
  removePaneMenuState,
  reportPaneMenuState,
} from '../lib/menuBridge'
import {
  annotationsFromGeoJson,
  downloadAnnotationsGeoJson,
} from '../lib/annotationExport'
import {
  acquireSmartSegmentationLock,
  DEFAULT_SMART_SEGMENTATION_MODEL_ID,
  importSmartSegmentationModel,
  listSmartSegmentationModels,
  onSmartSegmentationBusyChange,
  onSmartSegmentationModelsChange,
  onSmartSegmentationStatus,
  releaseSmartSegmentationLock,
  removeSmartSegmentationModel,
  requestSmartSegmentation,
  type SmartSegmentationModel,
} from '../lib/smartSegmentation'
import { extractSmartSegmentationCrop } from '../lib/smartSegmentationCrop'
import {
  exportViewSnapshot,
  type SnapshotExportRequest,
  type SnapshotLegend,
  type SnapshotScale,
} from '../lib/viewSnapshot'
import { calculateViewScaleBar } from '../lib/viewScale'
import type {
  AnnotationHistogramExporter,
  AnnotationHistogramGroup,
} from '../lib/allAnnotationHistograms'
import { allAnnotationHistogramsToTsv } from '../lib/allAnnotationHistograms'
import { LowDprViewer } from './LowDprViewer'
import { ControlsPanel } from './ControlsPanel'
import { SegmentationInspector } from './SegmentationInspector'
import { RoiInspector } from './RoiInspector'
import { HistogramModal } from './HistogramModal'
import { MorphologyModal } from './MorphologyModal'
import { ThresholdModal } from './ThresholdModal'
import { ExportViewDialog } from './ExportViewDialog'
import { CopyAnnotationChannelsDialog } from './CopyAnnotationChannelsDialog'
import type { PendingImageLoad } from '../lib/paneCommands'

const PANE_DRAG_MIME = 'application/x-pane-id'
const FREEHAND_MIN_VERTEX_COUNT = 3
const FREEHAND_SIMPLIFY_TOLERANCE = 2
const FREEHAND_MAX_VERTEX_COUNT = 160
const ROI_COLORS: [number, number, number][] = [
  [74, 222, 128],
  [96, 165, 250],
  [251, 191, 36],
  [248, 113, 113],
  [192, 132, 252],
]

const ANNOTATION_TOOLS: AnnotationTool[] = ['freehand', 'rectangle', 'polygon', 'ellipse']

type RoiHistogramModalState = {
  roiId: string
  channelIndex: number
}

type CopyAnnotationChannelsState = {
  roiId: string
  initialChannels: number[]
}

type SmartSegmentationUiState = {
  busy: boolean
  message: string | null
  progress: number | null
  error: string | null
}

type QueuedSegmentationLoad = {
  source: SegmentationSource
  loader: LoadedImage['loader']
}

type RoiUndoAction =
  | {
      type: 'create'
      roi: FreehandRoiAnnotation
      previousSelectedRoiId: string | null
    }
  | {
      type: 'delete'
      roi: FreehandRoiAnnotation
      index: number
    }
  | {
      type: 'update'
      previous: FreehandRoiAnnotation
    }

function cleanRoiPoints(points: AnnotationPoint[]): AnnotationPoint[] {
  const out: AnnotationPoint[] = []
  for (const p of points) {
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue
    const prev = out[out.length - 1]
    if (prev && Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 0.5) continue
    out.push([p[0], p[1]])
  }
  const first = out[0]
  const last = out[out.length - 1]
  if (first && last && out.length > 1 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.5) {
    out.pop()
  }
  return out
}

function squaredDistanceToSegment(
  point: AnnotationPoint,
  start: AnnotationPoint,
  end: AnnotationPoint,
): number {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  if (dx === 0 && dy === 0) {
    return (point[0] - start[0]) ** 2 + (point[1] - start[1]) ** 2
  }
  const t = Math.max(
    0,
    Math.min(
      1,
      ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) /
        (dx * dx + dy * dy),
    ),
  )
  const projectionX = start[0] + t * dx
  const projectionY = start[1] + t * dy
  return (point[0] - projectionX) ** 2 + (point[1] - projectionY) ** 2
}

function simplifyRoiPoints(points: AnnotationPoint[], tolerance: number): AnnotationPoint[] {
  if (points.length <= 2) return points.map((p) => [p[0], p[1]] as AnnotationPoint)
  let maxDistance = 0
  let maxIndex = 0
  const threshold = tolerance * tolerance
  const start = points[0]
  const end = points[points.length - 1]
  for (let i = 1; i < points.length - 1; i++) {
    const distance = squaredDistanceToSegment(points[i], start, end)
    if (distance > maxDistance) {
      maxDistance = distance
      maxIndex = i
    }
  }
  if (maxDistance <= threshold) return [[start[0], start[1]], [end[0], end[1]]]
  const before = simplifyRoiPoints(points.slice(0, maxIndex + 1), tolerance)
  const after = simplifyRoiPoints(points.slice(maxIndex), tolerance)
  return [...before.slice(0, -1), ...after]
}

function simplifyFreehandRoiPoints(points: AnnotationPoint[]): AnnotationPoint[] {
  let tolerance = FREEHAND_SIMPLIFY_TOLERANCE
  let simplified = simplifyRoiPoints(points, tolerance)
  if (simplified.length < FREEHAND_MIN_VERTEX_COUNT) return points
  while (simplified.length > FREEHAND_MAX_VERTEX_COUNT && tolerance < 32) {
    tolerance *= 1.5
    simplified = simplifyRoiPoints(points, tolerance)
  }
  return simplified.length >= FREEHAND_MIN_VERTEX_COUNT ? simplified : points
}

// Coordinate-only fingerprint of an annotation's outline, used to skip re-adding a
// shape that a pane already has (so re-running "copy to other panes" doesn't
// pile up duplicates). Ignores id/name/color — only the geometry identifies it.
function roiPointsKey(points: AnnotationPoint[]): string {
  return points.map((p) => `${p[0].toFixed(3)},${p[1].toFixed(3)}`).join(';')
}

function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName.toLowerCase()
  return (
    target.isContentEditable ||
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select'
  )
}

export function Pane(props: {
  paneId: string
  image: LoadedImage | null
  setImage: (img: LoadedImage | null) => void
  otherPanes: LoadedImage[]
  paneLabel: string | null
  viewState: any | null
  flex: number
  // Whether this pane is the active (last-clicked) one, and whether to show
  // the active highlight at all (suppressed when there's only one pane).
  isActive: boolean
  showActive: boolean
  onActivate: () => void
  pendingImageLoad?: PendingImageLoad
  pendingSegmentationFile?: SegmentationSource
  // One-shot list of annotations copied here from another pane (see App's
  // copyRoisToOtherPanes); consumed and cleared via onPendingRoisConsumed.
  pendingRois?: FreehandRoiAnnotation[]
  // Whether at least one other pane has an image — gates the "copy to other
  // panes" affordance, which is meaningless with nowhere to copy to.
  canCopyRois: boolean
  onLoadFiles: (files: File[], zone: PaneDropZone) => void
  onPendingImageLoadConsumed: () => void
  onPendingSegmentationFileConsumed: () => void
  onPendingRoisConsumed: () => void
  onCopyRoisToOtherPanes: (rois: FreehandRoiAnnotation[]) => void
  onAnnotationHistogramExporterChange: (
    paneId: string,
    exporter: AnnotationHistogramExporter | null,
  ) => void
  onViewStateChange: (vs: any) => void
  onComputedViewState: (vs: any) => void
  onSplitRight: () => void
  onSplitBelow: () => void
  onPaneDrop: (sourceId: string, zone: PaneDropZone) => void
  onClosePane?: (prepareClose: () => void) => void
}) {
  const {
    paneId,
    image,
    setImage,
    otherPanes,
    paneLabel,
    viewState,
    flex,
    isActive,
    showActive,
    onActivate,
    pendingImageLoad,
    pendingSegmentationFile,
    pendingRois,
    canCopyRois,
    onLoadFiles,
    onPendingImageLoadConsumed,
    onPendingSegmentationFileConsumed,
    onPendingRoisConsumed,
    onCopyRoisToOtherPanes,
    onAnnotationHistogramExporterChange,
    onViewStateChange,
    onComputedViewState,
    onSplitRight,
    onSplitBelow,
    onPaneDrop,
    onClosePane,
  } = props

  const [selections, setSelections] = useState<any[]>([])
  const [colors, setColors] = useState<[number, number, number][]>([])
  const [contrastLimits, setContrastLimits] = useState<[number, number][]>([])
  const [channelsVisible, setChannelsVisible] = useState<boolean[]>([])
  // The channels actually handed to Viv (its "loaded slots"). Held stable
  // across visibility toggles: hiding a channel leaves its slot in place and
  // only flips `channelsVisible`, which is a shader uniform — so Viv does an
  // in-place update instead of a tile reload. A slot is added the first time a
  // channel is shown and only evicted when a brand-new channel needs room past
  // MAX_VIV_CHANNELS. This is what stops the blank-tile refill on toggle: see
  // toggleChannel and the active* memos below.
  const [loadedChannels, setLoadedChannels] = useState<number[]>([])
  const [renderTime, setRenderTime] = useState<number | null>(null)
  const [segmentation, setSegmentation] = useState<LoadedSegmentation | null>(null)
  const [segmentationVisible, setSegmentationVisible] = useState(true)
  const [segmentationMode, setSegmentationMode] = useState<SegmentationMode>('cell')
  const [segmentationColorMode, setSegmentationColorMode] = useState<SegmentationColorMode>('class')
  const [segmentationSingleColor, setSegmentationSingleColor] =
    useState<[number, number, number]>(DEFAULT_SEGMENTATION_COLOR)
  const [segmentationClassOverrides, setSegmentationClassOverrides] =
    useState<Record<string, [number, number, number]>>({})
  const [segmentationFillMode, setSegmentationFillMode] = useState<SegmentationFillMode>('outline')
  const [segmentationOpacity, setSegmentationOpacity] = useState(1)
  const [pickedSegmentation, setPickedSegmentation] = useState<PickedSegmentation | null>(null)
  const [annotationTool, setAnnotationTool] =
    useState<ActiveAnnotationTool | null>(null)
  const [smartSegmentationMode, setSmartSegmentationMode] =
    useState<SmartSegmentationMode>('nucleus')
  const [smartSegmentationChannel, setSmartSegmentationChannel] = useState(0)
  const [smartSegmentationModels, setSmartSegmentationModels] =
    useState<SmartSegmentationModel[]>([])
  const [smartSegmentationModelId, setSmartSegmentationModelId] = useState(
    () => localStorage.getItem('smart-segmentation:model-id') ??
      DEFAULT_SMART_SEGMENTATION_MODEL_ID,
  )
  const [smartSegmentationModelBusy, setSmartSegmentationModelBusy] =
    useState(false)
  const [smartSegmentationUi, setSmartSegmentationUi] =
    useState<SmartSegmentationUiState>({
      busy: false,
      message: null,
      progress: null,
      error: null,
    })
  const [smartSegmentationGlobalBusy, setSmartSegmentationGlobalBusy] =
    useState(false)
  const [rois, setRois] = useState<FreehandRoiAnnotation[]>([])
  const [selectedRoiId, setSelectedRoiId] = useState<string | null>(null)
  // Display-only: whether annotations show as just an outline or a translucent
  // fill. Defaults to 'filled' to preserve the prior look.
  const [annotationFillMode, setAnnotationFillMode] = useState<AnnotationFillMode>('filled')
  const [canUndoRoiAction, setCanUndoRoiAction] = useState(false)
  const [histograms, setHistograms] = useState<(ChannelHistogram | null)[]>([])
  const [histogramModalChannel, setHistogramModalChannel] = useState<number | null>(null)
  const [roiHistogramModal, setRoiHistogramModal] =
    useState<RoiHistogramModalState | null>(null)
  const [copyAnnotationChannels, setCopyAnnotationChannels] =
    useState<CopyAnnotationChannelsState | null>(null)
  const [copyPaneAnnotationChannels, setCopyPaneAnnotationChannels] =
    useState<number[] | null>(null)
  const [roiModalHistogram, setRoiModalHistogram] = useState<ChannelHistogram | null>(null)
  // When downcast is on we render an in-memory uint8 loader that bakes the
  // snapshotted contrast windows into the pixel data. preDowncastLimits is
  // restored when the user toggles back off so the original uint16 view picks
  // up exactly where it left off.
  const [downcastEnabled, setDowncastEnabled] = useState(false)
  const [downcastWindows, setDowncastWindows] = useState<DowncastWindow[] | null>(null)
  const [preDowncastLimits, setPreDowncastLimits] = useState<[number, number][] | null>(null)
  // Display-only filters. Grayscale forces white channel colors; background
  // inversion runs after channel compositing in the image layer shader.
  const [grayscaleEnabled, setGrayscaleEnabled] = useState(false)
  const [invertEnabled, setInvertEnabled] = useState(false)
  // The auto-estimated "optimized" contrast windows per channel. Held so the
  // Reset button in the histogram window can put a channel back to its first
  // good guess after the user has dragged the markers around.
  const [autoContrastLimits, setAutoContrastLimits] = useState<[number, number][] | null>(null)
  // Image-processing view filters, opened from the native Image menu.
  // `morphologyStack` is the in-memory list of *saved* ops, baked one on top of
  // the next so you can stack (e.g. close then threshold). Each dialog keeps
  // its own unsaved preview so Morphology and Thresholding can remain open and
  // be tuned independently. Both previews are drawn on top of the saved stack.
  const [morphologyStack, setMorphologyStack] = useState<MorphologyConfig[]>([])
  const [morphologyPreview, setMorphologyPreview] = useState<MorphologyConfig | null>(null)
  const [thresholdPreview, setThresholdPreview] = useState<MorphologyConfig | null>(null)
  const [morphologyPreviewEnabled, setMorphologyPreviewEnabled] = useState(false)
  const [thresholdPreviewEnabled, setThresholdPreviewEnabled] = useState(false)
  const [morphologyOpen, setMorphologyOpen] = useState(false)
  const [thresholdingOpen, setThresholdingOpen] = useState(false)
  const [pendingSnapshot, setPendingSnapshot] =
    useState<SnapshotExportRequest | null>(null)
  const [exportDialogScale, setExportDialogScale] =
    useState<SnapshotScale | null>(null)

  useEffect(() => {
    setExportDialogScale(null)
    setCopyAnnotationChannels(null)
    setCopyPaneAnnotationChannels(null)
  }, [image])

  // Recomputed only when the segmentation changes; passed to the controls so
  // the user can override individual classes. The list is sorted by count so
  // the most common phenotypes show up first.
  const segmentationClasses = useMemo(
    () => (segmentation ? enumerateSegmentationClasses(segmentation.data.features) : []),
    [segmentation],
  )
  const [segmentationError, setSegmentationError] = useState<string | null>(null)
  const [segmentationLoading, setSegmentationLoading] = useState(false)
  const [queuedSegmentationLoad, setQueuedSegmentationLoad] =
    useState<QueuedSegmentationLoad | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  // True only during the brief teardown gap of an image *replace* (see
  // loadFile): the image is momentarily null but we don't want the empty-pane
  // dropzone to flash — the gap should read as a normal load transition.
  const [replacing, setReplacing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [dropZone, setDropZone] = useState<PaneDropZone | null>(null)
  const [isDragSource, setIsDragSource] = useState(false)
  const [dims, setDims] = useState({ width: 0, height: 0 })
  const [controlsOpen, setControlsOpen] = useState(true)
  const freehandMode = annotationTool === 'freehand'
  const annotationMode = annotationTool !== null

  const containerRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const renderStartRef = useRef(0)
  const loadGenerationRef = useRef(0)
  const segmentationGenerationRef = useRef(0)
  const smartSegmentationGenerationRef = useRef(0)
  const smartSegmentationRequestIdRef = useRef<string | null>(null)
  const smartSegmentationAbortRef = useRef<AbortController | null>(null)
  const lastSmartSegmentationPointRef = useRef<AnnotationPoint | null>(null)
  const roiCounterRef = useRef(1)
  const roiUndoRef = useRef<RoiUndoAction[]>([])
  // Consulted inside the async auto-contrast resolution to discard a stale
  // estimate if the user toggled downcast on while it was in flight — we want
  // [0, 255] from the toggle, not the original-range estimate.
  const downcastEnabledRef = useRef(false)
  useEffect(() => {
    downcastEnabledRef.current = downcastEnabled
  }, [downcastEnabled])

  // toggleChannel reads the current visibility + loaded-slot sets through refs
  // so its identity stays stable for the memoized controls (no resubscribe per
  // toggle), while still deciding based on up-to-date values.
  const channelsVisibleRef = useRef(channelsVisible)
  const loadedChannelsRef = useRef(loadedChannels)
  const grayscaleEnabledRef = useRef(grayscaleEnabled)
  useEffect(() => {
    channelsVisibleRef.current = channelsVisible
  }, [channelsVisible])
  useEffect(() => {
    loadedChannelsRef.current = loadedChannels
  }, [loadedChannels])
  useEffect(() => {
    grayscaleEnabledRef.current = grayscaleEnabled
  }, [grayscaleEnabled])

  // Read by importRois (consumes a one-shot copy from another pane) so it can
  // dedupe against the current annotations and restore the prior selection on undo
  // without taking `rois`/`selectedRoiId` as deps — which would churn its
  // identity on every quantification status flip.
  const roisRef = useRef(rois)
  const selectedRoiIdRef = useRef(selectedRoiId)
  const imageRef = useRef(image)
  imageRef.current = image
  const snapshotCapturingRef = useRef(false)
  useEffect(() => {
    roisRef.current = rois
  }, [rois])
  useEffect(() => {
    selectedRoiIdRef.current = selectedRoiId
  }, [selectedRoiId])

  const pushRoiUndoAction = useCallback((action: RoiUndoAction) => {
    roiUndoRef.current.push(action)
    setCanUndoRoiAction(true)
  }, [])

  // When `segmentation` is swapped to a different one (or to null, including on
  // pane unmount), release the *previous* one's binary buffers. deck.gl's
  // diff finalizes the GeoJsonLayer's surface state, but its internal
  // SolidPolygonLayer/PathLayer tesselator output can survive and pin the
  // Float32Array positions. Zeroing those out makes the survivors point at
  // empty buffers instead of MB of polygon data.
  useEffect(() => {
    return () => {
      if (segmentation) releaseSegmentation(segmentation)
    }
  }, [segmentation])

  useEffect(() => {
    const loadGeneration = loadGenerationRef
    const segmentationGeneration = segmentationGenerationRef
    const smartGeneration = smartSegmentationGenerationRef
    const smartAbort = smartSegmentationAbortRef
    return () => {
      loadGeneration.current++
      segmentationGeneration.current++
      smartGeneration.current++
      smartAbort.current?.abort()
    }
  }, [])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    // ResizeObserver fires between layout and paint. Deck.gl's own RO resizes
    // the WebGL canvas to fit the container in the same window, but our
    // DetailView's pixel width/height come from React state. Without
    // flushSync, React batches the dims update for the next frame, so for one
    // paint deck.gl renders the view at the *old* pixel size inside the
    // *new* canvas — visible as a black-bar / cropped-image blink during a
    // divider drag. Committing synchronously aligns the two.
    const obs = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      flushSync(() => {
        setDims((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
      })
    })
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  // Compute initial view state (used by viewer and reported to App so
  // delta-sync has a baseline before the user has interacted).
  const initialViewState = useMemo(() => {
    if (!image || dims.width === 0 || dims.height === 0) return null
    return getDefaultInitialViewState(
      image.loader,
      { height: dims.height, width: dims.width },
      0.5,
    )
  }, [image, dims.width, dims.height])

  useEffect(() => {
    if (initialViewState && viewState === null) {
      onComputedViewState(initialViewState)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialViewState])

  // Force the image tiles to clear for one frame when the image identity
  // changes. Our viewer is a persistent mount (see LowDprViewer mount comment),
  // so replacing the image is a deck.gl layer *diff*, not a remount. Viv's image
  // layer uses refinementStrategy 'best-available' (opacity 1), which keeps
  // painting the previous loader's cached tiles until the new ones arrive — and
  // when the replacement image is the same size, the viewport never changes, so
  // deck.gl can skip the repaint and leave the old image on screen until a zoom
  // nudge. Emptying `selections` makes MultiscaleImageLayer.getTileData
  // short-circuit to null, dropping the stale tiles; the reinit effect below
  // then repopulates selections, forcing a fresh fetch against the new loader.
  //
  // This must be a *layout* effect: its setSelections([]) commits as its own
  // paint before the passive reinit effect repopulates. If both were passive
  // effects React would batch them and `selections` would never actually reach
  // [] in a committed frame, so nothing would clear.
  useLayoutEffect(() => {
    if (!image) return
    setSelections([])
  }, [image])

  // Initialize per-pane channel state whenever the image identity changes.
  useEffect(() => {
    smartSegmentationGenerationRef.current++
    segmentationGenerationRef.current++
    smartSegmentationAbortRef.current?.abort()
    smartSegmentationAbortRef.current = null
    smartSegmentationRequestIdRef.current = null
    lastSmartSegmentationPointRef.current = null
    setSmartSegmentationUi({
      busy: false,
      message: null,
      progress: null,
      error: null,
    })
    setAnnotationTool(null)
    setRois([])
    setSelectedRoiId(null)
    setRoiHistogramModal(null)
    setRoiModalHistogram(null)
    roiUndoRef.current = []
    setCanUndoRoiAction(false)
    roiCounterRef.current = 1
    if (!image) {
      setSelections([])
      setColors([])
      setContrastLimits([])
      setChannelsVisible([])
      setLoadedChannels([])
      setRenderTime(null)
      setSegmentation(null)
      setSegmentationLoading(false)
      setQueuedSegmentationLoad(null)
      setSegmentationError(null)
      setPickedSegmentation(null)
      setHistograms([])
      setHistogramModalChannel(null)
      setRoiHistogramModal(null)
      setRoiModalHistogram(null)
      setDowncastEnabled(false)
      setDowncastWindows(null)
      setPreDowncastLimits(null)
      setGrayscaleEnabled(false)
      setInvertEnabled(false)
      setAutoContrastLimits(null)
      setMorphologyStack([])
      setMorphologyPreview(null)
      setThresholdPreview(null)
      setMorphologyPreviewEnabled(false)
      setThresholdPreviewEnabled(false)
      setMorphologyOpen(false)
      setThresholdingOpen(false)
      return
    }
    const meta = image.metadata
    const sizeC = meta?.Pixels?.SizeC ?? 1
    const pixelType = meta?.Pixels?.Type ?? 'uint16'
    const domainMax = getDomainMax(pixelType)

    const newSelections: any[] = []
    const newColors: [number, number, number][] = []
    const newContrastLimits: [number, number][] = []
    const namedRgb: boolean[] = []

    for (let c = 0; c < sizeC; c++) {
      newSelections.push({ t: 0, c, z: 0 })
      const omeCh = meta?.Pixels?.Channels?.[c] as { Color?: [number, number, number, number?]; Name?: string } | undefined
      const namedColor = omeCh?.Name ? NAMED_CHANNEL_COLORS[omeCh.Name] : undefined
      if (namedColor) {
        newColors.push(namedColor)
        newContrastLimits.push([0, 255])
        namedRgb.push(true)
        continue
      }
      if (omeCh?.Color) {
        newColors.push([omeCh.Color[0], omeCh.Color[1], omeCh.Color[2]])
      } else {
        newColors.push(COLOR_PALETTE[c % COLOR_PALETTE.length] as [number, number, number])
      }
      newContrastLimits.push([0, domainMax])
      namedRgb.push(false)
    }

    // Single-channel images render as grayscale (white) so the value reads as
    // intensity directly, regardless of whatever Color/Name the OME metadata
    // happens to carry.
    if (sizeC === 1) {
      newColors[0] = [255, 255, 255]
      newContrastLimits[0] = [0, domainMax]
      namedRgb[0] = false
    }

    setSelections(newSelections)
    setColors(newColors)
    setContrastLimits(newContrastLimits)
    const isRgb =
      sizeC === 3 &&
      ['Red', 'Green', 'Blue'].every(
        (name, index) => meta?.Pixels?.Channels?.[index]?.Name === name,
      )
    setChannelsVisible(Array.from({ length: sizeC }, (_, i) => isRgb || i === 0))
    // RGB inputs are represented as three Viv intensity channels. Loading and
    // showing all slots reproduces the source image on first render.
    setLoadedChannels(isRgb ? [0, 1, 2] : [0])
    setRenderTime(null)
    setMorphologyStack([])
    setMorphologyPreview(null)
    setThresholdPreview(null)
    setMorphologyPreviewEnabled(false)
    setThresholdPreviewEnabled(false)
    setMorphologyOpen(false)
    setThresholdingOpen(false)
    renderStartRef.current = performance.now()

    // Pass only the lowest pyramid level — keeping the whole `loader` array as
    // an async-function parameter would pin it (and the GeoTIFF backing it) for
    // the entire 18-channel loop, defeating release-on-close.
    const controller = new AbortController()
    estimateContrastLimits(
      image.loader[image.loader.length - 1],
      sizeC,
      domainMax,
      controller.signal,
    )
      .then((auto) => {
        if (controller.signal.aborted) return
        // Stash the optimized windows so the Reset button can restore them
        // even if downcast was on at the time the estimate landed. Named
        // (RGB) channels are kept at their [0, 255] starting limits since
        // they shouldn't be auto-windowed.
        const applied = newContrastLimits.map((cl, c) => (namedRgb[c] ? cl : auto[c]))
        setAutoContrastLimits(applied)
        // If the user toggled downcast on while this was in flight, the
        // contrast UI is already locked to [0, 255] and applying the original
        // uint16 estimate would clobber it.
        if (downcastEnabledRef.current) return
        setContrastLimits((prev) => prev.map((cl, c) => (namedRgb[c] ? cl : auto[c])))
      })
      .catch((e) => {
        if (!controller.signal.aborted) console.warn('auto-contrast failed:', e)
      })
    return () => {
      controller.abort()
    }
  }, [image])

  const onViewportLoad = useCallback(() => {
    if (renderTime === null && renderStartRef.current > 0) {
      const t = performance.now() - renderStartRef.current
      setRenderTime(t)
    }
  }, [renderTime])

  const closeImage = useCallback(() => {
    loadGenerationRef.current++
    segmentationGenerationRef.current++
    setQueuedSegmentationLoad(null)
    setSegmentationLoading(false)
    setIsLoading(false)
    setReplacing(false)
    // Mirror App.closePane's pattern: force the image=null commit synchronously
    // so deck.gl receives loader=null and segmentationLayers=[] in the same
    // render and processes the diff (MultiscaleImageLayer → BLANK_LOADER,
    // GeoJsonLayer removed) without racing the user's next interaction.
    flushSync(() => setImage(null))
  }, [setImage])

  const requestClosePane = useCallback(() => {
    onClosePane?.(closeImage)
  }, [closeImage, onClosePane])

  const loadFile = async (
    source: ImageSource,
    matchingSegmentation?: SegmentationSource,
  ) => {
    const loadGeneration = ++loadGenerationRef.current
    segmentationGenerationRef.current++
    setQueuedSegmentationLoad(null)
    setSegmentationLoading(false)
    setIsLoading(true)
    setError(null)
    setSegmentation(null)
    setSegmentationError(null)
    const start = performance.now()
    const displayName = source instanceof File ? source.name : source.name
    try {
      const result = await loadImage(source)
      const t = performance.now() - start
      const loaded = {
        loader: result.data,
        metadata: result.metadata,
        fileName: displayName,
        loadTime: t,
      }
      if (loadGeneration !== loadGenerationRef.current) {
        releaseLoaderArray(result.data)
        return
      }
      if (image) {
        // Replacing an existing image (vs. first load into an empty pane).
        //
        // deck.gl matches layers by id and only diffs them once per animation
        // frame, against the *latest* layers prop. Viv derives the image
        // layer's id from loader[0].constructor.name — "TiffPixelSource" for
        // every TIFF — so the outgoing and incoming images share an id.
        // Swapping the loader in a single commit therefore updates that layer
        // in place, keeping the old image's Tileset2D: its cached overview tile
        // (the same 0,0,0 index the reset-to-overview view re-requests) then
        // flashes under the new image until the new tiles load. A plain
        // flushSync(null) before the swap doesn't help — both commits land
        // before deck's next frame, so it never sees the BLANK_LOADER layer and
        // still diffs old→new directly.
        //
        // So we tear down to BLANK_LOADER and let deck.gl actually finalize the
        // old layer across two frames (the same two-rAF teardown closePane
        // relies on) *before* building the new one. The replacement then gets a
        // fresh, empty tileset and can never show a tile from the previous
        // image. `replacing` suppresses the dropzone so the gap reads as black
        // (a normal load), not the empty-pane prompt.
        flushSync(() => {
          setReplacing(true)
          setImage(null)
        })
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (loadGeneration !== loadGenerationRef.current) {
              releaseLoaderArray(loaded.loader)
              setReplacing(false)
              return
            }
            setImage(loaded)
            if (matchingSegmentation) {
              setQueuedSegmentationLoad({
                source: matchingSegmentation,
                loader: loaded.loader,
              })
            }
            setReplacing(false)
          })
        })
      } else {
        setImage(loaded)
        if (matchingSegmentation) {
          setQueuedSegmentationLoad({
            source: matchingSegmentation,
            loader: loaded.loader,
          })
        }
      }
    } catch (err) {
      if (loadGeneration !== loadGenerationRef.current) return
      console.error(err)
      setError(err instanceof Error ? err.message : 'Failed to load image')
    } finally {
      if (loadGeneration === loadGenerationRef.current) setIsLoading(false)
    }
  }

  // A matching segmentation remains attached to the image command until the
  // intended loader is committed. This prevents GeoJSON from loading against
  // the outgoing image during replacement.
  useEffect(() => {
    if (pendingImageLoad) {
      void loadFile(
        pendingImageLoad.source,
        pendingImageLoad.segmentation,
      )
      onPendingImageLoadConsumed()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingImageLoad])

  // These are passed to the memoized ChannelsList — they must have stable
  // references across renders or the memo won't skip work during pan.
  //
  // Toggling visibility is decoupled from the loaded-slot set so the common
  // cases (hide a channel, re-show a channel) are pure shader-uniform updates
  // with no tile reload. Only loading a *new* channel into a slot changes
  // `selections` and refetches tiles — that's unavoidable, the pixels have to
  // be read. (Reads `*Ref` so the callback identity stays stable.)
  const toggleChannel = useCallback((index: number) => {
    const visible = channelsVisibleRef.current
    const loaded = loadedChannelsRef.current
    const showVisible = (i: number, on: boolean) =>
      setChannelsVisible((prev) => {
        const next = [...prev]
        next[i] = on
        return next
      })

    if (grayscaleEnabledRef.current) {
      if (visible[index]) return

      if (!loaded.includes(index)) {
        if (loaded.length < MAX_VIV_CHANNELS) {
          setLoadedChannels((prev) => [...prev, index])
        } else {
          const evict = loaded.find((c) => !visible[c])
          if (evict === undefined) return
          setLoadedChannels((prev) => prev.map((c) => (c === evict ? index : c)))
        }
      }
      setChannelsVisible((prev) => prev.map((_, i) => i === index))
      return
    }

    if (visible[index]) {
      // Hide: keep the slot loaded, just flip the uniform. Re-showing is instant.
      showVisible(index, false)
      return
    }
    if (loaded.includes(index)) {
      // Already in a slot (previously shown, then hidden) — shader-only show.
      showVisible(index, true)
      return
    }
    if (loaded.length < MAX_VIV_CHANNELS) {
      // New channel, room to spare: add a slot. This is the one toggle that
      // changes `selections` and therefore refetches tiles.
      setLoadedChannels((prev) => [...prev, index])
      showVisible(index, true)
      return
    }
    // Slots full: reuse a hidden one if any exist; otherwise every slot is on
    // screen (MAX visible) and we no-op, matching the controls' cap.
    const evict = loaded.find((c) => !visible[c])
    if (evict === undefined) return
    setLoadedChannels((prev) => prev.map((c) => (c === evict ? index : c)))
    setChannelsVisible((prev) => {
      const next = [...prev]
      next[evict] = false
      next[index] = true
      return next
    })
  }, [])

  const setChannelColor = useCallback((index: number, hex: string) => {
    setColors((prev) => {
      const next = [...prev]
      next[index] = hexToRgb(hex)
      return next
    })
  }, [])

  const setChannelContrast = useCallback((index: number, min: number, max: number) => {
    setContrastLimits((prev) => {
      const next = [...prev]
      next[index] = [min, max]
      return next
    })
  }, [])

  // Stable image input for histogram calculations and morphology. Keeping the
  // histogram upstream of the live preview prevents automatic thresholds from
  // changing the histogram they were calculated from.
  const processingInputLoader = useMemo(() => {
    if (!image) return null
    if (downcastEnabled && downcastWindows) {
      return buildDowncastLoader(image.loader, downcastWindows)
    }
    return image.loader
  }, [image, downcastEnabled, downcastWindows])

  // Wrapped loader for the morphology/threshold preview path.
  const activeLoader = useMemo(() => {
    if (!processingInputLoader) return null
    let base = processingInputLoader
    // Morphology wraps outermost so it filters the displayed (post-downcast)
    // pixels. Saved ops chain in order (stack[0] applied first), then the
    // unsaved preview on top. Re-wrapping changes the loader identity, so Viv
    // refetches tiles via its [loader, selections] cache trigger — the same
    // refresh path downcast relies on.
    if (morphologyPreviewEnabled || thresholdPreviewEnabled) {
      for (const op of morphologyStack) {
        base = buildMorphologyLoader(base, op)
      }
      if (morphologyPreviewEnabled && morphologyPreview) {
        base = buildMorphologyLoader(base, morphologyPreview)
      }
      if (thresholdPreviewEnabled && thresholdPreview) {
        base = buildMorphologyLoader(base, thresholdPreview)
      }
    }
    return base
  }, [
    processingInputLoader,
    morphologyStack,
    morphologyPreview,
    thresholdPreview,
    morphologyPreviewEnabled,
    thresholdPreviewEnabled,
  ])

  // The displayed domain shrinks to [0, 255] when downcast is on so the
  // contrast UI's number inputs and sliders snap to the new range.
  const sourcePixelType: string = image?.metadata?.Pixels?.Type ?? 'uint16'
  // Measurements are scientific data, not a view export. Keep every
  // ROI-derived value on the original loader and source domain so downcast,
  // morphology, threshold previews, contrast, grayscale, and inversion cannot
  // make summary statistics disagree with histogram dialogs or clipboard data.
  const roiMeasurementLoader = image?.loader ?? null
  const roiMeasurementDomainMax = getDomainMax(sourcePixelType)
  const normalizedSourcePixelType = sourcePixelType.toLowerCase()
  const roiMeasurementIntegerValues =
    !['float', 'double', 'float32', 'float64'].includes(
      normalizedSourcePixelType,
    )
  const effectiveDomainMax = downcastEnabled ? 255 : getDomainMax(sourcePixelType)
  const canDowncast = !!image && sourcePixelType !== 'uint8'

  const visibleChannelIndices = useMemo(
    () =>
      channelsVisible
        .map((visible, index) => (visible ? index : -1))
        .filter((index) => index >= 0),
    [channelsVisible],
  )
  const visibleChannelSignature = visibleChannelIndices.join(',')

  // A single visible channel is an unambiguous default for click segmentation.
  // With several (or zero) visible channels we preserve the user's last choice,
  // only clamping it when a newly loaded image has fewer channels.
  useEffect(() => {
    if (visibleChannelIndices.length === 1) {
      setSmartSegmentationChannel(visibleChannelIndices[0])
      return
    }
    setSmartSegmentationChannel((current) =>
      Math.max(0, Math.min(current, Math.max(0, colors.length - 1))),
    )
  }, [colors.length, visibleChannelSignature, visibleChannelIndices])

  // Recompute per-channel histograms from the stable processing input. Walks the lowest
  // pyramid level once per channel — same cost as the auto-contrast pass and
  // small enough (~512x512 for Orion) that we don't bother fusing the two.
  useEffect(() => {
    if (!image || !processingInputLoader || selections.length === 0) {
      setHistograms([])
      return
    }
    const sizeC = selections.length
    const controller = new AbortController()
    const domainForHist = downcastEnabled ? 255 : getDomainMax(sourcePixelType)
    const integerDomain =
      downcastEnabled ||
      (sourcePixelType !== 'float' && sourcePixelType !== 'double')
    computeHistogramsForChannels(
      processingInputLoader[processingInputLoader.length - 1],
      sizeC,
      domainForHist,
      256,
      integerDomain,
      controller.signal,
    )
      .then((hs) => {
        if (controller.signal.aborted) return
        setHistograms(hs)
      })
      .catch((e) => {
        if (!controller.signal.aborted) console.warn('histogram failed:', e)
      })
    return () => {
      controller.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, processingInputLoader, selections.length])

  const toggleDowncast = useCallback(() => {
    if (!image) return
    setDowncastEnabled((prev) => {
      if (prev) {
        // Toggling OFF — restore the pre-downcast contrast limits if we have
        // them, otherwise leave the current values in place.
        if (preDowncastLimits) {
          setContrastLimits(preDowncastLimits)
        }
        setDowncastWindows(null)
        setPreDowncastLimits(null)
        return false
      }
      // Toggling ON — snapshot current limits as the conversion windows and
      // clamp the displayed contrast to [0, 255] for the uint8 view.
      setPreDowncastLimits(contrastLimits)
      setDowncastWindows(
        contrastLimits.map((cl) => ({ min: cl[0], max: cl[1] })),
      )
      setContrastLimits(contrastLimits.map(() => [0, 255] as [number, number]))
      return true
    })
  }, [image, contrastLimits, preDowncastLimits])

  const toggleGrayscale = useCallback(() => {
    const enabling = !grayscaleEnabledRef.current
    grayscaleEnabledRef.current = enabling
    if (enabling) {
      const visible = channelsVisibleRef.current
      const loaded = loadedChannelsRef.current
      const selected = visible.findIndex(Boolean)
      const keep = selected >= 0 ? selected : (loaded[0] ?? 0)
      setChannelsVisible((current) => current.map((_, i) => i === keep))
    }
    setGrayscaleEnabled(enabling)
  }, [])

  const toggleInvert = useCallback(() => {
    setInvertEnabled((prev) => !prev)
  }, [])

  const clearSegmentation = useCallback(() => {
    segmentationGenerationRef.current++
    setQueuedSegmentationLoad(null)
    setSegmentationLoading(false)
    setSegmentation(null)
    setSegmentationError(null)
    setPickedSegmentation(null)
  }, [])

  const setAnnotationToolActive = useCallback((tool: ActiveAnnotationTool | null) => {
    setAnnotationTool(tool)
    if (tool) setPickedSegmentation(null)
  }, [])

  const addFreehandRoi = useCallback((
    points: AnnotationPoint[],
    tool: AnnotationTool = 'freehand',
    options?: {
      namePrefix?: string
      smartSegmentation?: SmartSegmentationProvenance
    },
  ) => {
    const cleaned = cleanRoiPoints(points)
    const editablePoints = tool === 'freehand' ? simplifyFreehandRoiPoints(cleaned) : cleaned
    if (editablePoints.length < FREEHAND_MIN_VERTEX_COUNT) return
    const index = roiCounterRef.current++
    const previousSelectedRoiId = selectedRoiId
    const id = `${paneId}-roi-${index}-${Date.now()}`
    const color = ROI_COLORS[(index - 1) % ROI_COLORS.length]
    const roi: FreehandRoiAnnotation = {
      id,
      name: `${options?.namePrefix ?? 'Annotation'} ${index}`,
      tool,
      points: editablePoints,
      color,
      createdAt: Date.now(),
      quantification: {
        status: 'pending',
        visibleChannels: visibleChannelIndices,
      },
      smartSegmentation: options?.smartSegmentation,
    }
    pushRoiUndoAction({ type: 'create', roi, previousSelectedRoiId })
    setRois((prev) => [...prev, roi])
    setSelectedRoiId(id)
  }, [paneId, pushRoiUndoAction, selectedRoiId, visibleChannelIndices])

  useEffect(() => {
    return onSmartSegmentationStatus((status) => {
      if (status.requestId !== smartSegmentationRequestIdRef.current) return
      setSmartSegmentationUi((current) => ({
        ...current,
        message: status.message,
        progress: status.progress ?? null,
      }))
    })
  }, [])

  useEffect(
    () => onSmartSegmentationBusyChange(setSmartSegmentationGlobalBusy),
    [],
  )

  useEffect(() => {
    let active = true
    const updateModels = (models: SmartSegmentationModel[]) => {
      if (!active) return
      setSmartSegmentationModels(models)
      setSmartSegmentationModelId((current) => {
        const next = models.some((model) => model.id === current)
          ? current
          : DEFAULT_SMART_SEGMENTATION_MODEL_ID
        localStorage.setItem('smart-segmentation:model-id', next)
        return next
      })
    }
    const unsubscribe = onSmartSegmentationModelsChange(updateModels)
    void listSmartSegmentationModels()
      .then(updateModels)
      .catch((error) => {
        if (!active) return
        setSmartSegmentationUi((current) => ({
          ...current,
          error: error instanceof Error
            ? error.message
            : 'Could not load smart-segmentation models',
        }))
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  const selectSmartSegmentationModel = useCallback((modelId: string) => {
    setSmartSegmentationModelId(modelId)
    localStorage.setItem('smart-segmentation:model-id', modelId)
  }, [])

  const addSmartSegmentationModel = useCallback(async () => {
    setSmartSegmentationModelBusy(true)
    try {
      const result = await importSmartSegmentationModel()
      setSmartSegmentationModels(result.models)
      if (result.selectedModelId) {
        selectSmartSegmentationModel(result.selectedModelId)
      }
      setSmartSegmentationUi((current) => ({ ...current, error: null }))
    } catch (error) {
      setSmartSegmentationUi((current) => ({
        ...current,
        error: error instanceof Error ? error.message : 'Could not add model',
      }))
    } finally {
      setSmartSegmentationModelBusy(false)
    }
  }, [selectSmartSegmentationModel])

  const removeSelectedSmartSegmentationModel = useCallback(async () => {
    const selected = smartSegmentationModels.find(
      (model) => model.id === smartSegmentationModelId,
    )
    if (!selected || selected.source !== 'custom') return
    if (!window.confirm(`Remove "${selected.name}" from Smart Segment?`)) return
    setSmartSegmentationModelBusy(true)
    try {
      const models = await removeSmartSegmentationModel(selected.id)
      setSmartSegmentationModels(models)
      selectSmartSegmentationModel(DEFAULT_SMART_SEGMENTATION_MODEL_ID)
      setSmartSegmentationUi((current) => ({ ...current, error: null }))
    } catch (error) {
      setSmartSegmentationUi((current) => ({
        ...current,
        error: error instanceof Error ? error.message : 'Could not remove model',
      }))
    } finally {
      setSmartSegmentationModelBusy(false)
    }
  }, [
    selectSmartSegmentationModel,
    smartSegmentationModelId,
    smartSegmentationModels,
  ])

  const runSmartSegmentation = useCallback(async (point: AnnotationPoint) => {
    if (
      !image ||
      smartSegmentationAbortRef.current ||
      !acquireSmartSegmentationLock()
    ) return
    const generation = ++smartSegmentationGenerationRef.current
    const controller = new AbortController()
    smartSegmentationAbortRef.current = controller
    lastSmartSegmentationPointRef.current = [point[0], point[1]]
    const requestId = crypto.randomUUID()
    smartSegmentationRequestIdRef.current = requestId
    const started = performance.now()
    setPickedSegmentation(null)
    setSelectedRoiId(null)
    setSmartSegmentationUi({
      busy: true,
      message: 'Extracting raw image crop...',
      progress: null,
      error: null,
    })

    try {
      let previousCropSize = ''
      for (let attempt = 0; attempt < 3; attempt++) {
        const cropStarted = performance.now()
        const crop = await extractSmartSegmentationCrop({
          loader: image.loader,
          metadata: image.metadata,
          point,
          channelIndex: smartSegmentationChannel,
          mode: smartSegmentationMode,
          attempt,
          signal: controller.signal,
        })
        const cropExtractionMs = performance.now() - cropStarted
        if (generation !== smartSegmentationGenerationRef.current) return
        const cropSize =
          `${Math.round(crop.width * crop.sourceScaleX)}x` +
          `${Math.round(crop.height * crop.sourceScaleY)}`
        setSmartSegmentationUi((current) => ({
          ...current,
          message:
            attempt === 0
              ? 'Preparing smart segmentation...'
              : `Retrying with a larger crop (${attempt + 1}/3)...`,
          progress: null,
        }))
        const response = await requestSmartSegmentation({
          requestId,
          modelId: smartSegmentationModelId,
          mode: smartSegmentationMode,
          channelIndex: smartSegmentationChannel,
          width: crop.width,
          height: crop.height,
          dtype: crop.dtype,
          clickX: crop.clickX,
          clickY: crop.clickY,
          sourceScaleX: crop.sourceScaleX,
          sourceScaleY: crop.sourceScaleY,
          attempt,
          pixels: crop.pixels,
        })
        if (generation !== smartSegmentationGenerationRef.current) return
        if (response.needsLargerCrop) {
          if (attempt === 2 || cropSize === previousCropSize) {
            throw new Error(
              crop.reachedImageBoundary
                ? 'The object reaches the image boundary and cannot be segmented completely'
                : 'The object is larger than the maximum smart-segmentation crop',
            )
          }
          previousCropSize = cropSize
          continue
        }
        if (response.polygon.length < FREEHAND_MIN_VERTEX_COUNT) {
          throw new Error('The model did not return a usable object outline')
        }
        const points = response.polygon.map(
          ([x, y]) => [x + crop.originX, y + crop.originY] as AnnotationPoint,
        )
        const channelName =
          image.metadata?.Pixels?.Channels?.[smartSegmentationChannel]?.Name ??
          `Channel ${smartSegmentationChannel}`
        addFreehandRoi(points, 'polygon', {
          namePrefix: smartSegmentationMode === 'nucleus' ? 'Nucleus' : 'Cluster',
          smartSegmentation: {
            mode: smartSegmentationMode,
            channelIndex: smartSegmentationChannel,
            channelName,
            model: response.model,
            score: response.score,
            generationTimeMs: performance.now() - started,
            cropAttempts: attempt + 1,
          },
        })
        console.info('[smart-segmentation] click timings', {
          mode: smartSegmentationMode,
          channelIndex: smartSegmentationChannel,
          cropExtractionMs,
          embeddingMs: response.timings.embeddingMs,
          inferenceMs: response.timings.inferenceMs,
          modelTotalMs: response.timings.totalMs,
          clickTotalMs: performance.now() - started,
          attempt: attempt + 1,
          device: response.device,
        })
        setSmartSegmentationUi({
          busy: false,
          message: `Segmented on ${response.device} in ${response.timings.totalMs.toFixed(0)} ms`,
          progress: null,
          error: null,
        })
        return
      }
    } catch (error) {
      if (
        controller.signal.aborted ||
        generation !== smartSegmentationGenerationRef.current
      ) return
      console.error('Smart segmentation failed:', error)
      setSmartSegmentationUi({
        busy: false,
        message: null,
        progress: null,
        error: error instanceof Error ? error.message : 'Smart segmentation failed',
      })
    } finally {
      releaseSmartSegmentationLock()
      if (generation === smartSegmentationGenerationRef.current) {
        smartSegmentationAbortRef.current = null
        smartSegmentationRequestIdRef.current = null
      }
    }
  }, [
    addFreehandRoi,
    image,
    smartSegmentationChannel,
    smartSegmentationModelId,
    smartSegmentationMode,
  ])

  const retrySmartSegmentation = useCallback(() => {
    const point = lastSmartSegmentationPointRef.current
    if (point) void runSmartSegmentation(point)
  }, [runSmartSegmentation])

  // Selecting an annotation from the sidebar list pops the floating RoiInspector;
  // clear any picked cell so its inspector (same bottom-left slot) doesn't
  // stack on top. The viewer's click path already clears the other way around.
  const selectRoiFromList = useCallback((id: string | null) => {
    setSelectedRoiId(id)
    if (id) setPickedSegmentation(null)
  }, [])

  const renameRoi = useCallback((id: string, name: string) => {
    setRois((prev) =>
      prev.map((roi) => (roi.id === id ? { ...roi, name } : roi)),
    )
  }, [])

  const deleteRoi = useCallback((id: string) => {
    const index = rois.findIndex((roi) => roi.id === id)
    if (index < 0) return
    pushRoiUndoAction({ type: 'delete', roi: rois[index], index })
    setRois((prev) => prev.filter((roi) => roi.id !== id))
    setSelectedRoiId((prev) => (prev === id ? null : prev))
    setRoiHistogramModal((prev) => (prev?.roiId === id ? null : prev))
  }, [pushRoiUndoAction, rois])

  const undoLastRoiAction = useCallback(() => {
    const action = roiUndoRef.current.pop()
    if (!action) return
    setCanUndoRoiAction(roiUndoRef.current.length > 0)
    if (action.type === 'create') {
      setRois((prev) => prev.filter((roi) => roi.id !== action.roi.id))
      setSelectedRoiId(action.previousSelectedRoiId)
      setRoiHistogramModal((prev) =>
        prev?.roiId === action.roi.id ? null : prev,
      )
      return
    }
    setRois((prev) => {
      if (action.type === 'update') {
        return prev.map((roi) =>
          roi.id === action.previous.id ? action.previous : roi,
        )
      }
      if (prev.some((roi) => roi.id === action.roi.id)) return prev
      const next = [...prev]
      next.splice(Math.min(action.index, next.length), 0, action.roi)
      return next
    })
    setSelectedRoiId(action.type === 'update' ? action.previous.id : action.roi.id)
  }, [])

  const updateRoiPoints = useCallback((id: string, points: AnnotationPoint[]) => {
    const cleaned = cleanRoiPoints(points)
    if (cleaned.length < FREEHAND_MIN_VERTEX_COUNT) return
    setRois((prev) =>
      prev.map((roi) =>
        roi.id === id
          ? {
              ...roi,
              points: cleaned,
              quantification: {
                status: 'pending',
                visibleChannels: visibleChannelIndices,
              },
            }
          : roi,
      ),
    )
  }, [visibleChannelIndices])

  const commitRoiPointsEdit = useCallback((previous: FreehandRoiAnnotation) => {
    pushRoiUndoAction({ type: 'update', previous })
  }, [pushRoiUndoAction])

  // Merge annotations copied from another pane into this one. Each incoming shape gets
  // a fresh pane-scoped id and starts `pending`, so the quantification effect
  // (keyed on roiGeometrySignature) picks it up and measures it against *this*
  // pane's image and visible channels. Shapes whose geometry this pane already
  // has are skipped, so re-issuing the copy is idempotent. Each addition is
  // pushed onto the undo stack, mirroring a freehand draw.
  const importRois = useCallback(
    (incoming: FreehandRoiAnnotation[], options?: { select?: boolean }) => {
      if (!image || incoming.length === 0) return
      // Cross-pane copy passes select:false: pushing the same regions onto every
      // other pane shouldn't hijack the selection there (which also pops up the
      // RoiInspector). Direct file imports still select the last shape.
      const select = options?.select ?? true
      const seen = new Set(roisRef.current.map((roi) => roiPointsKey(roi.points)))
      const additions: FreehandRoiAnnotation[] = []
      let previousSelectedRoiId = selectedRoiIdRef.current
      for (const roi of incoming) {
        const key = roiPointsKey(roi.points)
        if (seen.has(key)) continue
        seen.add(key)
        const index = roiCounterRef.current++
        const copy: FreehandRoiAnnotation = {
          ...roi,
          id: `${paneId}-roi-${index}-${Date.now()}`,
          points: roi.points.map((p) => [p[0], p[1]] as AnnotationPoint),
          quantification: {
            status: 'pending',
            visibleChannels: visibleChannelIndices,
          },
        }
        pushRoiUndoAction({ type: 'create', roi: copy, previousSelectedRoiId })
        // When not selecting, keep each addition's undo target pointing at the
        // selection that was live before the import, so undo doesn't try to
        // restore a shape we never selected.
        if (select) previousSelectedRoiId = copy.id
        additions.push(copy)
      }
      if (additions.length === 0) return
      setRois((prev) => [...prev, ...additions])
      if (select) setSelectedRoiId(additions[additions.length - 1].id)
    },
    [image, paneId, pushRoiUndoAction, visibleChannelIndices],
  )

  // Parse GeoJSON once, then route QuPath annotation objects into the existing
  // ROI merge path and all remaining features into the segmentation overlay.
  // Mixed QuPath exports therefore load both kinds of object from one file.
  const loadGeoJsonFile = useCallback(
    async (
      source: SegmentationSource,
      expectedLoader?: LoadedImage['loader'],
    ) => {
      const targetLoader = expectedLoader ?? imageRef.current?.loader
      if (!targetLoader) return
      const generation = ++segmentationGenerationRef.current
      setSegmentationLoading(true)
      setSegmentationError(null)
      try {
        const start = performance.now()
        const { data, fileName } = await readGeoJsonFeatureCollection(source)
        if (
          generation !== segmentationGenerationRef.current ||
          imageRef.current?.loader !== targetLoader
        ) {
          return
        }
        const { annotations, segmentations } = partitionGeoJsonFeatures(data)
        const importedRois = annotationsFromGeoJson(annotations)
        if (importedRois.length > 0) importRois(importedRois)

        if (segmentations.length > 0) {
          const loaded = buildGeoJsonSegmentation(
            { type: 'FeatureCollection', features: segmentations },
            fileName,
            start,
          )
          if (
            generation !== segmentationGenerationRef.current ||
            imageRef.current?.loader !== targetLoader
          ) {
            releaseSegmentation(loaded)
            return
          }
          setSegmentation(loaded)
          setSegmentationVisible(true)
          setSegmentationMode('cell')
          setSegmentationColorMode('class')
          setSegmentationSingleColor(DEFAULT_SEGMENTATION_COLOR)
          setSegmentationClassOverrides({})
          setSegmentationFillMode('outline')
          setSegmentationOpacity(1)
          setPickedSegmentation(null)
        }

        if (importedRois.length === 0 && segmentations.length === 0) {
          throw new Error('GeoJSON contains no supported polygon features')
        }
      } catch (err) {
        if (generation !== segmentationGenerationRef.current) return
        console.error(err)
        setSegmentationError(
          err instanceof Error ? err.message : 'Failed to load GeoJSON',
        )
      } finally {
        if (generation === segmentationGenerationRef.current) {
          setSegmentationLoading(false)
        }
      }
    },
    [importRois],
  )

  useEffect(() => {
    if (
      !queuedSegmentationLoad ||
      !image ||
      image.loader !== queuedSegmentationLoad.loader
    ) {
      return
    }
    setQueuedSegmentationLoad(null)
    void loadGeoJsonFile(
      queuedSegmentationLoad.source,
      queuedSegmentationLoad.loader,
    )
  }, [image, loadGeoJsonFile, queuedSegmentationLoad])

  useEffect(() => {
    if (
      !image ||
      !pendingSegmentationFile ||
      isLoading ||
      replacing ||
      queuedSegmentationLoad
    ) {
      return
    }
    void loadGeoJsonFile(pendingSegmentationFile, image.loader)
    onPendingSegmentationFileConsumed()
  }, [
    image,
    isLoading,
    loadGeoJsonFile,
    onPendingSegmentationFileConsumed,
    pendingSegmentationFile,
    queuedSegmentationLoad,
    replacing,
  ])

  // Consume the one-shot copy handed down by App when another pane copies its
  // annotations across (see App.copyRoisToOtherPanes), then clear the slot.
  useEffect(() => {
    if (!pendingRois) return
    importRois(pendingRois, { select: false })
    onPendingRoisConsumed()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRois])

  const copyRoisToOtherPanes = useCallback(() => {
    onCopyRoisToOtherPanes(roisRef.current)
  }, [onCopyRoisToOtherPanes])

  // Dump this pane's annotations to a QuPath-style GeoJSON FeatureCollection and
  // hand it to a save dialog. Reads annotations through a ref so the identity only
  // tracks the image (for the suggested filename), not every quantification flip.
  const exportAnnotations = useCallback(() => {
    downloadAnnotationsGeoJson(roisRef.current, image?.fileName)
  }, [image])

  // Copy the chosen channels for one annotation as a single tab-separated
  // table. The dialog defaults to visible channels but may request any source
  // channel; reads always use the unprocessed source pixels.
  const copySelectedRoiHistogramCsv = useCallback(async (
    roiId: string,
    channelIndices: number[],
  ) => {
    if (!image || !roiMeasurementLoader) return
    const roi = roisRef.current.find((r) => r.id === roiId)
    if (!roi || channelIndices.length === 0) return
    const sourceChannels = image.metadata?.Pixels?.Channels ?? []
    const histograms: ChannelHistogram[] = []
    for (const channelIndex of channelIndices) {
      histograms.push(
        await computeRoiHistogramForChannel({
          loader: roiMeasurementLoader,
          points: roi.points,
          channelIndex,
          domainMax: roiMeasurementDomainMax,
          binCount: 256,
          integerDomain: roiMeasurementIntegerValues,
        }),
      )
    }
    const first = histograms[0]
    if (!first) return
    const names = channelIndices.map(
      (c) => sourceChannels[c]?.Name ?? `Channel ${c}`,
    )
    const width = first.binWidth
    const integerWidth = Number.isInteger(width)
    const lines = [[
      image.fileName,
      ...names.map((name) => `${roi.name} (${name})`),
    ].join('\t')]
    for (let i = 0; i < first.binCount; i++) {
      const low = i * width
      const lowStr = integerWidth ? String(low) : low.toFixed(4)
      lines.push([lowStr, ...histograms.map((h) => h.bins[i])].join('\t'))
    }
    await navigator.clipboard.writeText(lines.join('\n'))
  }, [
    image,
    roiMeasurementDomainMax,
    roiMeasurementIntegerValues,
    roiMeasurementLoader,
  ])

  const openCopyAnnotationChannelsDialog = useCallback(() => {
    const roiId = selectedRoiIdRef.current
    if (!image || !roiId || colors.length === 0) return
    setCopyAnnotationChannels({
      roiId,
      initialChannels:
        visibleChannelIndices.length > 0
          ? visibleChannelIndices
          : colors.map((_, index) => index),
    })
  }, [colors, image, visibleChannelIndices])

  const copyRoiHistogramCsv = useCallback(
    async (
      roiId: string,
      channelIndex: number,
      onProgress?: (frac: number) => void,
      signal?: AbortSignal,
    ) => {
      if (!image || !roiMeasurementLoader) return
      const roi = rois.find((r) => r.id === roiId)
      if (!roi) return
      const histogram = await computeRoiHistogramForChannel({
        loader: roiMeasurementLoader,
        points: roi.points,
        channelIndex,
        domainMax: roiMeasurementDomainMax,
        binCount: 256,
        integerDomain: roiMeasurementIntegerValues,
        signal,
        onProgress: (done, total) => onProgress?.(total > 0 ? done / total : 0),
      })
      if (signal?.aborted) return
      const channelName =
        image.metadata?.Pixels?.Channels?.[channelIndex]?.Name ??
        `Channel ${channelIndex}`
      const imageChannelLabel = `${image.fileName} (${channelName})`
      await navigator.clipboard.writeText(
        histogramToCsv(histogram, roi.name, imageChannelLabel),
      )
    },
    [
      image,
      roiMeasurementDomainMax,
      roiMeasurementIntegerValues,
      roiMeasurementLoader,
      rois,
    ],
  )

  const exportAllAnnotationHistograms = useCallback(async (
    channelIndices: number[],
  ): Promise<AnnotationHistogramGroup[]> => {
    if (!image || !roiMeasurementLoader || channelIndices.length === 0) return []
    const annotations = roisRef.current
    if (annotations.length === 0) return []

    const sourceChannels = image.metadata?.Pixels?.Channels ?? []
    const groups: AnnotationHistogramGroup[] = []
    for (const channelIndex of channelIndices) {
      const channelName =
        sourceChannels[channelIndex]?.Name ?? `Channel ${channelIndex}`
      const histograms: AnnotationHistogramGroup['annotations'] = []
      for (const roi of annotations) {
        histograms.push({
          name: roi.name,
          histogram: await computeRoiHistogramForChannel({
            loader: roiMeasurementLoader,
            points: roi.points,
            channelIndex,
            domainMax: roiMeasurementDomainMax,
            binCount: 256,
            integerDomain: roiMeasurementIntegerValues,
          }),
        })
      }
      groups.push({
        imageName: image.fileName,
        channelName: colors.length > 1 ? channelName : null,
        annotations: histograms,
      })
    }
    return groups
  }, [
    colors.length,
    image,
    roiMeasurementDomainMax,
    roiMeasurementIntegerValues,
    roiMeasurementLoader,
  ])

  const annotationHistogramExporter = useMemo<AnnotationHistogramExporter | null>(
    () => {
      if (!image || rois.length === 0 || colors.length === 0) return null
      const sourceChannels = image.metadata?.Pixels?.Channels ?? []
      return {
        imageName: image.fileName,
        channelNames: colors.map(
          (_, channelIndex) =>
            sourceChannels[channelIndex]?.Name ?? `Channel ${channelIndex}`,
        ),
        initialChannels:
          visibleChannelIndices.length > 0
            ? visibleChannelIndices
            : colors.map((_, channelIndex) => channelIndex),
        annotationCount: rois.length,
        exportChannels: exportAllAnnotationHistograms,
      }
    },
    [
      colors,
      exportAllAnnotationHistograms,
      image,
      rois.length,
      visibleChannelIndices,
    ],
  )

  const openCopyPaneAnnotationChannelsDialog = useCallback(() => {
    if (!image || roisRef.current.length === 0 || colors.length === 0) return
    setCopyPaneAnnotationChannels(
      visibleChannelIndices.length > 0
        ? visibleChannelIndices
        : colors.map((_, channelIndex) => channelIndex),
    )
  }, [colors, image, visibleChannelIndices])

  const copyPaneAnnotationHistograms = useCallback(async (
    channelIndices: number[],
  ) => {
    const groups = await exportAllAnnotationHistograms(channelIndices)
    const tsv = allAnnotationHistogramsToTsv(groups)
    if (tsv) await navigator.clipboard.writeText(tsv)
  }, [exportAllAnnotationHistograms])

  useEffect(() => {
    onAnnotationHistogramExporterChange(paneId, annotationHistogramExporter)
    return () => onAnnotationHistogramExporterChange(paneId, null)
  }, [
    annotationHistogramExporter,
    onAnnotationHistogramExporterChange,
    paneId,
  ])

  useEffect(() => {
    if (!image || !isActive) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableShortcutTarget(event.target)) return
      if (copyAnnotationChannels || copyPaneAnnotationChannels) return
      const key = event.key.toLowerCase()
      const command = event.metaKey || event.ctrlKey
      if (command && !event.shiftKey && !event.altKey && key === 'z') {
        event.preventDefault()
        undoLastRoiAction()
        return
      }
      if (command && !event.shiftKey && event.altKey && key === 'z') {
        event.preventDefault()
        undoLastRoiAction()
        return
      }
      if (command && !event.shiftKey && !event.altKey && key === 'c') {
        // A selected annotation has first priority. With no annotation or
        // segmentation selection, copy every annotation in the active pane.
        // Otherwise leave normal OS copy (e.g. text selection) untouched.
        if (selectedRoiId && visibleChannelIndices.length > 0) {
          event.preventDefault()
          openCopyAnnotationChannelsDialog()
        } else if (
          !pickedSegmentation &&
          rois.length > 0 &&
          colors.length > 0
        ) {
          event.preventDefault()
          openCopyPaneAnnotationChannelsDialog()
        }
        return
      }
      if (command && event.shiftKey && !event.altKey && key === 'c') {
        if (selectedRoiId && visibleChannelIndices.length > 0) {
          event.preventDefault()
          openCopyAnnotationChannelsDialog()
        }
        return
      }
      if (command && !event.shiftKey && event.altKey && key === 'c') {
        if (rois.length > 0 && canCopyRois) {
          event.preventDefault()
          copyRoisToOtherPanes()
        }
        return
      }
      if (command && event.shiftKey && !event.altKey && key === 'h') {
        event.preventDefault()
        setAnnotationToolActive(null)
        return
      }
      if (command && event.shiftKey && !event.altKey && key === 'f') {
        event.preventDefault()
        setAnnotationToolActive(annotationTool === 'freehand' ? null : 'freehand')
        return
      }
      if (command && event.shiftKey && !event.altKey && key === 'r') {
        event.preventDefault()
        setAnnotationToolActive(annotationTool === 'rectangle' ? null : 'rectangle')
        return
      }
      if (command && event.shiftKey && !event.altKey && key === 'p') {
        event.preventDefault()
        setAnnotationToolActive(annotationTool === 'polygon' ? null : 'polygon')
        return
      }
      if (command && event.shiftKey && !event.altKey && key === 'e') {
        event.preventDefault()
        setAnnotationToolActive(annotationTool === 'ellipse' ? null : 'ellipse')
        return
      }
      if (command && event.shiftKey && !event.altKey && key === 's') {
        event.preventDefault()
        setAnnotationToolActive(annotationTool === 'smart' ? null : 'smart')
        return
      }
      if (!command && event.shiftKey && !event.altKey && event.key === 'Delete' && selectedRoiId) {
        event.preventDefault()
        deleteRoi(selectedRoiId)
        return
      }
      if (command || event.altKey || event.shiftKey) return
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedRoiId) {
        event.preventDefault()
        deleteRoi(selectedRoiId)
        return
      }
      if (ANNOTATION_TOOLS.includes(key as AnnotationTool)) {
        event.preventDefault()
        const tool = key as AnnotationTool
        setAnnotationToolActive(annotationTool === tool ? null : tool)
        return
      }
      if (event.key === 'Escape') {
        if (annotationTool) {
          event.preventDefault()
          setAnnotationToolActive(null)
          return
        }
        if (selectedRoiId) {
          event.preventDefault()
          setSelectedRoiId(null)
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [
    copyRoisToOtherPanes,
    deleteRoi,
    canCopyRois,
    annotationTool,
    colors.length,
    copyAnnotationChannels,
    copyPaneAnnotationChannels,
    image,
    isActive,
    rois.length,
    selectedRoiId,
    visibleChannelIndices,
    openCopyAnnotationChannelsDialog,
    openCopyPaneAnnotationChannelsDialog,
    pickedSegmentation,
    setAnnotationToolActive,
    undoLastRoiAction,
  ])

  // Native menu actions are broadcast to every pane; only the active one
  // should act. isActiveRef lets the handlers read the current active flag
  // without resubscribing each time activation changes.
  const isActiveRef = useRef(isActive)
  useEffect(() => {
    isActiveRef.current = isActive
  }, [isActive])

  const segmentationLoaded = segmentation !== null
  useEffect(() => {
    const offClose = onMenuEvent('close-segmentation', () => {
      if (isActiveRef.current && segmentationLoaded) clearSegmentation()
    })
    return () => offClose()
  }, [segmentationLoaded, clearSegmentation])

  useEffect(() => {
    const offCloseImage = onMenuEvent('close-image', () => {
      if (!isActiveRef.current || !image) return
      closeImage()
    })
    const offClosePane = onMenuEvent('close-pane', () => {
      if (!isActiveRef.current || !onClosePane) return
      requestClosePane()
    })
    const offType = onMenuEvent('set-type', ({ type, scope }) => {
      if ((scope === 'active' && !isActiveRef.current) || !image) return
      const wantsDowncast = type === 'uint8'
      if (wantsDowncast === downcastEnabled) return
      if (wantsDowncast && !canDowncast) return
      toggleDowncast()
    })
    return () => {
      offCloseImage()
      offClosePane()
      offType()
    }
  }, [
    image,
    downcastEnabled,
    canDowncast,
    closeImage,
    onClosePane,
    requestClosePane,
    toggleDowncast,
  ])

  useEffect(() => {
    const offMorph = onMenuEvent('morphology', () => {
      if (!isActiveRef.current || !image) return
      setMorphologyOpen(true)
    })
    return () => offMorph()
  }, [image])

  useEffect(() => {
    const offThresholding = onMenuEvent('thresholding', () => {
      if (!isActiveRef.current || !image) return
      setThresholdingOpen(true)
    })
    return () => offThresholding()
  }, [image])

  // Stable identities so the modal's debounced live-preview effect doesn't
  // re-fire on every Pane render (Pane re-renders on every pan via viewState).
  const handleMorphologyChange = useCallback((cfg: MorphologyConfig | null) => {
    setMorphologyPreview(cfg)
  }, [])
  const handleMorphologySave = useCallback((cfg: MorphologyConfig) => {
    // Bake the op into the stack; clear the preview so it isn't double-counted
    // on top of the copy we just committed.
    setMorphologyStack((prev) => [...prev, cfg])
    setMorphologyPreview(null)
  }, [])
  const handleThresholdChange = useCallback((cfg: MorphologyConfig | null) => {
    setThresholdPreview(cfg)
  }, [])
  const handleThresholdSave = useCallback((cfg: MorphologyConfig) => {
    setMorphologyStack((prev) => [...prev, cfg])
    setThresholdPreview(null)
  }, [])
  const handleMorphologyReset = useCallback(() => {
    setMorphologyStack([])
    setMorphologyPreview(null)
    setThresholdPreview(null)
  }, [])
  // The channel set offered in the native "Selected Annotation Channel
  // Histograms" submenu. We only read it from a *complete* quantification, but
  // we retain the last known set while quantification is recomputing. Dragging
  // a vertex re-pends quantification every frame, so without this retention the
  // list would collapse to [] and snap back as edits settle — each flip
  // rebuilds the native menu and makes the macOS menubar blink. The channel set
  // itself doesn't change when you move a vertex (only the measured values do),
  // so holding the previous set is correct as well as flicker-free.
  const lastSelectedRoiChannelsRef = useRef<
    { channelIndex: number; channelName: string }[]
  >([])
  const selectedRoiMenuChannels = useMemo(() => {
    const roi = selectedRoiId
      ? rois.find((candidate) => candidate.id === selectedRoiId)
      : null
    if (!roi) {
      lastSelectedRoiChannelsRef.current = []
      return lastSelectedRoiChannelsRef.current
    }
    if (roi.quantification.status !== 'complete') {
      return lastSelectedRoiChannelsRef.current
    }
    lastSelectedRoiChannelsRef.current = roi.quantification.channels.map(
      (channel) => ({
        channelIndex: channel.channelIndex,
        channelName: channel.channelName,
      }),
    )
    return lastSelectedRoiChannelsRef.current
  }, [rois, selectedRoiId])

  // Channels offered in the native Image ▸ Expand Histogram submenu — one per
  // channel, matching the per-channel "Expand" buttons in the controls panel
  // (which render for every channel via colors.map, hidden ones included).
  // Names come from OME metadata, falling back to "Channel N". We key off
  // colors.length rather than `colors` itself so a color/contrast edit doesn't
  // rebuild this array; even if it did, publish()'s content dedupe would skip
  // the redundant menu:state send.
  const channelCount = colors.length
  const imageMenuChannels = useMemo(() => {
    if (!image) return []
    const sourceChannels = image.metadata?.Pixels?.Channels ?? []
    return Array.from({ length: channelCount }, (_, i) => ({
      channelIndex: i,
      channelName: sourceChannels[i]?.Name ?? `Channel ${i}`,
    }))
  }, [image, channelCount])

  const snapshotLegend = useMemo<SnapshotLegend>(() => {
    const sourceChannels = image?.metadata?.Pixels?.Channels ?? []
    return {
      imageName: image?.fileName ?? 'Image',
      channels: visibleChannelIndices.map((channelIndex) => ({
        name: sourceChannels[channelIndex]?.Name ?? `Channel ${channelIndex}`,
        color: grayscaleEnabled
          ? [255, 255, 255]
          : colors[channelIndex] ?? [255, 255, 255],
      })),
      annotations: rois.map((roi) => ({
        name: roi.name,
        // Selected annotations render with the viewer's yellow highlight
        // instead of their stored ROI color.
        color:
          roi.id === selectedRoiId
            ? [255, 235, 0]
            : roi.color,
      })),
    }
  }, [
    colors,
    grayscaleEnabled,
    image,
    rois,
    selectedRoiId,
    visibleChannelIndices,
  ])
  const snapshotScaleBar = useMemo(
    () => calculateViewScaleBar(
      (viewState ?? initialViewState)?.zoom ?? 0,
      image?.metadata,
    ),
    [image, initialViewState, viewState],
  )

  // Push this pane's slice of menu state up whenever any of the relevant
  // values change. The bridge aggregates across panes and ships to main so
  // the native menu's checkmarks and enabled states stay current.
  useEffect(() => {
    reportPaneMenuState(paneId, {
      hasImage: image !== null,
      hasSegmentation: segmentation !== null,
      downcastEnabled,
      canDowncast,
      annotationTool,
      freehandMode,
      hasRois: rois.length > 0,
      hasSelectedRoi: selectedRoiId !== null,
      canCopyRoisToPanes: canCopyRois,
      canUndoRoiAction,
      canCopySelectedRoiHistogram:
        image !== null && selectedRoiId !== null && visibleChannelIndices.length > 0,
      canCopyImageAnnotationHistograms:
        image !== null &&
        rois.length > 0 &&
        selectedRoiId === null &&
        pickedSegmentation === null &&
        colors.length > 0,
      canCopyAllAnnotationHistograms:
        image !== null && rois.length > 0 && visibleChannelIndices.length > 0,
      selectedRoiChannels: selectedRoiMenuChannels,
      imageChannels: imageMenuChannels,
    })
    return () => {
      removePaneMenuState(paneId)
    }
  }, [
    paneId,
    image,
    segmentation,
    downcastEnabled,
    canDowncast,
    annotationTool,
    freehandMode,
    rois.length,
    selectedRoiId,
    pickedSegmentation,
    canCopyRois,
    canUndoRoiAction,
    selectedRoiMenuChannels,
    imageMenuChannels,
    colors.length,
    visibleChannelIndices.length,
  ])

  // Restore a channel to its first-good-guess contrast window. In downcast
  // mode there's no "optimized" pre-image — the conversion baked the original
  // estimate at the moment of toggle — so we snap back to the full uint8
  // range, which is the equivalent neutral starting point.
  const resetChannelContrast = useCallback(
    (i: number) => {
      if (downcastEnabled) {
        setChannelContrast(i, 0, 255)
        return
      }
      const orig = autoContrastLimits?.[i]
      if (orig) {
        setChannelContrast(i, orig[0], orig[1])
      } else {
        setChannelContrast(i, 0, getDomainMax(sourcePixelType))
      }
    },
    [downcastEnabled, autoContrastLimits, setChannelContrast, sourcePixelType],
  )

  // Stable callbacks for the histogram strip — passed through the memoized
  // ChannelsList, so they must not change identity per render.
  const openHistogramModal = useCallback((index: number) => {
    setRoiHistogramModal(null)
    setHistogramModalChannel(index)
  }, [])

  const openRoiHistogramModal = useCallback((roiId: string, channelIndex: number) => {
    setHistogramModalChannel(null)
    setRoiModalHistogram(null)
    setRoiHistogramModal({ roiId, channelIndex })
  }, [])

  // Image ▸ Expand Histogram ▸ <channel> opens that channel's histogram modal,
  // the menu equivalent of the per-channel "Expand" button in the controls.
  useEffect(() => {
    const offOpenChannelHistogram = onMenuEvent(
      'open-channel-histogram',
      (channelIndex) => {
        if (!isActiveRef.current || !image) return
        openHistogramModal(channelIndex)
      },
    )
    return () => offOpenChannelHistogram()
  }, [image, openHistogramModal])

  useEffect(() => {
    const offAnnotationTool = onMenuEvent('set-annotation-tool', (tool) => {
      if (!isActiveRef.current || !image) return
      setAnnotationToolActive(tool)
    })
    const offFreehand = onMenuEvent('set-freehand-mode', (active) => {
      if (!isActiveRef.current || !image) return
      setAnnotationToolActive(active ? 'freehand' : null)
    })
    const offUndo = onMenuEvent('undo-roi-action', () => {
      if (!isActiveRef.current) return
      undoLastRoiAction()
    })
    const offDelete = onMenuEvent('delete-selected-roi', () => {
      if (!isActiveRef.current) return
      const selected = selectedRoiIdRef.current
      if (selected) deleteRoi(selected)
    })
    const offClearSelection = onMenuEvent('clear-roi-selection', () => {
      if (!isActiveRef.current) return
      setSelectedRoiId(null)
    })
    const offCopyHistogram = onMenuEvent('copy-selected-roi-histogram', () => {
      if (!isActiveRef.current) return
      openCopyAnnotationChannelsDialog()
    })
    const offCopyImageHistograms = onMenuEvent(
      'copy-image-annotation-histograms',
      () => {
        if (!isActiveRef.current || roisRef.current.length === 0) return
        openCopyPaneAnnotationChannelsDialog()
      },
    )
    const offOpenChannelHistogram = onMenuEvent(
      'open-selected-roi-channel-histogram',
      (channelIndex) => {
        if (!isActiveRef.current) return
        const selected = selectedRoiIdRef.current
        if (selected) openRoiHistogramModal(selected, channelIndex)
      },
    )
    const offCopyToPanes = onMenuEvent('copy-rois-to-panes', () => {
      if (!isActiveRef.current || roisRef.current.length === 0) return
      copyRoisToOtherPanes()
    })
    const offExport = onMenuEvent('export-annotations', () => {
      if (!isActiveRef.current || roisRef.current.length === 0) return
      exportAnnotations()
    })
    const offExportView = onMenuEvent('export-view-options', (scale) => {
      if (!isActiveRef.current || !image) return
      setExportDialogScale(scale)
    })
    return () => {
      offAnnotationTool()
      offFreehand()
      offUndo()
      offDelete()
      offClearSelection()
      offCopyHistogram()
      offCopyImageHistograms()
      offOpenChannelHistogram()
      offCopyToPanes()
      offExport()
      offExportView()
    }
  }, [
    copyRoiHistogramCsv,
    copyRoisToOtherPanes,
    deleteRoi,
    exportAnnotations,
    image,
    openCopyAnnotationChannelsDialog,
    openCopyPaneAnnotationChannelsDialog,
    openRoiHistogramModal,
    setAnnotationToolActive,
    snapshotLegend,
    undoLastRoiAction,
  ])

  const beginSnapshotExport = useCallback(
    (request: SnapshotExportRequest) => {
      if (!image) return
      setExportDialogScale(null)
      if (!request.includeOverlays) {
        setPendingSnapshot(request)
        return
      }
      const canvas =
        containerRef.current?.querySelector<HTMLCanvasElement>(
          'canvas#deckgl-overlay',
        )
      if (!canvas) {
        window.alert('The image view is not ready to export.')
        return
      }
      void exportViewSnapshot(
        canvas,
        image.fileName,
        request,
        snapshotLegend,
        snapshotScaleBar,
      ).catch((error) => {
        console.error('view snapshot export failed:', error)
        window.alert(
          error instanceof Error
            ? error.message
            : 'The image view could not be exported.',
        )
      })
    },
    [image, snapshotLegend, snapshotScaleBar],
  )

  const capturePendingSnapshot = useCallback(
    (canvas: HTMLCanvasElement) => {
      if (!pendingSnapshot || !image || snapshotCapturingRef.current) return
      snapshotCapturingRef.current = true
      // exportViewSnapshot copies the WebGL canvas into a separate 2D canvas
      // before its first await. Restore overlays immediately after that copy
      // instead of leaving the live viewer bare while the save dialog is open.
      const exportPromise = exportViewSnapshot(
        canvas,
        image.fileName,
        pendingSnapshot,
        snapshotLegend,
        snapshotScaleBar,
      )
      setPendingSnapshot(null)
      void exportPromise
        .catch((error) => {
          console.error('view snapshot export failed:', error)
          window.alert(
            error instanceof Error
              ? error.message
              : 'The image view could not be exported.',
          )
        })
        .finally(() => {
          snapshotCapturingRef.current = false
        })
    },
    [image, pendingSnapshot, snapshotLegend, snapshotScaleBar],
  )

  // Cache for full-res histograms: keyed by channel index, scoped to the
  // current activeLoader. Cleared whenever the loader identity changes
  // (image swap or downcast toggle) so we don't serve stale counts.
  const fullResCacheRef = useRef<Map<number, ChannelHistogram>>(new Map())
  useEffect(() => {
    fullResCacheRef.current = new Map()
  }, [activeLoader])

  // Walk the level-0 tiles to build a histogram over every pixel, then push
  // CSV to the clipboard. `onProgress` lets the modal show a tile-completion
  // percentage during the (potentially long) read. Cached so a second copy
  // for the same channel is instant.
  const copyFullResHistogramCsv = useCallback(
    async (
      channelIndex: number,
      onProgress?: (frac: number) => void,
      signal?: AbortSignal,
    ) => {
      if (!activeLoader) return
      let h = fullResCacheRef.current.get(channelIndex)
      if (!h) {
        const domain = downcastEnabled ? 255 : getDomainMax(sourcePixelType)
        const integer =
          downcastEnabled ||
          (sourcePixelType !== 'float' && sourcePixelType !== 'double')
        h = await computeFullResHistogramForChannel(
          activeLoader,
          channelIndex,
          domain,
          256,
          integer,
          signal,
          (done, total) => onProgress?.(total > 0 ? done / total : 0),
        )
        if (signal?.aborted) return
        fullResCacheRef.current.set(channelIndex, h)
      } else {
        onProgress?.(1)
      }
      const channelName =
        image?.metadata?.Pixels?.Channels?.[channelIndex]?.Name ??
        `Channel ${channelIndex}`
      await navigator.clipboard.writeText(histogramToCsv(h, channelName))
    },
    [activeLoader, downcastEnabled, image, sourcePixelType],
  )

  // What we hand to Viv: the *loaded slot set* (not just the visible channels),
  // with Viv's `channelsVisible` shader uniform hiding the off ones. Because
  // `selections` keys Viv's tile cache (updateTriggers.getTileData =
  // [loader, selections]), keeping it stable across visibility toggles makes a
  // toggle a shader-only update — no reloadAll(), no blank tiles refilling.
  // `selections` (and the tile refetch) only changes when a new channel is
  // loaded into a slot.
  //
  // `loadedSlots` also guards the one-frame window right after an image swap,
  // where the layout effect has cleared `selections` but `loadedChannels` hasn't
  // repopulated yet — it drops any slot index that's out of range so all four
  // arrays stay the same length (Viv requires that).
  //
  // Split into independent memos so a contrast/color tweak doesn't rebuild the
  // `selections` array: a fresh reference there (even with identical contents)
  // would trip the cache trigger and force a full grid refetch.
  const loadedSlots = useMemo(
    () => loadedChannels.filter((i) => i < selections.length),
    [loadedChannels, selections],
  )
  const activeSelections = useMemo(
    () => loadedSlots.map((i) => selections[i]),
    [loadedSlots, selections],
  )
  const activeColors = useMemo(
    () =>
      grayscaleEnabled
        ? loadedSlots.map(() => [255, 255, 255] as [number, number, number])
        : loadedSlots.map((i) => colors[i]),
    [loadedSlots, colors, grayscaleEnabled],
  )
  const activeContrastLimits = useMemo(
    () => loadedSlots.map((i) => contrastLimits[i]),
    [loadedSlots, contrastLimits],
  )
  const activeVisible = useMemo(
    () => loadedSlots.map((i) => channelsVisible[i] ?? false),
    [loadedSlots, channelsVisible],
  )

  // What the user sees as "on" — drives the N/MAX cap label and toggle gating
  // in the controls. Counts visible channels, not loaded slots.
  const activeCount = channelsVisible.reduce((n, v) => (v ? n + 1 : n), 0)
  const roiGeometrySignature = useMemo(
    () =>
      rois
        .map((roi) =>
          `${roi.id}:${roi.points
            .map((p) => `${p[0].toFixed(3)},${p[1].toFixed(3)}`)
            .join(';')}`,
        )
        .join('|'),
    [rois],
  )
  const roiHistogramSignature = useMemo(() => {
    if (!roiHistogramModal) return ''
    const roi = rois.find((r) => r.id === roiHistogramModal.roiId)
    if (!roi) return ''
    return `${roi.id}:${roiHistogramModal.channelIndex}:${roi.points
      .map((p) => `${p[0].toFixed(3)},${p[1].toFixed(3)}`)
      .join(';')}`
  }, [roiHistogramModal, rois])

  useEffect(() => {
    if (!image || !roiMeasurementLoader || rois.length === 0) return
    const controller = new AbortController()
    const visibleChannels = visibleChannelIndices
    const sourceChannels = image.metadata?.Pixels?.Channels ?? []
    const sizeC = image.metadata?.Pixels?.SizeC ?? selections.length
    const channelNames = Array.from(
      { length: sizeC },
      (_, i) => sourceChannels[i]?.Name ?? `Channel ${i}`,
    )
    const pixelType =
      image.metadata?.Pixels?.Type ??
      ((image.loader[0] as { dtype?: string } | undefined)?.dtype ?? undefined)

    setRois((prev) =>
      prev.map((roi) => ({
        ...roi,
        quantification: { status: 'running', visibleChannels },
      })),
    )

    ;(async () => {
      for (const roi of rois) {
        try {
          const result = await quantifyFreehandRoi({
            loader: roiMeasurementLoader,
            points: roi.points,
            visibleChannels,
            channelNames,
            pixelType,
            signal: controller.signal,
          })
          if (controller.signal.aborted) return
          setRois((prev) =>
            prev.map((current) =>
              current.id === roi.id
                ? {
                    ...current,
                    quantification: {
                      status: 'complete',
                      visibleChannels,
                      geometry: result.geometry,
                      channels: result.channels,
                      elapsedMs: result.elapsedMs,
                    },
                  }
                : current,
            ),
          )
        } catch (err) {
          if (controller.signal.aborted) return
          setRois((prev) =>
            prev.map((current) =>
              current.id === roi.id
                ? {
                    ...current,
                    quantification: {
                      status: 'error',
                      visibleChannels,
                      error:
                        err instanceof Error
                          ? err.message
                          : 'Annotation quantification failed',
                    },
                  }
                : current,
            ),
          )
        }
      }
    })()

    return () => {
      controller.abort()
    }
    // `roiGeometrySignature` ignores quantification status, so marking annotations as
    // running/complete does not restart this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    image,
    roiGeometrySignature,
    roiMeasurementLoader,
    visibleChannelSignature,
  ])

  useEffect(() => {
    if (!image || !roiMeasurementLoader || !roiHistogramModal) {
      setRoiModalHistogram(null)
      return
    }
    const roi = rois.find((r) => r.id === roiHistogramModal.roiId)
    if (!roi) {
      setRoiModalHistogram(null)
      return
    }
    const controller = new AbortController()
    setRoiModalHistogram(null)
    computeRoiHistogramForChannel({
      loader: roiMeasurementLoader,
      points: roi.points,
      channelIndex: roiHistogramModal.channelIndex,
      domainMax: roiMeasurementDomainMax,
      binCount: 256,
      integerDomain: roiMeasurementIntegerValues,
      signal: controller.signal,
    })
      .then((histogram) => {
        if (!controller.signal.aborted) setRoiModalHistogram(histogram)
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          console.warn('Annotation histogram failed:', err)
        }
      })
    return () => {
      controller.abort()
    }
  }, [
    image,
    roiHistogramModal,
    roiHistogramSignature,
    roiMeasurementDomainMax,
    roiMeasurementIntegerValues,
    roiMeasurementLoader,
    rois,
  ])
  const hasImage = image !== null

  const isPaneDrag = (e: React.DragEvent) =>
    Array.from(e.dataTransfer.types).includes(PANE_DRAG_MIME)

  const dropZoneAt = (e: React.DragEvent): PaneDropZone => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - rect.left) / rect.width
    const y = (e.clientY - rect.top) / rect.height
    if (x >= 0.25 && x <= 0.75 && y >= 0.25 && y <= 0.75) return 'center'

    const distances: [PaneDropZone, number][] = [
      ['left', x],
      ['right', 1 - x],
      ['top', y],
      ['bottom', 1 - y],
    ]
    distances.sort((a, b) => a[1] - b[1])
    return distances[0][0]
  }

  const clearDropState = useCallback(() => {
    setDragOver(false)
    setDropZone(null)
  }, [])

  useEffect(() => {
    window.addEventListener('dragend', clearDropState)
    window.addEventListener('drop', clearDropState)
    return () => {
      window.removeEventListener('dragend', clearDropState)
      window.removeEventListener('drop', clearDropState)
    }
  }, [clearDropState])

  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    const paneDrag = isPaneDrag(e)
    e.dataTransfer.dropEffect = paneDrag ? 'move' : 'copy'
    if (paneDrag && isDragSource) {
      clearDropState()
      return
    }
    setDragOver(!paneDrag)
    setDropZone(dropZoneAt(e))
  }
  const onDragLeave = (e: React.DragEvent) => {
    // Ignore spurious leave events when transitioning to a child element.
    if (e.currentTarget.contains(e.relatedTarget as Node)) return
    clearDropState()
  }
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    const zone = dropZoneAt(e)
    clearDropState()
    const srcId = e.dataTransfer.getData(PANE_DRAG_MIME)
    if (srcId) {
      if (srcId !== paneId) onPaneDrop(srcId, zone)
      return
    }
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length > 0) onLoadFiles(files, zone)
  }

  const onLabelDragStart = (e: React.DragEvent) => {
    e.dataTransfer.setData(PANE_DRAG_MIME, paneId)
    e.dataTransfer.effectAllowed = 'move'
    setIsDragSource(true)
  }
  const onLabelDragEnd = () => {
    setIsDragSource(false)
    clearDropState()
  }

  const selectedRoi = selectedRoiId
    ? rois.find((roi) => roi.id === selectedRoiId) ?? null
    : null
  const roiHistogramRoi = roiHistogramModal
    ? rois.find((roi) => roi.id === roiHistogramModal.roiId) ?? null
    : null
  const copyAnnotationRoi = copyAnnotationChannels
    ? rois.find((roi) => roi.id === copyAnnotationChannels.roiId) ?? null
    : null
  const roiHistogramDomainMax = roiMeasurementDomainMax
  const roiHistogramContrast =
    roiHistogramModal === null
      ? [0, roiHistogramDomainMax] as [number, number]
      : downcastEnabled
      ? preDowncastLimits?.[roiHistogramModal.channelIndex] ??
        autoContrastLimits?.[roiHistogramModal.channelIndex] ??
        [0, roiHistogramDomainMax] as [number, number]
      : contrastLimits[roiHistogramModal.channelIndex] ??
        [0, roiHistogramDomainMax] as [number, number]

  return (
    <div
      ref={containerRef}
      className={`pane${showActive && isActive ? ' active' : ''}${
        annotationMode ? ' annotating' : ''
      }${
        annotationTool === 'smart' && smartSegmentationGlobalBusy
          ? ' smart-segmentation-busy'
          : ''
      }`}
      style={{ flex: `${flex} 1 0` }}
      // Capture phase so a click anywhere in the pane (including the deck.gl
      // canvas) marks it active before the interaction it triggers. Skipped
      // when already active to avoid a redundant state update per pointerdown.
      onPointerDownCapture={isActive ? undefined : onActivate}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {dropZone && (
        <div className="pane-drop-overlay" aria-hidden="true">
          <div className={`pane-drop-preview ${dropZone}`} />
        </div>
      )}
      <div
        className={`pane-label${isDragSource ? ' dragging' : ''}`}
        draggable
        onDragStart={onLabelDragStart}
        onDragEnd={onLabelDragEnd}
        title="Drag to reorder"
      >
        {paneLabel && (
          <>
            <span>{paneLabel}</span>
            <div style={{ flex: 1 }} />
          </>
        )}
        <button className="btn-icon" onClick={onSplitRight} title="Split right">
          |
        </button>
        <button className="btn-icon" onClick={onSplitBelow} title="Split below">
          -
        </button>
        {onClosePane && (
          <button
            className="btn-icon"
            onClick={requestClosePane}
            title="Close pane"
          >
            x
          </button>
        )}
      </div>

      {!hasImage && !replacing && (
        <div className={`dropzone${dragOver ? ' dragover' : ''}`}>
          <h1>WSI viewer</h1>
          <p>Drag and drop TIFF, JPEG, PNG, OpenSlide, or OME-Zarr images, optionally with GeoJSON segmentation</p>
          <button className="btn" onClick={() => fileInputRef.current?.click()}>
            Or choose files
          </button>
          <button
            className="btn"
            onClick={() => window.ipcRenderer.send('image:pick-zarr')}
          >
            Choose OME-Zarr folder
          </button>
          <input
            ref={fileInputRef}
            className="file-input"
            type="file"
            accept=".tif,.tiff,.ome.tif,.ome.tiff,.png,.jpg,.jpeg,.avs,.bif,.czi,.dcm,.mrxs,.ndpi,.scn,.svs,.svslide,.vms,.vmu,.geojson,.json"
            multiple
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              if (files.length > 0) onLoadFiles(files, 'center')
              // Reset so picking the same file(s) again still fires change.
              e.target.value = ''
            }}
          />
          {otherPanes.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center' }}>
              <p style={{ color: '#888', fontSize: '0.8rem', margin: 0 }}>Or mirror another pane:</p>
              {otherPanes.map((img, i) => (
                <button key={i} className="btn" onClick={() => setImage(img)}>
                  Mirror {img.fileName}
                </button>
              ))}
            </div>
          )}
          {isLoading && <div className="loading">Loading...</div>}
          {error && <div className="error">{error}</div>}
          {segmentationLoading && <div className="loading">Loading segmentation...</div>}
          {segmentationError && <div className="error">{segmentationError}</div>}
        </div>
      )}

      {dims.width > 0 && dims.height > 0 && (
        <LowDprViewer
          // Persistent mount: deck.gl/luma 9.x leaks the WebGLDevice's
          // window resize listener on finalize, which keeps the entire Deck
          // graph alive across image close. Mounting once per pane and
          // letting deck.gl diff layers between images uses the working
          // path (layer diff finalizes individual layers cleanly), avoiding
          // the broken full-teardown path.
          loader={activeLoader}
          imageMetadata={image?.metadata}
          contrastLimits={activeContrastLimits}
          colors={activeColors}
          channelsVisible={activeVisible}
          selections={activeSelections}
          invertBackground={invertEnabled}
          exportOverlaysVisible={
            pendingSnapshot === null || pendingSnapshot.includeOverlays
          }
          height={dims.height}
          width={dims.width}
          initialViewState={initialViewState}
          viewState={viewState}
          segmentation={segmentation}
          segmentationVisible={segmentationVisible}
          segmentationMode={segmentationMode}
          segmentationColorMode={segmentationColorMode}
          segmentationSingleColor={segmentationSingleColor}
          segmentationClassOverrides={segmentationClassOverrides}
          segmentationFillMode={segmentationFillMode}
          segmentationOpacity={segmentationOpacity}
          pickedSegmentation={pickedSegmentation}
          rois={rois}
          selectedRoiId={selectedRoiId}
          annotationFillMode={annotationFillMode}
          annotationTool={annotationTool}
          smartSegmentationBusy={smartSegmentationGlobalBusy}
          onViewportLoad={onViewportLoad}
          onViewStateChange={({ viewState: vs }) => onViewStateChange(vs)}
          onAfterRender={capturePendingSnapshot}
          onPickFeature={setPickedSegmentation}
          onCreateRoi={addFreehandRoi}
          onSmartSegment={(point) => {
            void runSmartSegmentation(point)
          }}
          onUpdateRoiPoints={updateRoiPoints}
          onCommitRoiEdit={commitRoiPointsEdit}
          onSelectRoi={setSelectedRoiId}
        />
      )}

      {hasImage && segmentation && pickedSegmentation && (
        <SegmentationInspector
          picked={pickedSegmentation}
          onClose={() => setPickedSegmentation(null)}
        />
      )}

      {hasImage && selectedRoi && (
        <RoiInspector
          roi={selectedRoi}
          onClose={() => setSelectedRoiId(null)}
          onRename={renameRoi}
          onCopyRoiHistogram={copyRoiHistogramCsv}
          onExpandRoiHistogram={openRoiHistogramModal}
        />
      )}

      {hasImage && !controlsOpen && (
        <button
          className="controls-toggle"
          onClick={() => setControlsOpen(true)}
          title="Show controls"
        >
          {"<"}
        </button>
      )}

      {hasImage && histogramModalChannel !== null && image && (
        <HistogramModal
          channelIndex={histogramModalChannel}
          channelName={
            image.metadata?.Pixels?.Channels?.[histogramModalChannel]?.Name ??
            `Channel ${histogramModalChannel}`
          }
          histogram={histograms[histogramModalChannel] ?? null}
          color={colors[histogramModalChannel] ?? [255, 255, 255]}
          contrastMin={contrastLimits[histogramModalChannel]?.[0] ?? 0}
          contrastMax={contrastLimits[histogramModalChannel]?.[1] ?? effectiveDomainMax}
          domainMax={effectiveDomainMax}
          // Float images use fractional contrast values; integer images round
          // drags to whole numbers so the contrast inputs stay in step.
          integerValues={
            downcastEnabled ||
            (sourcePixelType !== 'float' && sourcePixelType !== 'double')
          }
          onChangeContrast={(min, max) =>
            setChannelContrast(histogramModalChannel, min, max)
          }
          onReset={() => resetChannelContrast(histogramModalChannel)}
          onCopyCsv={(onProgress, signal) =>
            copyFullResHistogramCsv(histogramModalChannel, onProgress, signal)
          }
          onClose={() => setHistogramModalChannel(null)}
        />
      )}

      {hasImage && morphologyOpen && image && (
        <MorphologyModal
          channelNames={colors.map(
            (_, i) =>
              image.metadata?.Pixels?.Channels?.[i]?.Name ?? `Channel ${i}`,
          )}
          visibleChannels={channelsVisible}
          domainMax={effectiveDomainMax}
          appliedCount={morphologyStack.length}
          preview={morphologyPreviewEnabled}
          onPreviewChange={setMorphologyPreviewEnabled}
          onChange={handleMorphologyChange}
          onSave={handleMorphologySave}
          onReset={handleMorphologyReset}
          onClose={() => {
            // Closing discards the unsaved preview; saved ops stay baked.
            setMorphologyPreview(null)
            setMorphologyOpen(false)
          }}
        />
      )}

      {hasImage && thresholdingOpen && image && (
        <ThresholdModal
          channelNames={colors.map(
            (_, i) =>
              image.metadata?.Pixels?.Channels?.[i]?.Name ?? `Channel ${i}`,
          )}
          visibleChannels={channelsVisible}
          histograms={histograms}
          channelColors={colors}
          domainMax={effectiveDomainMax}
          integerValues={
            sourcePixelType !== 'float' && sourcePixelType !== 'double'
          }
          appliedCount={morphologyStack.length}
          preview={thresholdPreviewEnabled}
          onPreviewChange={setThresholdPreviewEnabled}
          onChange={handleThresholdChange}
          onSave={handleThresholdSave}
          onReset={handleMorphologyReset}
          onClose={() => {
            setThresholdPreview(null)
            setThresholdingOpen(false)
          }}
        />
      )}

      {hasImage && roiHistogramModal && roiHistogramRoi && image && (
        <HistogramModal
          channelIndex={roiHistogramModal.channelIndex}
          channelName={`${roiHistogramRoi.name} · ${
            image.metadata?.Pixels?.Channels?.[roiHistogramModal.channelIndex]?.Name ??
            `Channel ${roiHistogramModal.channelIndex}`
          }`}
          histogram={roiModalHistogram}
          color={colors[roiHistogramModal.channelIndex] ?? [255, 255, 255]}
          contrastMin={roiHistogramContrast[0]}
          contrastMax={roiHistogramContrast[1]}
          domainMax={roiHistogramDomainMax}
          integerValues={roiMeasurementIntegerValues}
          showContrastWindow={false}
          onCopyCsv={(onProgress, signal) =>
            copyRoiHistogramCsv(
              roiHistogramModal.roiId,
              roiHistogramModal.channelIndex,
              onProgress,
              signal,
            )
          }
          onClose={() => {
            setRoiHistogramModal(null)
            setRoiModalHistogram(null)
          }}
        />
      )}

      {hasImage && exportDialogScale !== null && (
        <ExportViewDialog
          scale={exportDialogScale}
          onExport={beginSnapshotExport}
          onClose={() => setExportDialogScale(null)}
        />
      )}

      {hasImage && copyAnnotationChannels && copyAnnotationRoi && image && (
        <CopyAnnotationChannelsDialog
          title="Copy Annotation Histogram"
          subtitle={copyAnnotationRoi.name}
          channelNames={colors.map(
            (_, index) =>
              image.metadata?.Pixels?.Channels?.[index]?.Name ??
              `Channel ${index}`,
          )}
          initialChannels={copyAnnotationChannels.initialChannels}
          onCopy={(channelIndices) => {
            setCopyAnnotationChannels(null)
            void copySelectedRoiHistogramCsv(
              copyAnnotationRoi.id,
              channelIndices,
            ).catch((error) => {
              console.warn('Annotation histogram copy failed:', error)
            })
          }}
          onClose={() => setCopyAnnotationChannels(null)}
        />
      )}

      {hasImage && copyPaneAnnotationChannels && image && (
        <CopyAnnotationChannelsDialog
          title="Copy Image Annotation Histograms"
          subtitle={`${image.fileName} · ${rois.length} ${
            rois.length === 1 ? 'annotation' : 'annotations'
          }`}
          channelNames={colors.map(
            (_, index) =>
              image.metadata?.Pixels?.Channels?.[index]?.Name ??
              `Channel ${index}`,
          )}
          initialChannels={copyPaneAnnotationChannels}
          onCopy={(channelIndices) => {
            setCopyPaneAnnotationChannels(null)
            void copyPaneAnnotationHistograms(channelIndices).catch((error) => {
              console.warn('Image annotation histogram copy failed:', error)
            })
          }}
          onClose={() => setCopyPaneAnnotationChannels(null)}
        />
      )}

      {hasImage && controlsOpen && image && (
        <ControlsPanel
          image={image}
          viewState={viewState}
          renderTime={renderTime}
          colors={colors}
          contrastLimits={contrastLimits}
          channelsVisible={channelsVisible}
          activeCount={activeCount}
          histograms={histograms}
          domainMaxOverride={effectiveDomainMax}
          downcastEnabled={downcastEnabled}
          grayscaleEnabled={grayscaleEnabled}
          invertEnabled={invertEnabled}
          onToggleGrayscale={toggleGrayscale}
          onToggleInvert={toggleInvert}
          castType={(activeLoader?.[0] as { dtype?: string })?.dtype ?? 'Uint8'}
          onExpandHistogram={openHistogramModal}
          onResetHistogram={resetChannelContrast}
          annotationTool={annotationTool}
          smartSegmentationMode={smartSegmentationMode}
          smartSegmentationChannel={smartSegmentationChannel}
          smartSegmentationBusy={smartSegmentationGlobalBusy}
          smartSegmentationMessage={smartSegmentationUi.message}
          smartSegmentationProgress={smartSegmentationUi.progress}
          smartSegmentationError={smartSegmentationUi.error}
          rois={rois}
          selectedRoiId={selectedRoiId}
          annotationFillMode={annotationFillMode}
          canCopyRoisToPanes={canCopyRois}
          onCopyRoisToPanes={copyRoisToOtherPanes}
          onSetAnnotationFillMode={setAnnotationFillMode}
          onImportAnnotations={(file) => {
            void loadGeoJsonFile(file)
          }}
          onExportAnnotations={exportAnnotations}
          segmentation={segmentation}
          segmentationVisible={segmentationVisible}
          segmentationMode={segmentationMode}
          segmentationColorMode={segmentationColorMode}
          segmentationSingleColor={segmentationSingleColor}
          segmentationClassOverrides={segmentationClassOverrides}
          segmentationClasses={segmentationClasses}
          segmentationFillMode={segmentationFillMode}
          segmentationOpacity={segmentationOpacity}
          segmentationLoading={segmentationLoading}
          segmentationError={segmentationError}
          onToggleChannel={toggleChannel}
          onSetChannelColor={setChannelColor}
          onSetChannelContrast={setChannelContrast}
          onSetAnnotationTool={setAnnotationToolActive}
          onSetSmartSegmentationMode={setSmartSegmentationMode}
          onSetSmartSegmentationChannel={setSmartSegmentationChannel}
          smartSegmentationModels={smartSegmentationModels}
          smartSegmentationModelId={smartSegmentationModelId}
          smartSegmentationModelBusy={smartSegmentationModelBusy}
          onSetSmartSegmentationModel={selectSmartSegmentationModel}
          onAddSmartSegmentationModel={() => {
            void addSmartSegmentationModel()
          }}
          onRemoveSmartSegmentationModel={() => {
            void removeSelectedSmartSegmentationModel()
          }}
          onRetrySmartSegmentation={retrySmartSegmentation}
          onSelectRoi={selectRoiFromList}
          onDeleteRoi={deleteRoi}
          onToggleSegmentation={() => setSegmentationVisible((prev) => !prev)}
          onSetSegmentationMode={setSegmentationMode}
          onSetSegmentationColorMode={setSegmentationColorMode}
          onSetSegmentationSingleColor={setSegmentationSingleColor}
          onSetSegmentationClassOverride={(key, color) =>
            setSegmentationClassOverrides((prev) =>
              color === null
                ? Object.fromEntries(Object.entries(prev).filter(([k]) => k !== key))
                : { ...prev, [key]: color },
            )
          }
          onSetSegmentationFillMode={setSegmentationFillMode}
          onSetSegmentationOpacity={setSegmentationOpacity}
          onClearSegmentation={clearSegmentation}
          onHide={() => setControlsOpen(false)}
          onClose={closeImage}
        />
      )}
    </div>
  )
}
