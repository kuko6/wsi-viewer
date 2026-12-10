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
  AnnotationInsertionHandle,
  AnnotationVertexHandle,
} from './useAnnotationEditing'
import type {
  AnnotationRenderStyle,
  AnnotationStyleResolver,
} from './model/annotationDisplay'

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
const ANNOTATION_DOT_MIN_COUNT = 500
const ANNOTATION_DOT_LOD_THRESHOLD_PX = 4
const EDIT_HANDLE_OUTLINE: [number, number, number, number] = [
  20, 158, 255, 255,
]
// While a class is picked out (hovering it in the class legend), every other
// annotation fades to this opacity.
const HIGHLIGHT_DIMMED_OPACITY = 0.25

function opaque([r, g, b]: readonly number[]): [number, number, number, number] {
  return [r, g, b, 255]
}

type AnnotationPath = {
  id: string
  path: AnnotationPoint[]
  style: AnnotationRenderStyle
}

type AnnotationPathCacheEntry = {
  points: AnnotationPoint[]
  style: AnnotationRenderStyle
  path: AnnotationPath
}

function reuseChunks<Item>(
  items: readonly Item[],
  previous: readonly Item[][],
): Item[][] {
  const next: Item[][] = []
  for (
    let start = 0, chunkIndex = 0;
    start < items.length;
    start += ANNOTATION_PATH_CHUNK_SIZE, chunkIndex++
  ) {
    const end = Math.min(items.length, start + ANNOTATION_PATH_CHUNK_SIZE)
    const existing = previous[chunkIndex]
    const reusable =
      existing?.length === end - start &&
      existing.every((item, index) => item === items[start + index])
    next.push(reusable ? existing : items.slice(start, end))
  }
  return next
}

type AnnotationPointData = {
  length: number
  attributes: {
    getPosition: { value: Float32Array; size: 2 }
    getFillColor: { value: Uint8Array; size: 4 }
  }
}

const annotationOverviewCache = new WeakMap<
  AnnotationPoint[],
  { x: number; y: number; size: number }
>()

