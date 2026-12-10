import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { IconTrash } from '@tabler/icons-react'
import type { Device } from '@luma.gl/core'
import { OrthographicViewport } from 'deck.gl'
import {
  DETAIL_VIEW_ID,
  VivViewer,
  getDefaultInitialViewState,
} from '@hms-dbmi/viv'
import type { ImageSession } from '../model/imageSession'
import { importedSegmentationKind } from '../lib/importedSegmentationAnnotations'
import type { AnnotationGeometrySnapshot } from '../model/annotationDocument'
import {
  hitTestWholeSlideNucleus,
  type WholeSlideSegmentationChunk,
} from '../model/wholeSlideSegmentation'
import type {
  ViewportController,
  PanZoomViewState,
} from '../model/viewport'
import type {
  ActiveAnnotationTool,
  AnnotationPoint,
  AnnotationTool,
  ImageAnnotation,
} from '../../types'
import type { SmartSegmentationPrompt } from '../../lib/smartSegmentationExecution'
import { hexToRgb, rgbToHex } from '../../lib/color'
import { normalizeOrthoViewState } from '../../lib/orthoViewState'
import { useAnnotationInteraction } from '../useAnnotationInteraction'
import { useAnnotationLayers } from '../useAnnotationLayers'
import {
  GROUP_COLOR_HINT,
  type AnnotationGroupDisplay,
  type AnnotationStyleResolver,
} from '../model/annotationDisplay'
import { useWholeSlideSegmentationLayers } from '../useWholeSlideSegmentationLayers'
import { ReadyColorPaletteExtension } from '../ReadyColorPaletteExtension'

// Retain more nearby tiles and zoom levels for revisits. Each cached tile holds
// all loaded channels, so increasing this also increases per-pane memory use.
const IMAGE_TILE_CACHE_SIZE = 128
// Viv schedules composite image tiles, then fans each request out across every
// loaded channel. Its default of ten requests can therefore queue forty TIFF
// reads for a four-channel view against the app's pool of up to eight workers.
// Keep this stable because deck.gl creates the request scheduler once for the
// lifetime of the tile layer; a value changed after a channel toggle would not
// reconfigure the existing scheduler.
const IMAGE_TILE_REQUEST_LIMIT = 2
// A brief pause lets deck discard tile requests for intermediate positions
// during a continuous pan or zoom before they occupy decoder workers. Keep it
// short enough that refinement still begins promptly when movement stops.
const IMAGE_TILE_REQUEST_DEBOUNCE_MS = 50
const ANNOTATION_NAVIGATION_SETTLE_MS = 150

// Normal image close keeps the Viv/deck canvas alive and swaps this tiny
// source in, so deck finalizes its tile cache before the loader is released
// and the pane keeps its WebGL context for the next image. Only eviction
// from the live set unmounts a viewer (see releaseDevice).
const BLANK_LOADER: ImageSession['loader'] = [
  {
    shape: [1, 1, 1, 1, 1],
    labels: ['t', 'c', 'z', 'y', 'x'],
    dtype: 'Uint8',
    tileSize: 256,
    meta: { photometricInterpretation: 0 },
    getTile: async () => ({
      data: new Uint8Array(0),
      width: 0,
      height: 0,
    }),
    getRaster: async () => ({
      data: new Uint8Array(0),
      width: 0,
      height: 0,
    }),
  },
]

// Deck.finalize() (deck 9.3) leaves the luma device running: its CanvasObserver
// keeps a matchMedia listener and DOM observers, which retain the device and
// its WebGL context, and Chromium only allows 16 live contexts. An evicted
// viewer therefore has to stop those itself and give the context back.
// Device.destroy() would not help: it does nothing useful under the
// _reuseDevices flag deck sets.
function releaseDevice(device: Device) {
  device.canvasContext?.destroy()
  device.loseDevice()
}

const EMPTY_VIEW_STATE = {
  target: [0, 0, 0],
  zoom: 0,
  rotationOrbit: 0,
}

type OrthographicViewState = {
  target?: [number, number] | [number, number, number]
  zoom?: number | [number, number]
}

