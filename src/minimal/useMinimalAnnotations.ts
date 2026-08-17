import { useCallback, useEffect, useRef, useState } from 'react'
import type { AnnotationPoint, ImageAnnotation } from '../types'

const FREEHAND_MIN_VERTEX_COUNT = 3
const FREEHAND_SIMPLIFY_TOLERANCE = 2
const FREEHAND_MAX_VERTEX_COUNT = 160
const ANNOTATION_COLOR: [number, number, number] = [142, 226, 250]

// Drop non-finite points, dedupe points closer than 0.5 px, and close the ring
// by removing a trailing point that lands on the start point.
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

// Ramer–Douglas–Peucker line simplification. Freehand drags produce hundreds
// of points per stroke; this keeps the stored polygon small enough to edit
// and export without collapsing the shape.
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

export function useMinimalAnnotations(
  paneId: string,
  sessionId: string | null,
) {
  const [tool, setTool] = useState<'freehand' | null>(null)
  const [annotations, setAnnotations] = useState<ImageAnnotation[]>([])
  const [selectedAnnotationId, setSelectedAnnotationId] =
    useState<string | null>(null)
  const annotationCounterRef = useRef(1)

  // A new image (or a closed one) invalidates the previous pane's shapes.
  useEffect(() => {
    setTool(null)
    setAnnotations([])
    setSelectedAnnotationId(null)
    annotationCounterRef.current = 1
  }, [sessionId])

  const addAnnotation = useCallback(
    (points: AnnotationPoint[]) => {
      const cleaned = cleanAnnotationPoints(points)
      const editablePoints = simplifyFreehandAnnotationPoints(cleaned)
      if (editablePoints.length < FREEHAND_MIN_VERTEX_COUNT) return
      const index = annotationCounterRef.current++
      const annotation: ImageAnnotation = {
        id: `${paneId}-annotation-${index}-${Date.now()}`,
        name: `Annotation ${index}`,
        tool: 'freehand',
        points: editablePoints,
        color: ANNOTATION_COLOR,
        createdAt: Date.now(),
        quantification: {
          status: 'pending',
          visibleChannels: [],
        },
      }
      setAnnotations((current) => [...current, annotation])
      setSelectedAnnotationId(annotation.id)
    },
    [paneId],
  )

  const selectAnnotation = useCallback((id: string | null) => {
    setSelectedAnnotationId(id)
  }, [])

  const deleteAnnotation = useCallback((id: string) => {
    setAnnotations((current) =>
      current.filter((annotation) => annotation.id !== id),
    )
    setSelectedAnnotationId((current) => (current === id ? null : current))
  }, [])

  const setAnnotationColor = useCallback(
    (id: string, color: [number, number, number]) => {
      setAnnotations((current) =>
        current.map((annotation) =>
          annotation.id === id ? { ...annotation, color } : annotation,
        ),
      )
    },
    [],
  )

  const renameAnnotation = useCallback((id: string, name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    setAnnotations((current) =>
      current.map((annotation) =>
        annotation.id === id ? { ...annotation, name: trimmed } : annotation,
      ),
    )
  }, [])

  return {
    tool,
    setTool,
    annotations,
    selectedAnnotationId,
    addAnnotation,
    selectAnnotation,
    deleteAnnotation,
    setAnnotationColor,
    renameAnnotation,
  }
}
