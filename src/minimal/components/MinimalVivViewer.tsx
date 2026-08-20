import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  ColorPaletteExtension,
  DETAIL_VIEW_ID,
  VivViewer,
  getDefaultInitialViewState,
} from '@hms-dbmi/viv'
import type { ImageSession } from '../model/imageSession'
import type { MinimalViewportController } from '../model/viewport'
import type { AnnotationPoint, ImageAnnotation } from '../../types'
import { useMinimalAnnotationInteraction } from '../useMinimalAnnotationInteraction'
import { useMinimalAnnotationLayers } from '../useMinimalAnnotationLayers'

const IMAGE_TILE_CACHE_SIZE = 64

// Normal image close keeps the Viv/deck canvas alive and swaps this tiny
// source in. Repeatedly destroying the canvas exercises a known luma.gl 9.2
// observer leak; changing the image layer lets deck finalize its tile cache
// while preserving the one long-lived WebGL context owned by this pane.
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

const EMPTY_VIEW_STATE = {
  target: [0, 0, 0],
  zoom: 0,
  rotationOrbit: 0,
}

export function MinimalVivViewer(props: {
  paneId: string
  session: ImageSession | null
  initialViewState: object | null
  selections: { t: number; c: number; z: number }[]
  colors: [number, number, number][]
  contrastLimits: [number, number][]
  channelsVisible: boolean[]
  annotationTool: 'freehand' | null
  annotations: ImageAnnotation[]
  selectedAnnotationId: string | null
  onCreateAnnotation: (points: AnnotationPoint[]) => void
  onSelectAnnotation: (id: string | null) => void
  registerViewportController: (
    controller: MinimalViewportController,
  ) => () => void
  onViewStateChange: (viewState: object) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 })
  const [viewState, setViewState] = useState<object | null>(
    () => props.initialViewState,
  )
  const sessionIdRef = useRef<string | null>(props.session?.id ?? null)
  const onViewStateChangeRef = useRef(props.onViewStateChange)
  onViewStateChangeRef.current = props.onViewStateChange
  const { registerViewportController } = props
  const extensions = useMemo(() => [new ColorPaletteExtension()], [])
  const applyViewState = useCallback((nextViewState: object) => {
    if (sessionIdRef.current === null) return
    setViewState(nextViewState)
  }, [])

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

  const { session } = props

  useLayoutEffect(() => {
    const sessionId = session?.id ?? null
    if (!session) {
      if (sessionIdRef.current !== null || viewState !== null) {
        sessionIdRef.current = null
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
      getDefaultInitialViewState(session.loader, dimensions, 0.5)
    setViewState(nextViewState)
    onViewStateChangeRef.current(nextViewState)
  }, [dimensions, props.initialViewState, session, viewState])

  const interaction = useMinimalAnnotationInteraction({
    height: Math.max(1, dimensions.height),
    width: Math.max(1, dimensions.width),
    annotationTool: props.annotationTool,
    annotations: props.annotations,
    sessionId: session?.id ?? null,
    onCreateAnnotation: props.onCreateAnnotation,
    onSelectAnnotation: props.onSelectAnnotation,
  })
  const overlayLayers = useMinimalAnnotationLayers({
    annotations: props.annotations,
    selectedAnnotationId: props.selectedAnnotationId,
    draftPoints: interaction.draftPoints,
    hasImage: session !== null,
  })

  const hasImage = session !== null
  const layerConfig = {
    loader: session?.loader ?? BLANK_LOADER,
    selections: hasImage ? props.selections : [],
    colors: hasImage ? props.colors : [],
    contrastLimits: hasImage ? props.contrastLimits : [],
    channelsVisible: hasImage ? props.channelsVisible : [],
    extensions,
    pickable: false,
    maxCacheSize: IMAGE_TILE_CACHE_SIZE,
  }

  return (
    <div
      className={`minimal-viewer${
        interaction.annotationMode && !interaction.temporaryPan
          ? ' annotating'
          : ''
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
          setViewState(viewState)
          onViewStateChangeRef.current(viewState)
        }}
        deckProps={{
          id: `minimal-deck-${props.paneId}`,
          layers: overlayLayers,
          onClick: interaction.annotationMode
            ? undefined
            : interaction.handleDeckClick,
          onDragStart:
            props.annotationTool === 'freehand'
              ? interaction.handleDragStart
              : undefined,
          onDrag:
            props.annotationTool === 'freehand'
              ? interaction.handleDrag
              : undefined,
          onDragEnd:
            props.annotationTool === 'freehand'
              ? interaction.handleDragEnd
              : undefined,
        }}
        // @ts-expect-error VivViewer accepts useDevicePixels but omits it from its .d.ts
        useDevicePixels={false}
      />
    </div>
  )
}