function annotationActionsPosition(
  annotation: ImageAnnotation,
  viewState: object | null,
  dimensions: { width: number; height: number },
): { left: number; top: number } | null {
  if (
    !viewState ||
    annotation.points.length === 0 ||
    dimensions.width <= 0 ||
    dimensions.height <= 0
  ) {
    return null
  }
  const camera = viewState as OrthographicViewState
  const viewport = new OrthographicViewport({
    width: dimensions.width,
    height: dimensions.height,
    target: camera.target,
    zoom: camera.zoom,
  })
  const projected = annotation.points.map((point) =>
    viewport.project([point[0], point[1], 0]),
  )
  const xs = projected.map((point) => point[0])
  const ys = projected.map((point) => point[1])
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  if (
    maxX < 0 ||
    minX > dimensions.width ||
    maxY < 0 ||
    minY > dimensions.height
  ) {
    return null
  }

  const pillWidth = 76
  const pillHeight = 34
  const gutter = 8
  const left = Math.max(
    gutter,
    Math.min(maxX - pillWidth, dimensions.width - pillWidth - gutter),
  )
  const below = maxY + 10
  const top =
    below + pillHeight <= dimensions.height - gutter
      ? below
      : Math.max(gutter, minY - pillHeight - 10)
  return { left, top }
}

