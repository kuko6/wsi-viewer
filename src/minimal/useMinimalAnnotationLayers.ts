import { useMemo, useRef } from 'react'
import {
  COORDINATE_SYSTEM,
  PathLayer,
  PolygonLayer,
  ScatterplotLayer,
} from 'deck.gl'
import type { Layer } from 'deck.gl'
import { DETAIL_VIEW_ID } from '@hms-dbmi/viv'
import type {
  ActiveAnnotationTool,
  AnnotationPoint,
  ImageAnnotation,
} from '../types'
import type { SmartSegmentationPrompt } from '../lib/smartSegmentationExecution'
import type {
  DeckInteractionEvent,
  AnnotationPointerInfo,
} from './lib/annotationPointer'
import type {
  MinimalAnnotationInsertionHandle,
  MinimalAnnotationVertexHandle,
} from './useMinimalAnnotationEditing'

const ANNOTATION_LINE_ALPHA = 230
const ANNOTATION_DRAFT_COLOR: [number, number, number, number] = [
  255, 235, 0, 230,
]
const SMART_PROMPT_COLOR: [number, number, number, number] = [
  142, 226, 250, 245,
]
const SMART_PROMPT_ERROR_COLOR: [number, number, number, number] = [
  248, 113, 113, 245,
]
const SELECTED_LINE_ALPHA = 255
const ANNOTATION_PATH_CHUNK_SIZE = 256
const EDIT_HANDLE_OUTLINE: [number, number, number, number] = [
  20, 158, 255, 255,
]

type AnnotationPath = {
  id: string
  path: AnnotationPoint[]
  color: [number, number, number]
}

type AnnotationPathCacheEntry = {
  points: AnnotationPoint[]
  color: [number, number, number]
  path: AnnotationPath
}

type PolygonDraftHandle = {
  index: number
  position: AnnotationPoint
}

// Overlays draw on top of the imagery and must never z-fight with it or
// self-occlude, so every annotation layer shares one deck parameters object.
const OVERLAY_DEPTH_PARAMS = {
  depthCompare: 'always' as const,
  depthWriteEnabled: false,
}

