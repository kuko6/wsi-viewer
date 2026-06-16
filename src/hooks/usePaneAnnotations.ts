import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type {
  ActiveAnnotationTool,
  AnnotationFillMode,
  AnnotationPoint,
  AnnotationTool,
  ImageAnnotation,
  LoadedImage,
  SmartSegmentationProvenance,
} from '../types'
import { downloadAnnotationsGeoJson } from '../lib/annotationExport'

const FREEHAND_MIN_VERTEX_COUNT = 3
const FREEHAND_SIMPLIFY_TOLERANCE = 2
const FREEHAND_MAX_VERTEX_COUNT = 160
const ANNOTATION_COLORS: [number, number, number][] = [
  [74, 222, 128],
  [96, 165, 250],
  [251, 191, 36],
  [248, 113, 113],
  [192, 132, 252],
]

type CopyAnnotationChannelsState = {
  annotationId: string
  initialChannels: number[]
}

type AnnotationHistogramModalState = {
  annotationId: string
  channelIndex: number
}

type AnnotationUndoAction =
  | {
      type: 'create'
      annotation: ImageAnnotation
      previousSelectedAnnotationId: string | null
    }
  | {
      type: 'delete'
      annotation: ImageAnnotation
      index: number
    }
  | {
      type: 'update'
      previous: ImageAnnotation
    }

type AddAnnotationOptions = {
  namePrefix?: string
  smartSegmentation?: SmartSegmentationProvenance
}

type UsePaneAnnotationsArgs = {
  paneId: string
  image: LoadedImage | null
  visibleChannelIndices: number[]
  channelCount: number
  pendingAnnotations?: ImageAnnotation[]
  onPendingAnnotationsConsumed: () => void
  onCopyAnnotationsToOtherPanes: (annotations: ImageAnnotation[]) => void
}