export function SlideViewer(props: {
  paneId: string
  session: ImageSession | null
  displayLoader: ImageSession['loader'] | null
  initialViewState: PanZoomViewState | null
  selections: { t: number; c: number; z: number }[]
  colors: [number, number, number][]
  contrastLimits: [number, number][]
  channelsVisible: boolean[]
  annotationTool: ActiveAnnotationTool | null
  annotationEditingEnabled: boolean
  smartSegmentationBusy: boolean
  smartSegmentationPrompt: SmartSegmentationPrompt | null
  smartSegmentationError: string | null
  annotations: ImageAnnotation[]
  annotationStyleResolver: AnnotationStyleResolver
  // Annotations to pick out while every other one fades (a hovered class in
  // the class legend, hidden or not); null draws all of them alike.
  highlightedAnnotations: readonly ImageAnnotation[] | null
  wholeSlideSegmentationChunks: readonly WholeSlideSegmentationChunk[]
  wholeSlideSegmentationVisible: boolean
  // The whole image nuclei group's display settings (style, opacity, color).
  wholeSlideSegmentationDisplay: AnnotationGroupDisplay
  onSelectWholeSlideNucleus: (
    chunkId: string,
    instanceIndex: number,
  ) => void
  selectedAnnotationId: string | null
  onCreateAnnotation: (
    points: AnnotationPoint[],
    tool?: AnnotationTool,
  ) => void
  onSmartSegment: (prompt: SmartSegmentationPrompt) => void
  onSelectAnnotation: (id: string | null) => void
  onPreviewAnnotationPoints: (id: string, points: AnnotationPoint[]) => void
  onRestoreAnnotationGeometry: (
    id: string,
    geometry: AnnotationGeometrySnapshot,
  ) => void
  onCommitAnnotationGeometry: (
    id: string,
    previous: AnnotationGeometrySnapshot,
  ) => void
  onDeleteAnnotation: (id: string) => void
  onSetAnnotationColor: (
    id: string,
    color: [number, number, number],
  ) => void
  registerViewportController: (
    controller: ViewportController,
  ) => () => void
  onViewStateChange: (viewState: PanZoomViewState) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 })
  const [viewState, setViewState] = useState<object | null>(
    () => props.initialViewState,
  )
  const [isNavigating, setIsNavigating] = useState(false)
  const navigationTimerRef = useRef<number | null>(null)
  const sessionIdRef = useRef<string | null>(props.session?.id ?? null)
  const onViewStateChangeRef = useRef(props.onViewStateChange)
  onViewStateChangeRef.current = props.onViewStateChange
  const { registerViewportController } = props
  const extensions = useMemo(() => [new ReadyColorPaletteExtension()], [])
  const deviceRef = useRef<Device | null>(null)
  const handleDeviceInitialized = useCallback((device: Device) => {
    deviceRef.current = device
  }, [])
  // This must stay a passive effect. DeckGL finalizes in its own passive
  // cleanup, which runs after this parent's in the same flush, so the timeout
  // fires once deck is gone. A layout cleanup could fire first and lose the
  // context under a Deck that is still rendering.
  useEffect(() => () => {
    const device = deviceRef.current
    if (device) window.setTimeout(() => releaseDevice(device))
  }, [])
  const settleNavigation = useCallback(() => {
    setIsNavigating(true)
    if (navigationTimerRef.current !== null) {
      window.clearTimeout(navigationTimerRef.current)
    }
    navigationTimerRef.current = window.setTimeout(() => {
      navigationTimerRef.current = null
      setIsNavigating(false)
    }, ANNOTATION_NAVIGATION_SETTLE_MS)
  }, [])
  useEffect(() => () => {
    if (navigationTimerRef.current !== null) {
      window.clearTimeout(navigationTimerRef.current)
    }
  }, [])
  // The Viv/deck boundary stays untyped; the pool's internal contract is the
  // narrow PanZoomViewState, so cast once where deck hands us its view state.
  const applyViewState = useCallback((nextViewState: PanZoomViewState) => {
    if (sessionIdRef.current === null) return
    settleNavigation()
    setViewState(nextViewState)
  }, [settleNavigation])

  useLayoutEffect(
    () => registerViewportController({ applyViewState }),
    [applyViewState, registerViewportController],
  )

  useLayoutEffect(() => {
    const element = containerRef.current
    if (!element) return
    const measure = () => {
      const bounds = element.getBoundingClientRect()
      const width = Math.max(1, Math.round(bounds.width))
      const height = Math.max(1, Math.round(bounds.height))
      setDimensions((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height },
      )
    }
    measure()
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.max(1, Math.round(entry.contentRect.width))
      const height = Math.max(1, Math.round(entry.contentRect.height))
      setDimensions((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height },
      )
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const {
    onSelectWholeSlideNucleus,
    session,
    smartSegmentationBusy,
    wholeSlideSegmentationChunks,
  } = props

  useLayoutEffect(() => {
    const sessionId = session?.id ?? null
    if (!session) {
      if (sessionIdRef.current !== null || viewState !== null) {
        sessionIdRef.current = null
        if (navigationTimerRef.current !== null) {
          window.clearTimeout(navigationTimerRef.current)
          navigationTimerRef.current = null
        }
        setIsNavigating(false)
        setViewState(null)
      }
      return
    }

    const sessionChanged = sessionIdRef.current !== sessionId
    if (!sessionChanged && viewState) return
    if (
      !props.initialViewState &&
      (dimensions.width === 0 || dimensions.height === 0)
    ) {
      return
    }

    sessionIdRef.current = sessionId
    const nextViewState =
      props.initialViewState ??
      (getDefaultInitialViewState(
        session.loader,
        dimensions,
        0.5,
      ) as PanZoomViewState)
    setViewState(nextViewState)
    onViewStateChangeRef.current(nextViewState)
  }, [dimensions, props.initialViewState, session, viewState])

  const pickWholeSlideNucleus = useCallback(
    (point: AnnotationPoint): boolean => {
      if (smartSegmentationBusy || !props.wholeSlideSegmentationVisible) {
        return false
      }
      const hit = hitTestWholeSlideNucleus(
        wholeSlideSegmentationChunks,
        point[0],
        point[1],
      )
      if (!hit) return false
      onSelectWholeSlideNucleus(hit.chunkId, hit.instanceIndex)
      return true
    },
    [
      onSelectWholeSlideNucleus,
      props.wholeSlideSegmentationVisible,
      smartSegmentationBusy,
      wholeSlideSegmentationChunks,
    ],
  )

  const interaction = useAnnotationInteraction({
    height: Math.max(1, dimensions.height),
    width: Math.max(1, dimensions.width),
    annotationTool: props.annotationTool,
    smartSegmentationBusy: props.smartSegmentationBusy,
    editingAllowed: props.annotationEditingEnabled,
    annotations: props.annotations,
    selectedAnnotationId: props.selectedAnnotationId,
    sessionId: session?.id ?? null,
    onCreateAnnotation: props.onCreateAnnotation,
    onSmartSegment: props.onSmartSegment,
    onSelectAnnotation: props.onSelectAnnotation,
    onDeleteAnnotation: props.onDeleteAnnotation,
    onPickWholeSlideNucleus: pickWholeSlideNucleus,
    onPreviewAnnotationPoints: props.onPreviewAnnotationPoints,
    onRestoreAnnotationGeometry: props.onRestoreAnnotationGeometry,
    onCommitAnnotationGeometry: props.onCommitAnnotationGeometry,
  })
  const cameraZoom = (viewState as OrthographicViewState | null)?.zoom
  const zoom =
    typeof cameraZoom === 'number'
      ? cameraZoom
      : Array.isArray(cameraZoom)
        ? cameraZoom[0]
        : 0
  const annotationLayers = useAnnotationLayers({
    annotations: props.annotations,
    styleResolver: props.annotationStyleResolver,
    highlighted: props.highlightedAnnotations,
    zoom,
    isNavigating,
    selectedAnnotationId: props.selectedAnnotationId,
    draftTool: props.annotationTool,
    draftPoints: interaction.draftPoints,
    polygonHoverPoint: interaction.polygonHoverPoint,
    smartSegmentationPrompt: props.smartSegmentationPrompt,
    smartSegmentationError: props.smartSegmentationError !== null,
    hasImage: session !== null,
    editingEnabled: interaction.editingEnabled,
    selectedAnnotation: interaction.selectedAnnotation,
    vertexHandles: interaction.vertexHandles,
    insertionHandle: interaction.insertionHandle,
    onAnnotationBodyHover: interaction.handleAnnotationBodyHover,
    onAnnotationBodyDragStart: interaction.handleAnnotationBodyDragStart,
    onAnnotationEdgeClick: interaction.handleAnnotationEdgeClick,
    onAnnotationEdgeHover: interaction.handleAnnotationEdgeHover,
    onVertexHover: interaction.handleVertexHover,
    onVertexClick: interaction.handleVertexClick,
    onVertexDragStart: interaction.handleVertexDragStart,
    onGeometryDrag: interaction.handleGeometryDrag,
    onGeometryDragEnd: interaction.handleGeometryDragEnd,
    onPolygonDraftVertexClick:
      interaction.handlePolygonDraftVertexClick,
  })
  const wholeSlideSegmentationLayers =
    useWholeSlideSegmentationLayers({
      chunks: props.wholeSlideSegmentationChunks,
      display: props.wholeSlideSegmentationDisplay,
      zoom,
      isNavigating,
      hasImage: session !== null,
      visible: props.wholeSlideSegmentationVisible,
    })
  const overlayLayers = useMemo(
    () => [...wholeSlideSegmentationLayers, ...annotationLayers],
    [annotationLayers, wholeSlideSegmentationLayers],
  )
  const quickActionPosition = useMemo(
    () =>
      interaction.selectedAnnotation
        ? annotationActionsPosition(
            interaction.selectedAnnotation,
            viewState,
            dimensions,
          )
        : null,
    [dimensions, interaction.selectedAnnotation, viewState],
  )
  const selectedStyle = interaction.selectedAnnotation
    ? props.annotationStyleResolver(interaction.selectedAnnotation)
    : null
  const quickDeleteLabel = interaction.selectedAnnotation
    ? importedSegmentationKind(interaction.selectedAnnotation.collectionId)
      ? `Delete ${interaction.selectedAnnotation.name} and its paired region; Undo restores both`
      : `Delete ${interaction.selectedAnnotation.name}; Undo can restore it`
    : ''

  const hasImage = session !== null
  const layerConfig = {
    loader: props.displayLoader ?? BLANK_LOADER,
    selections: hasImage ? props.selections : [],
    colors: hasImage ? props.colors : [],
    contrastLimits: hasImage ? props.contrastLimits : [],
    channelsVisible: hasImage ? props.channelsVisible : [],
    extensions,
    pickable: false,
    maxCacheSize: IMAGE_TILE_CACHE_SIZE,
    maxRequests: IMAGE_TILE_REQUEST_LIMIT,
    debounceTime: IMAGE_TILE_REQUEST_DEBOUNCE_MS,
  }

  return (
    <div
      className={`app-viewer${
        interaction.annotationMode && !interaction.temporaryPan
          ? ' annotating'
          : ''
      }${
        interaction.editHover === 'body' ? ' editing-annotation-body' : ''
      }${
        interaction.editHover === 'vertex'
          ? ' editing-annotation-vertex'
          : ''
      }${
        props.smartSegmentationBusy ? ' smart-segmentation-busy' : ''
      }`}
      ref={containerRef}
    >
      <VivViewer
        layerProps={[layerConfig]}
        views={[interaction.detailView]}
        viewStates={[
          {
            ...(viewState ?? EMPTY_VIEW_STATE),
            id: DETAIL_VIEW_ID,
          },
        ]}
        onViewStateChange={({ viewState }) => {
          if (!session) return
          // deck.gl 9.3 emits per-axis zoomX/zoomY; normalize to our scalar
          // zoom contract before storing or syncing (see orthoViewState.ts).
          const normalized = normalizeOrthoViewState(viewState)
          settleNavigation()
          setViewState(normalized)
          onViewStateChangeRef.current(normalized as PanZoomViewState)
        }}
        deckProps={{
          id: `app-deck-${props.paneId}`,
          onDeviceInitialized: handleDeviceInitialized,
          // deck.gl 9.3.4+ regression (#10384): the click recognizer waits out
          // the double-click interval before firing onClick, adding a visible
          // delay to every canvas click. Recognize clicks immediately;
          // double-click still works via its own recognizer.
          eventRecognizerOptions: { click: { interval: 1 } },
          layers: overlayLayers,
          onClick: interaction.handleDeckClick,
          onHover:
            props.annotationTool === 'polygon'
              ? interaction.handleDeckHover
              : undefined,
          onDragStart:
            props.annotationTool && props.annotationTool !== 'polygon'
              ? interaction.handleDragStart
              : undefined,
          onDrag:
            props.annotationTool && props.annotationTool !== 'polygon'
              ? interaction.handleDrag
              : undefined,
          onDragEnd:
            props.annotationTool && props.annotationTool !== 'polygon'
              ? interaction.handleDragEnd
              : undefined,
        }}
        // @ts-expect-error VivViewer accepts useDevicePixels but omits it from its .d.ts
        useDevicePixels={false}
      />
      {interaction.selectedAnnotation && quickActionPosition && selectedStyle && (
        <div
          className="app-annotation-quick-actions"
          style={quickActionPosition}
          role="toolbar"
          aria-label={`Actions for ${interaction.selectedAnnotation.name}`}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.stopPropagation()}
        >
          <label
            className="app-annotation-quick-color"
            title={selectedStyle.ownColor
              ? `Color for ${interaction.selectedAnnotation.name}`
              : GROUP_COLOR_HINT}
          >
            {/* The color it draws in, which its group may set. */}
            <span
              aria-hidden="true"
              style={{ backgroundColor: rgbToHex(selectedStyle.color) }}
            />
            <input
              type="color"
              disabled={!selectedStyle.ownColor}
              value={rgbToHex(selectedStyle.color)}
              aria-label={`Color for ${interaction.selectedAnnotation.name}`}
              onChange={(event) =>
                props.onSetAnnotationColor(
                  interaction.selectedAnnotation!.id,
                  hexToRgb(event.target.value),
                )
              }
            />
          </label>
          <button
            type="button"
            aria-label={quickDeleteLabel}
            title={quickDeleteLabel}
            onClick={() =>
              props.onDeleteAnnotation(interaction.selectedAnnotation!.id)
            }
          >
            <IconTrash aria-hidden="true" size={14} />
          </button>
        </div>
      )}
    </div>
  )
}