// deck.gl overlays for manual annotations. Saved shapes are outline-only paths
// because transparent GeoJSON polygons still pay the triangulation cost. The
// saved and draft layers are memoized independently so a live stroke never
// rebuilds all committed annotation geometry. Selection hit-testing remains
// in JS; only the currently selected shape gets small pickable edit surfaces.
export function useMinimalAnnotationLayers(args: {
  annotations: ImageAnnotation[]
  selectedAnnotationId: string | null
  draftTool: ActiveAnnotationTool | null
  draftPoints: AnnotationPoint[]
  polygonHoverPoint: AnnotationPoint | null
  smartSegmentationPrompt: SmartSegmentationPrompt | null
  smartSegmentationError: boolean
  hasImage: boolean
  editingEnabled: boolean
  selectedAnnotation: ImageAnnotation | null
  vertexHandles: MinimalAnnotationVertexHandle[]
  insertionHandle: MinimalAnnotationInsertionHandle | null
  onAnnotationBodyHover: (
    info: AnnotationPointerInfo<ImageAnnotation>,
  ) => void
  onAnnotationBodyDragStart: (
    info: AnnotationPointerInfo<ImageAnnotation>,
    event: DeckInteractionEvent,
  ) => boolean
  onAnnotationEdgeClick: (
    info: AnnotationPointerInfo<ImageAnnotation>,
    event: DeckInteractionEvent,
  ) => boolean
  onAnnotationEdgeHover: (
    info: AnnotationPointerInfo<ImageAnnotation>,
  ) => void
  onVertexHover: (
    info: AnnotationPointerInfo<MinimalAnnotationVertexHandle>,
  ) => void
  onVertexDragStart: (
    info: AnnotationPointerInfo<MinimalAnnotationVertexHandle>,
    event: DeckInteractionEvent,
  ) => boolean
  onVertexClick: (
    info: AnnotationPointerInfo<MinimalAnnotationVertexHandle>,
    event: DeckInteractionEvent,
  ) => boolean
  onGeometryDrag: (
    info: AnnotationPointerInfo,
    event: DeckInteractionEvent,
  ) => boolean
  onGeometryDragEnd: (
    info: AnnotationPointerInfo,
    event: DeckInteractionEvent,
  ) => boolean
  onPolygonDraftVertexClick: (
    info: AnnotationPointerInfo<PolygonDraftHandle>,
    event: DeckInteractionEvent,
  ) => boolean
}): Layer[] {
  const {
    annotations,
    draftPoints,
    draftTool,
    editingEnabled,
    hasImage,
    insertionHandle,
    polygonHoverPoint,
    selectedAnnotation,
    selectedAnnotationId,
    smartSegmentationError,
    smartSegmentationPrompt,
    vertexHandles,
  } = args
  const annotationPathCacheRef = useRef(
    new Map<string, AnnotationPathCacheEntry>(),
  )
  const annotationChunkCacheRef = useRef<AnnotationPath[][]>([])
  const annotationPaths = useMemo<AnnotationPath[]>(
    () => {
      const previous = annotationPathCacheRef.current
      const next = new Map<string, AnnotationPathCacheEntry>()
      const paths = annotations.map((annotation) => {
        const cached = previous.get(annotation.id)
        if (
          cached &&
          cached.points === annotation.points &&
          cached.color === annotation.color
        ) {
          next.set(annotation.id, cached)
          return cached.path
        }
        const entry: AnnotationPathCacheEntry = {
          points: annotation.points,
          color: annotation.color,
          path: {
            id: annotation.id,
            // PathLayer draws open paths, so repeat the first vertex once when
            // this annotation's geometry actually changes.
            path: [...annotation.points, annotation.points[0]],
            color: annotation.color,
          },
        }
        next.set(annotation.id, entry)
        return entry.path
      })
      annotationPathCacheRef.current = next
      return paths
    },
    [annotations],
  )
  const annotationPathChunks = useMemo(() => {
    const previous = annotationChunkCacheRef.current
    const next: AnnotationPath[][] = []
    for (
      let start = 0, chunkIndex = 0;
      start < annotationPaths.length;
      start += ANNOTATION_PATH_CHUNK_SIZE, chunkIndex++
    ) {
      const end = Math.min(
        annotationPaths.length,
        start + ANNOTATION_PATH_CHUNK_SIZE,
      )
      const existing = previous[chunkIndex]
      const reusable =
        existing?.length === end - start &&
        existing.every((path, index) => path === annotationPaths[start + index])
      next.push(reusable ? existing : annotationPaths.slice(start, end))
    }
    annotationChunkCacheRef.current = next
    return next
  }, [annotationPaths])

  // Only the selected annotation gets an invisible filled picking surface.
  // This makes dragging anywhere inside the region move it without returning
  // all saved polygons to the more expensive filled GeoJSON path.
  const editBodyLayer = useMemo<Layer | null>(() => {
    if (!hasImage || !editingEnabled || !selectedAnnotation) return null
    return new PolygonLayer<ImageAnnotation>({
      id: `minimal-polygon-annotation-edit-body-#${DETAIL_VIEW_ID}#`,
      data: [selectedAnnotation],
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      pickable: true,
      filled: true,
      stroked: false,
      getPolygon: (annotation) => annotation.points,
      getFillColor: [0, 0, 0, 0],
      onHover: args.onAnnotationBodyHover,
      onDragStart: args.onAnnotationBodyDragStart,
      onDrag: args.onGeometryDrag,
      onDragEnd: args.onGeometryDragEnd,
      parameters: OVERLAY_DEPTH_PARAMS,
    })
  }, [
    args.onAnnotationBodyDragStart,
    args.onAnnotationBodyHover,
    args.onGeometryDrag,
    args.onGeometryDragEnd,
    editingEnabled,
    hasImage,
    selectedAnnotation,
  ])

  // Keep committed outlines in modest, identity-stable chunks. Appending one
  // Smart Click result then only asks deck.gl to rebuild the final chunk rather
  // than repacking every annotation accumulated so far.
  const committedLayers = useMemo<Layer[]>(() => {
    if (!hasImage) return []
    return annotationPathChunks.map(
      (paths, chunkIndex) =>
        new PathLayer<AnnotationPath>({
          id: `minimal-path-annotations-${chunkIndex}-#${DETAIL_VIEW_ID}#`,
          data: paths,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          getPath: (datum) => datum.path,
          getColor: (datum) => [...datum.color, ANNOTATION_LINE_ALPHA],
          getWidth: 1.5,
          widthUnits: 'pixels',
          widthMinPixels: 1,
          parameters: OVERLAY_DEPTH_PARAMS,
        }),
    )
  }, [annotationPathChunks, hasImage])

  // Selection is a one-object overlay, so changing the selected annotation no
  // longer invalidates color and width attributes across every saved outline.
  const selectedOutlineLayer = useMemo<Layer | null>(() => {
    if (!hasImage || !selectedAnnotationId) return null
    const selectedPath = annotationPaths.find(
      (path) => path.id === selectedAnnotationId,
    )
    if (!selectedPath) return null
    return new PathLayer<AnnotationPath>({
      id: `minimal-path-selected-annotation-#${DETAIL_VIEW_ID}#`,
      data: [selectedPath],
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      pickable: false,
      getPath: (datum) => datum.path,
      getColor: (datum) => [...datum.color, SELECTED_LINE_ALPHA],
      getWidth: 2.5,
      widthUnits: 'pixels',
      widthMinPixels: 1,
      parameters: OVERLAY_DEPTH_PARAMS,
    })
  }, [annotationPaths, hasImage, selectedAnnotationId])

  // Give the selected outline a forgiving click target. Hovering it exposes
  // one small insertion point for the nearest segment, instead of doubling
  // the visual noise with a permanent midpoint between every real vertex.
  const editEdgeLayer = useMemo<Layer | null>(() => {
    const tool = selectedAnnotation?.tool ?? 'freehand'
    if (
      !hasImage ||
      !editingEnabled ||
      !selectedAnnotation ||
      (tool !== 'freehand' && tool !== 'polygon')
    ) {
      return null
    }
    return new PathLayer<ImageAnnotation>({
      id: `minimal-path-annotation-edit-edge-#${DETAIL_VIEW_ID}#`,
      data: [selectedAnnotation],
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      pickable: true,
      getPath: (annotation) => [
        ...annotation.points,
        annotation.points[0],
      ],
      getColor: [0, 0, 0, 0],
      getWidth: 10,
      widthUnits: 'pixels',
      widthMinPixels: 10,
      onHover: args.onAnnotationEdgeHover,
      onClick: args.onAnnotationEdgeClick,
      parameters: OVERLAY_DEPTH_PARAMS,
    })
  }, [
    args.onAnnotationEdgeClick,
    args.onAnnotationEdgeHover,
    editingEnabled,
    hasImage,
    selectedAnnotation,
  ])

  const insertionLayer = useMemo<Layer | null>(() => {
    if (!hasImage || !editingEnabled || !insertionHandle) return null
    return new ScatterplotLayer<MinimalAnnotationInsertionHandle>({
      id: `minimal-scatterplot-annotation-insertion-#${DETAIL_VIEW_ID}#`,
      data: [insertionHandle],
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      pickable: false,
      radiusUnits: 'pixels',
      getPosition: (handle) => handle.position,
      getRadius: 2.6,
      filled: true,
      stroked: true,
      lineWidthUnits: 'pixels',
      lineWidthMinPixels: 1.25,
      getFillColor: [250, 250, 250, 245],
      getLineColor: EDIT_HANDLE_OUTLINE,
      parameters: OVERLAY_DEPTH_PARAMS,
    })
  }, [editingEnabled, hasImage, insertionHandle])

  const draftLayer = useMemo<Layer | null>(() => {
    if (
      !hasImage ||
      draftPoints.length === 0 ||
      (draftPoints.length === 1 &&
        !(draftTool === 'polygon' && polygonHoverPoint))
    ) {
      return null
    }
    const path =
      draftTool === 'polygon'
        ? polygonHoverPoint
          ? [...draftPoints, polygonHoverPoint]
          : draftPoints
        : draftTool === 'rectangle' ||
            draftTool === 'ellipse' ||
            draftTool === 'smart'
          ? [...draftPoints, draftPoints[0]]
          : draftPoints
    return new PathLayer<{ path: AnnotationPoint[] }>({
      id: `minimal-path-annotation-draft-#${DETAIL_VIEW_ID}#`,
      data: [{ path }],
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      pickable: false,
      getPath: (datum) => datum.path,
      getColor: ANNOTATION_DRAFT_COLOR,
      getWidth: 2,
      widthUnits: 'pixels',
      parameters: OVERLAY_DEPTH_PARAMS,
    })
  }, [draftPoints, draftTool, hasImage, polygonHoverPoint])

  // Keep the submitted prompt visible while the sidecar works (and on error)
  // so a delayed result is always tied to an obvious location on the slide.
  const smartPromptLayers = useMemo<Layer[]>(() => {
    if (!hasImage || !smartSegmentationPrompt) return []
    const color = smartSegmentationError
      ? SMART_PROMPT_ERROR_COLOR
      : SMART_PROMPT_COLOR
    const layers: Layer[] = []
    if (smartSegmentationPrompt.box) {
      const { minX, minY, maxX, maxY } = smartSegmentationPrompt.box
      const path: AnnotationPoint[] = [
        [minX, minY],
        [maxX, minY],
        [maxX, maxY],
        [minX, maxY],
        [minX, minY],
      ]
      layers.push(
        new PathLayer<{ path: AnnotationPoint[] }>({
          id: `minimal-path-smart-prompt-#${DETAIL_VIEW_ID}#`,
          data: [{ path }],
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          getPath: (datum) => datum.path,
          getColor: color,
          getWidth: 1.5,
          widthUnits: 'pixels',
          parameters: OVERLAY_DEPTH_PARAMS,
        }),
      )
    }
    layers.push(
      new ScatterplotLayer<{ position: AnnotationPoint }>({
        id: `minimal-scatterplot-smart-prompt-#${DETAIL_VIEW_ID}#`,
        data: [{ position: smartSegmentationPrompt.point }],
        coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
        pickable: false,
        radiusUnits: 'pixels',
        getPosition: (datum) => datum.position,
        getRadius: 4,
        filled: true,
        stroked: true,
        lineWidthUnits: 'pixels',
        lineWidthMinPixels: 1.5,
        getFillColor: [18, 18, 20, 230],
        getLineColor: color,
        parameters: OVERLAY_DEPTH_PARAMS,
      }),
    )
    return layers
  }, [hasImage, smartSegmentationError, smartSegmentationPrompt])

  const polygonDraftVertexLayer = useMemo<Layer | null>(() => {
    if (!hasImage || draftTool !== 'polygon' || draftPoints.length === 0) {
      return null
    }
    const handles = draftPoints.map((position, index) => ({ index, position }))
    return new ScatterplotLayer<PolygonDraftHandle>({
      id: `minimal-scatterplot-polygon-draft-vertices-#${DETAIL_VIEW_ID}#`,
      data: handles,
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      pickable: true,
      radiusUnits: 'pixels',
      getPosition: (handle) => handle.position,
      getRadius: (handle) =>
        handle.index === 0 && draftPoints.length >= 3 ? 4 : 3,
      filled: true,
      stroked: true,
      lineWidthUnits: 'pixels',
      lineWidthMinPixels: 1.5,
      getFillColor: [24, 24, 24, 245],
      getLineColor: ANNOTATION_DRAFT_COLOR,
      onClick: args.onPolygonDraftVertexClick,
      parameters: OVERLAY_DEPTH_PARAMS,
    })
  }, [args.onPolygonDraftVertexClick, draftPoints, draftTool, hasImage])

  const vertexLayer = useMemo<Layer | null>(() => {
    if (!hasImage || !editingEnabled || vertexHandles.length === 0) return null
    return new ScatterplotLayer<MinimalAnnotationVertexHandle>({
      id: `minimal-scatterplot-annotation-vertices-#${DETAIL_VIEW_ID}#`,
      data: vertexHandles,
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      pickable: true,
      radiusUnits: 'pixels',
      getPosition: (handle) => handle.position,
      getRadius: 4,
      filled: true,
      stroked: true,
      lineWidthUnits: 'pixels',
      lineWidthMinPixels: 1.5,
      getFillColor: [250, 250, 250, 250],
      getLineColor: EDIT_HANDLE_OUTLINE,
      onHover: args.onVertexHover,
      onClick: args.onVertexClick,
      onDragStart: args.onVertexDragStart,
      onDrag: args.onGeometryDrag,
      onDragEnd: args.onGeometryDragEnd,
      parameters: OVERLAY_DEPTH_PARAMS,
    })
  }, [
    args.onGeometryDrag,
    args.onGeometryDragEnd,
    args.onVertexDragStart,
    args.onVertexClick,
    args.onVertexHover,
    editingEnabled,
    hasImage,
    vertexHandles,
  ])

  return useMemo(
    () =>
      [
        ...committedLayers,
        selectedOutlineLayer,
        editBodyLayer,
        editEdgeLayer,
        insertionLayer,
        vertexLayer,
        draftLayer,
        polygonDraftVertexLayer,
        ...smartPromptLayers,
      ].filter((layer): layer is Layer => !!layer),
    [
      committedLayers,
      draftLayer,
      editBodyLayer,
      editEdgeLayer,
      insertionLayer,
      polygonDraftVertexLayer,
      selectedOutlineLayer,
      smartPromptLayers,
      vertexLayer,
    ],
  )
}