function annotationOverview(points: AnnotationPoint[]) {
  const cached = annotationOverviewCache.get(points)
  if (cached) return cached
  let sumX = 0, sumY = 0
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const [x, y] of points) {
    sumX += x
    sumY += y
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  const overview = {
    x: sumX / points.length,
    y: sumY / points.length,
    size: Math.max(maxX - minX, maxY - minY),
  }
  annotationOverviewCache.set(points, overview)
  return overview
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

// Committed shapes use outline-only paths because transparent polygons still
// pay triangulation cost. Dense documents use one binary dot layer while the
// view moves or the outlines become subpixel. Selection hit-testing remains
// in JS; only the selected shape gets pickable edit surfaces.
export function useAnnotationLayers(args: {
  annotations: ImageAnnotation[]
  // Per-split group display settings (color, opacity, fill). A new resolver
  // means the settings changed; document edits keep the same one.
  styleResolver: AnnotationStyleResolver
  // Annotations drawn at full strength over the rest, which fade; null when
  // nothing is picked out. They need not be in `annotations`: a hidden
  // class's members are drawn here alone while its legend row is hovered.
  highlighted: readonly ImageAnnotation[] | null
  zoom: number
  isNavigating: boolean
  selectedAnnotationId: string | null
  draftTool: ActiveAnnotationTool | null
  draftPoints: AnnotationPoint[]
  polygonHoverPoint: AnnotationPoint | null
  smartSegmentationPrompt: SmartSegmentationPrompt | null
  smartSegmentationError: boolean
  hasImage: boolean
  editingEnabled: boolean
  selectedAnnotation: ImageAnnotation | null
  vertexHandles: AnnotationVertexHandle[]
  insertionHandle: AnnotationInsertionHandle | null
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
    info: AnnotationPointerInfo<AnnotationVertexHandle>,
  ) => void
  onVertexDragStart: (
    info: AnnotationPointerInfo<AnnotationVertexHandle>,
    event: DeckInteractionEvent,
  ) => boolean
  onVertexClick: (
    info: AnnotationPointerInfo<AnnotationVertexHandle>,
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
    zoom,
    isNavigating,
    draftPoints,
    draftTool,
    editingEnabled,
    hasImage,
    highlighted,
    insertionHandle,
    polygonHoverPoint,
    selectedAnnotation,
    selectedAnnotationId,
    smartSegmentationError,
    smartSegmentationPrompt,
    styleResolver,
    vertexHandles,
  } = args
  const annotationPathCacheRef = useRef(
    new Map<string, AnnotationPathCacheEntry>(),
  )
  const annotationChunkCacheRef = useRef<AnnotationPath[][]>([])
  const fillChunkCacheRef = useRef<ImageAnnotation[][]>([])
  // The paths in order, and the same entries by annotation id (the next
  // render's cache, also read when highlighting).
  const { annotationPaths, annotationPathById } = useMemo(
    () => {
      const previous = annotationPathCacheRef.current
      const next = new Map<string, AnnotationPathCacheEntry>()
      const paths = annotations.map((annotation) => {
        const cached = previous.get(annotation.id)
        const style = styleResolver(annotation)
        if (
          cached &&
          cached.points === annotation.points &&
          cached.style === style
        ) {
          next.set(annotation.id, cached)
          return cached.path
        }
        const entry: AnnotationPathCacheEntry = {
          points: annotation.points,
          style,
          path: {
            id: annotation.id,
            // PathLayer draws open paths, so repeat the first vertex once when
            // this annotation's geometry actually changes.
            path: cached?.points === annotation.points
              ? cached.path.path
              : [...annotation.points, annotation.points[0]],
            style,
          },
        }
        next.set(annotation.id, entry)
        return entry.path
      })
      annotationPathCacheRef.current = next
      return { annotationPaths: paths, annotationPathById: next }
    },
    [annotations, styleResolver],
  )
  const annotationPathChunks = useMemo(() => {
    const next = reuseChunks(annotationPaths, annotationChunkCacheRef.current)
    annotationChunkCacheRef.current = next
    return next
  }, [annotationPaths])

  // Only groups set to Filled pay for triangulated polygons. Chunks keep their
  // identity while their annotations are unchanged, so a style change only
  // refreshes fill colors instead of re-tessellating every filled cell.
  const fillChunks = useMemo(() => {
    const filled = annotations.filter(
      (annotation) => styleResolver(annotation).fill !== null,
    )
    const next = reuseChunks(filled, fillChunkCacheRef.current)
    fillChunkCacheRef.current = next
    return next
  }, [annotations, styleResolver])

  const overview = useMemo(() => {
    if (annotations.length < ANNOTATION_DOT_MIN_COUNT) return null
    const positions = new Float32Array(annotations.length * 2)
    const colors = new Uint8Array(annotations.length * 4)
    let totalSize = 0
    annotations.forEach((annotation, index) => {
      const point = annotationOverview(annotation.points)
      positions[index * 2] = point.x
      positions[index * 2 + 1] = point.y
      const colorOffset = index * 4
      const line = styleResolver(annotation).line
      colors[colorOffset] = line[0]
      colors[colorOffset + 1] = line[1]
      colors[colorOffset + 2] = line[2]
      colors[colorOffset + 3] = line[3]
      totalSize += point.size
    })
    const data: AnnotationPointData = {
      length: annotations.length,
      attributes: {
        getPosition: { value: positions, size: 2 },
        getFillColor: { value: colors, size: 4 },
      },
    }
    return { data, averageSize: totalSize / annotations.length }
  }, [annotations, styleResolver])
  const useDots = overview !== null && (
    isNavigating ||
    overview.averageSize * Math.pow(2, zoom) < ANNOTATION_DOT_LOD_THRESHOLD_PX
  )
  // Fading is the layers' `opacity`, a uniform: it rebuilds no geometry or
  // colors, so hovering through the legend stays cheap with tens of
  // thousands of cells. Only the picked-out annotations are drawn again.
  const dimmedOpacity = highlighted ? HIGHLIGHT_DIMMED_OPACITY : 1

  // Only the selected annotation gets an invisible filled picking surface.
  // This makes dragging anywhere inside the region move it without returning
  // all saved polygons to the more expensive filled GeoJSON path.
  const editBodyLayer = useMemo<Layer | null>(() => {
    if (!hasImage || !editingEnabled || !selectedAnnotation) return null
    return new PolygonLayer<ImageAnnotation>({
      id: `app-polygon-annotation-edit-body-#${DETAIL_VIEW_ID}#`,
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
  // than repacking every annotation accumulated so far. During navigation,
  // toggle visibility without discarding their GPU buffers.
  const committedLayers = useMemo<Layer[]>(() => {
    if (!hasImage) return []
    return annotationPathChunks.map(
      (paths, chunkIndex) =>
        new PathLayer<AnnotationPath>({
          id: `app-path-annotations-${chunkIndex}-#${DETAIL_VIEW_ID}#`,
          data: paths,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          visible: !useDots,
          opacity: dimmedOpacity,
          getPath: (datum) => datum.path,
          getColor: (datum) => datum.style.line,
          getWidth: (datum) => datum.style.width,
          widthUnits: 'pixels',
          widthMinPixels: 1,
          parameters: OVERLAY_DEPTH_PARAMS,
        }),
    )
  }, [annotationPathChunks, dimmedOpacity, hasImage, useDots])

  const fillLayers = useMemo<Layer[]>(() => {
    if (!hasImage) return []
    return fillChunks.map(
      (chunk, chunkIndex) =>
        new PolygonLayer<ImageAnnotation>({
          id: `app-polygon-annotation-fill-${chunkIndex}-#${DETAIL_VIEW_ID}#`,
          data: chunk,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          visible: !useDots,
          // Picked-out cells fade with the rest here: filling them again
          // would triangulate them on every hover. Their outline stands out.
          opacity: dimmedOpacity,
          filled: true,
          stroked: false,
          getPolygon: (annotation) => annotation.points,
          getFillColor: (annotation) =>
            styleResolver(annotation).fill ?? [0, 0, 0, 0],
          updateTriggers: { getFillColor: styleResolver },
          parameters: OVERLAY_DEPTH_PARAMS,
        }),
    )
  }, [dimmedOpacity, fillChunks, hasImage, styleResolver, useDots])

  const overviewLayer = useMemo<Layer | null>(() => {
    if (!hasImage || !overview) return null
    return new ScatterplotLayer({
      id: `app-annotation-overview-#${DETAIL_VIEW_ID}#`,
      data: overview.data,
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      pickable: false,
      visible: useDots,
      opacity: dimmedOpacity,
      filled: true,
      stroked: false,
      radiusUnits: 'pixels',
      getRadius: 1.5,
      radiusMinPixels: 1,
      parameters: OVERLAY_DEPTH_PARAMS,
    })
  }, [dimmedOpacity, hasImage, overview, useDots])

  // The picked-out annotations over the faded rest: outlines at full
  // strength and a little wider, or, zoomed out to dots, their dots. Both
  // stay built while highlighting and only swap visibility, like the
  // layers they sit on, so navigating does not rebuild them. A shown
  // annotation reuses its cached closed path; a hidden one (not in the
  // cache) gets one built for the hover.
  const highlightPaths = useMemo<AnnotationPath[]>(() => {
    if (!highlighted) return []
    return highlighted.map((annotation) => {
      const cached = annotationPathById.get(annotation.id)
      if (cached && cached.points === annotation.points) return cached.path
      return {
        id: annotation.id,
        path: [...annotation.points, annotation.points[0]],
        style: styleResolver(annotation),
      }
    })
  }, [annotationPathById, highlighted, styleResolver])
  // Dots only matter when the slide is drawn as dots, which needs an
  // overview of the shown annotations.
  const highlightDots = useMemo(
    () => highlighted && overview ? highlighted : [],
    [highlighted, overview],
  )
  const highlightLayers = useMemo<Layer[]>(() => {
    if (!hasImage || !highlighted) return []
    const layers: Layer[] = [
      new PathLayer<AnnotationPath>({
        id: `app-path-annotation-highlight-#${DETAIL_VIEW_ID}#`,
        data: highlightPaths,
        coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
        pickable: false,
        visible: !useDots,
        getPath: (datum) => datum.path,
        getColor: (datum) => opaque(datum.style.line),
        getWidth: (datum) => datum.style.width + 1,
        widthUnits: 'pixels',
        widthMinPixels: 1,
        parameters: OVERLAY_DEPTH_PARAMS,
      }),
    ]
    if (highlightDots.length > 0) {
      layers.push(
        new ScatterplotLayer<ImageAnnotation>({
          id: `app-annotation-highlight-dots-#${DETAIL_VIEW_ID}#`,
          data: highlightDots,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          visible: useDots,
          filled: true,
          stroked: false,
          radiusUnits: 'pixels',
          getPosition: (annotation) => {
            const point = annotationOverview(annotation.points)
            return [point.x, point.y]
          },
          getRadius: 2,
          radiusMinPixels: 1,
          getFillColor: (annotation) => opaque(styleResolver(annotation).line),
          updateTriggers: { getFillColor: styleResolver },
          parameters: OVERLAY_DEPTH_PARAMS,
        }),
      )
    }
    return layers
  }, [
    hasImage,
    highlightDots,
    highlightPaths,
    highlighted,
    styleResolver,
    useDots,
  ])

  // Selection is a one-object overlay, so changing the selected annotation no
  // longer invalidates color and width attributes across every saved outline.
  const selectedOutlineLayer = useMemo<Layer | null>(() => {
    if (!hasImage || !selectedAnnotationId) return null
    const selectedPath = annotationPaths.find(
      (path) => path.id === selectedAnnotationId,
    )
    if (!selectedPath) return null
    return new PathLayer<AnnotationPath>({
      id: `app-path-selected-annotation-#${DETAIL_VIEW_ID}#`,
      data: [selectedPath],
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      pickable: false,
      getPath: (datum) => datum.path,
      getColor: (datum) => [...datum.style.color, SELECTED_LINE_ALPHA],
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
      id: `app-path-annotation-edit-edge-#${DETAIL_VIEW_ID}#`,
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
    return new ScatterplotLayer<AnnotationInsertionHandle>({
      id: `app-scatterplot-annotation-insertion-#${DETAIL_VIEW_ID}#`,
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
      id: `app-path-annotation-draft-#${DETAIL_VIEW_ID}#`,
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
          id: `app-path-smart-prompt-#${DETAIL_VIEW_ID}#`,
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
        id: `app-scatterplot-smart-prompt-#${DETAIL_VIEW_ID}#`,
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
      id: `app-scatterplot-polygon-draft-vertices-#${DETAIL_VIEW_ID}#`,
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
    return new ScatterplotLayer<AnnotationVertexHandle>({
      id: `app-scatterplot-annotation-vertices-#${DETAIL_VIEW_ID}#`,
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
        ...fillLayers,
        ...committedLayers,
        overviewLayer,
        ...highlightLayers,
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
      fillLayers,
      overviewLayer,
      draftLayer,
      editBodyLayer,
      editEdgeLayer,
      highlightLayers,
      insertionLayer,
      polygonDraftVertexLayer,
      selectedOutlineLayer,
      smartPromptLayers,
      vertexLayer,
    ],
  )
}