function cleanAnnotationPoints(points: AnnotationPoint[]): AnnotationPoint[] {
  const out: AnnotationPoint[] = []
  for (const point of points) {
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) continue
    const previous = out[out.length - 1]
    if (
      previous &&
      Math.hypot(point[0] - previous[0], point[1] - previous[1]) < 0.5
    ) {
      continue
    }
    out.push([point[0], point[1]])
  }
  const first = out[0]
  const last = out[out.length - 1]
  if (
    first &&
    last &&
    out.length > 1 &&
    Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.5
  ) {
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

function simplifyAnnotationPoints(
  points: AnnotationPoint[],
  tolerance: number,
): AnnotationPoint[] {
  if (points.length <= 2) {
    return points.map((point) => [point[0], point[1]] as AnnotationPoint)
  }
  let maxDistance = 0
  let maxIndex = 0
  const threshold = tolerance * tolerance
  const start = points[0]
  const end = points[points.length - 1]
  for (let index = 1; index < points.length - 1; index++) {
    const distance = squaredDistanceToSegment(points[index], start, end)
    if (distance > maxDistance) {
      maxDistance = distance
      maxIndex = index
    }
  }
  if (maxDistance <= threshold) {
    return [[start[0], start[1]], [end[0], end[1]]]
  }
  const before = simplifyAnnotationPoints(points.slice(0, maxIndex + 1), tolerance)
  const after = simplifyAnnotationPoints(points.slice(maxIndex), tolerance)
  return [...before.slice(0, -1), ...after]
}

function simplifyFreehandAnnotationPoints(
  points: AnnotationPoint[],
): AnnotationPoint[] {
  let tolerance = FREEHAND_SIMPLIFY_TOLERANCE
  let simplified = simplifyAnnotationPoints(points, tolerance)
  if (simplified.length < FREEHAND_MIN_VERTEX_COUNT) return points
  while (
    simplified.length > FREEHAND_MAX_VERTEX_COUNT &&
    tolerance < 32
  ) {
    tolerance *= 1.5
    simplified = simplifyAnnotationPoints(points, tolerance)
  }
  return simplified.length >= FREEHAND_MIN_VERTEX_COUNT ? simplified : points
}

// Geometry alone identifies imported annotations. Names, colors, ids, and
// measurements may legitimately differ between panes showing the same tissue.
function annotationPointsKey(points: AnnotationPoint[]): string {
  return points
    .map((point) => `${point[0].toFixed(3)},${point[1].toFixed(3)}`)
    .join(';')
}

export function usePaneAnnotations({
  paneId,
  image,
  visibleChannelIndices,
  channelCount,
  pendingAnnotations,
  onPendingAnnotationsConsumed,
  onCopyAnnotationsToOtherPanes,
}: UsePaneAnnotationsArgs) {
  const [tool, setTool] = useState<ActiveAnnotationTool | null>(null)
  const [annotations, setAnnotations] = useState<ImageAnnotation[]>([])
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null)
  const [fillMode, setFillMode] = useState<AnnotationFillMode>('filled')
  const [canUndo, setCanUndo] = useState(false)
  const [annotationHistogramModal, setAnnotationHistogramModal] =
    useState<AnnotationHistogramModalState | null>(null)
  const [copySelectedChannels, setCopySelectedChannels] =
    useState<CopyAnnotationChannelsState | null>(null)
  const [copyPaneChannels, setCopyPaneChannels] =
    useState<number[] | null>(null)

  const imageRef = useRef(image)
  const visibleChannelIndicesRef = useRef(visibleChannelIndices)
  const channelCountRef = useRef(channelCount)
  const onPendingAnnotationsConsumedRef = useRef(onPendingAnnotationsConsumed)
  const onCopyAnnotationsToOtherPanesRef = useRef(onCopyAnnotationsToOtherPanes)
  const annotationsRef = useRef(annotations)
  const selectedAnnotationIdRef = useRef(selectedAnnotationId)
  const annotationCounterRef = useRef(1)
  const undoRef = useRef<AnnotationUndoAction[]>([])

  // Annotation actions are handed to memoized children and native-menu
  // subscriptions. Keep them stable while refs expose the latest pane state.
  useLayoutEffect(() => {
    imageRef.current = image
    visibleChannelIndicesRef.current = visibleChannelIndices
    channelCountRef.current = channelCount
    onPendingAnnotationsConsumedRef.current = onPendingAnnotationsConsumed
    onCopyAnnotationsToOtherPanesRef.current = onCopyAnnotationsToOtherPanes
    annotationsRef.current = annotations
    selectedAnnotationIdRef.current = selectedAnnotationId
  })

  useEffect(() => {
    setTool(null)
    setAnnotations([])
    setSelectedAnnotationId(null)
    setAnnotationHistogramModal(null)
    setCopySelectedChannels(null)
    setCopyPaneChannels(null)
    undoRef.current = []
    setCanUndo(false)
    annotationCounterRef.current = 1
  }, [image])

  const pushUndo = useCallback((action: AnnotationUndoAction) => {
    undoRef.current.push(action)
    setCanUndo(true)
  }, [])

  const addAnnotation = useCallback((
    points: AnnotationPoint[],
    annotationTool: AnnotationTool = 'freehand',
    options?: AddAnnotationOptions,
  ) => {
    const cleaned = cleanAnnotationPoints(points)
    const editablePoints =
      annotationTool === 'freehand'
        ? simplifyFreehandAnnotationPoints(cleaned)
        : cleaned
    if (editablePoints.length < FREEHAND_MIN_VERTEX_COUNT) return

    const index = annotationCounterRef.current++
    const previousSelectedAnnotationId = selectedAnnotationIdRef.current
    const id = `${paneId}-annotation-${index}-${Date.now()}`
    const annotation: ImageAnnotation = {
      id,
      name: `${options?.namePrefix ?? 'Annotation'} ${index}`,
      tool: annotationTool,
      points: editablePoints,
      color: ANNOTATION_COLORS[(index - 1) % ANNOTATION_COLORS.length],
      createdAt: Date.now(),
      quantification: {
        status: 'pending',
        visibleChannels: visibleChannelIndicesRef.current,
      },
      smartSegmentation: options?.smartSegmentation,
    }
    pushUndo({ type: 'create', annotation, previousSelectedAnnotationId })
    setAnnotations((current) => [...current, annotation])
    setSelectedAnnotationId(id)
  }, [paneId, pushUndo])

  const renameAnnotation = useCallback((id: string, name: string) => {
    setAnnotations((current) =>
      current.map((annotation) => (annotation.id === id ? { ...annotation, name } : annotation)),
    )
  }, [])

  const setAnnotationColor = useCallback((
    id: string,
    color: [number, number, number],
  ) => {
    setAnnotations((current) =>
      current.map((annotation) =>
        annotation.id === id ? { ...annotation, color } : annotation,
      ),
    )
  }, [])

  const deleteAnnotation = useCallback((id: string) => {
    const currentAnnotations = annotationsRef.current
    const index = currentAnnotations.findIndex((annotation) => annotation.id === id)
    if (index < 0) return
    pushUndo({ type: 'delete', annotation: currentAnnotations[index], index })
    setAnnotations((current) => current.filter((annotation) => annotation.id !== id))
    setSelectedAnnotationId((current) => (current === id ? null : current))
    setAnnotationHistogramModal((current) =>
      current?.annotationId === id ? null : current,
    )
  }, [pushUndo])

  const undo = useCallback(() => {
    const action = undoRef.current.pop()
    if (!action) return
    setCanUndo(undoRef.current.length > 0)
    if (action.type === 'create') {
      setAnnotations((current) =>
        current.filter((annotation) => annotation.id !== action.annotation.id),
      )
      setSelectedAnnotationId(action.previousSelectedAnnotationId)
      setAnnotationHistogramModal((current) =>
        current?.annotationId === action.annotation.id ? null : current,
      )
      return
    }
    setAnnotations((current) => {
      if (action.type === 'update') {
        return current.map((annotation) =>
          annotation.id === action.previous.id ? action.previous : annotation,
        )
      }
      if (current.some((annotation) => annotation.id === action.annotation.id)) return current
      const next = [...current]
      next.splice(Math.min(action.index, next.length), 0, action.annotation)
      return next
    })
    setSelectedAnnotationId(
      action.type === 'update' ? action.previous.id : action.annotation.id,
    )
  }, [])

  const updateAnnotationPoints = useCallback((
    id: string,
    points: AnnotationPoint[],
  ) => {
    const cleaned = cleanAnnotationPoints(points)
    if (cleaned.length < FREEHAND_MIN_VERTEX_COUNT) return
    setAnnotations((current) =>
      current.map((annotation) =>
        annotation.id === id
          ? {
              ...annotation,
              points: cleaned,
              quantification: {
                status: 'pending',
                visibleChannels: visibleChannelIndicesRef.current,
              },
            }
          : annotation,
      ),
    )
  }, [])

  const commitAnnotationPointsEdit = useCallback((
    previous: ImageAnnotation,
  ) => {
    pushUndo({ type: 'update', previous })
  }, [pushUndo])

  const importAnnotations = useCallback((
    incoming: ImageAnnotation[],
    options?: { select?: boolean },
  ) => {
    if (!imageRef.current || incoming.length === 0) return
    // Cross-pane copies do not take selection, while direct GeoJSON imports
    // select the final shape. Both paths clone ids and re-run measurements
    // against this pane's source image and currently visible channels.
    const select = options?.select ?? true
    const seen = new Set(
      annotationsRef.current.map((annotation) => annotationPointsKey(annotation.points)),
    )
    const additions: ImageAnnotation[] = []
    let previousSelectedAnnotationId = selectedAnnotationIdRef.current
    for (const annotation of incoming) {
      const key = annotationPointsKey(annotation.points)
      if (seen.has(key)) continue
      seen.add(key)
      const index = annotationCounterRef.current++
      const copy: ImageAnnotation = {
        ...annotation,
        id: `${paneId}-annotation-${index}-${Date.now()}`,
        points: annotation.points.map(
          (point) => [point[0], point[1]] as AnnotationPoint,
        ),
        quantification: {
          status: 'pending',
          visibleChannels: visibleChannelIndicesRef.current,
        },
      }
      pushUndo({ type: 'create', annotation: copy, previousSelectedAnnotationId })
      // For a non-selecting bulk import, every undo entry restores the
      // selection that existed before the import rather than another copy.
      if (select) previousSelectedAnnotationId = copy.id
      additions.push(copy)
    }
    if (additions.length === 0) return
    setAnnotations((current) => [...current, ...additions])
    if (select) setSelectedAnnotationId(additions[additions.length - 1].id)
  }, [paneId, pushUndo])

  useEffect(() => {
    if (!pendingAnnotations) return
    importAnnotations(pendingAnnotations, { select: false })
    onPendingAnnotationsConsumedRef.current()
  }, [importAnnotations, pendingAnnotations])

  const copyToOtherPanes = useCallback(() => {
    onCopyAnnotationsToOtherPanesRef.current(annotationsRef.current)
  }, [])

  const exportAnnotations = useCallback(() => {
    downloadAnnotationsGeoJson(
      annotationsRef.current,
      imageRef.current?.fileName,
    )
  }, [])

  const openCopySelectedChannels = useCallback(() => {
    const annotationId = selectedAnnotationIdRef.current
    const currentChannelCount = channelCountRef.current
    if (!imageRef.current || !annotationId || currentChannelCount === 0) return
    const currentVisibleChannels = visibleChannelIndicesRef.current
    setCopySelectedChannels({
      annotationId,
      initialChannels:
        currentVisibleChannels.length > 0
          ? currentVisibleChannels
          : Array.from(
              { length: currentChannelCount },
              (_, index) => index,
            ),
    })
  }, [])

  const openCopyPaneChannels = useCallback(() => {
    const currentChannelCount = channelCountRef.current
    if (
      !imageRef.current ||
      annotationsRef.current.length === 0 ||
      currentChannelCount === 0
    ) {
      return
    }
    const currentVisibleChannels = visibleChannelIndicesRef.current
    setCopyPaneChannels(
      currentVisibleChannels.length > 0
        ? currentVisibleChannels
        : Array.from(
            { length: currentChannelCount },
            (_, index) => index,
          ),
    )
  }, [])

  return {
    tool,
    setTool,
    annotations,
    setAnnotations,
    selectedAnnotationId,
    setSelectedAnnotationId,
    fillMode,
    setFillMode,
    canUndo,
    annotationHistogramModal,
    setAnnotationHistogramModal,
    copySelectedChannels,
    setCopySelectedChannels,
    copyPaneChannels,
    setCopyPaneChannels,
    addAnnotation,
    renameAnnotation,
    setAnnotationColor,
    deleteAnnotation,
    undo,
    updateAnnotationPoints,
    commitAnnotationPointsEdit,
    importAnnotations,
    copyToOtherPanes,
    exportAnnotations,
    openCopySelectedChannels,
    openCopyPaneChannels,
  }
}
