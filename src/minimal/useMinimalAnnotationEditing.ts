import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AnnotationPoint,
  AnnotationTool,
  ImageAnnotation,
} from '../types'
import {
  makeEllipsePoints,
  makeRectanglePoints,
} from './lib/annotationGeometry'
import {
  hasAlternateModifier,
  isRightButtonEvent,
  type AnnotationPointerInfo,
  type DeckInteractionEvent,
  validAnnotationPoint,
} from './lib/annotationPointer'
import type { AnnotationGeometrySnapshot } from './model/annotationDocument'

export type MinimalAnnotationVertexHandle = {
  annotationId: string
  index: number
  position: AnnotationPoint
  ellipseSide?: EllipseHandleSide
}

export type MinimalAnnotationInsertionHandle = {
  annotationId: string
  insertAt: number
  position: AnnotationPoint
}

type GeometryEdit = {
  annotationId: string
  tool: AnnotationTool
  vertexIndex: number | null
  ellipseSide?: EllipseHandleSide
  start: AnnotationPoint
  original: AnnotationGeometrySnapshot
}

type EllipseHandleSide = 'right' | 'bottom' | 'left' | 'top'

type EllipseHandle = {
  index: number
  position: AnnotationPoint
  ellipseSide: EllipseHandleSide
}

function annotationTool(annotation: ImageAnnotation): AnnotationTool {
  return annotation.tool ?? 'freehand'
}

function isEditablePolygonTool(tool: AnnotationTool): boolean {
  return tool === 'freehand' || tool === 'polygon'
}

function rectangleFromDraggedCorner(
  points: AnnotationPoint[],
  draggedIndex: number,
  dragged: AnnotationPoint,
): AnnotationPoint[] {
  if (points.length !== 4) return []
  const opposite = points[(draggedIndex + 2) % 4]
  return makeRectanglePoints(opposite, dragged)
}

function ellipseFromDraggedHandle(
  points: AnnotationPoint[],
  side: EllipseHandleSide,
  dragged: AnnotationPoint,
): AnnotationPoint[] {
  if (points.length < 4) return []
  const xs = points.map((point) => point[0])
  const ys = points.map((point) => point[1])
  let minX = Math.min(...xs)
  let maxX = Math.max(...xs)
  let minY = Math.min(...ys)
  let maxY = Math.max(...ys)
  if (side === 'right') maxX = dragged[0]
  else if (side === 'bottom') maxY = dragged[1]
  else if (side === 'left') minX = dragged[0]
  else minY = dragged[1]
  return makeEllipsePoints([minX, minY], [maxX, maxY])
}

function ellipseHandles(points: AnnotationPoint[]): EllipseHandle[] {
  if (points.length === 0) return []
  const extremeIndex = (
    isBetter: (candidate: AnnotationPoint, current: AnnotationPoint) => boolean,
  ) => {
    let best = 0
    for (let index = 1; index < points.length; index++) {
      if (isBetter(points[index], points[best])) best = index
    }
    return best
  }
  const handles: Array<[EllipseHandleSide, number]> = [
    ['right', extremeIndex((candidate, current) => candidate[0] > current[0])],
    ['bottom', extremeIndex((candidate, current) => candidate[1] > current[1])],
    ['left', extremeIndex((candidate, current) => candidate[0] < current[0])],
    ['top', extremeIndex((candidate, current) => candidate[1] < current[1])],
  ]
  return handles.map(([ellipseSide, index]) => ({
    index,
    position: points[index],
    ellipseSide,
  }))
}

function snapshotAnnotationGeometry(
  annotation: ImageAnnotation,
): AnnotationGeometrySnapshot {
  return {
    points: annotation.points.map(
      (point) => [point[0], point[1]] as AnnotationPoint,
    ),
    quantification: annotation.quantification,
    sourceProperties: annotation.sourceProperties,
  }
}

function closestPointOnAnnotationEdge(
  point: AnnotationPoint,
  points: AnnotationPoint[],
): { insertAt: number; projected: AnnotationPoint } | null {
  if (points.length < 2) return null
  let closest: {
    insertAt: number
    projected: AnnotationPoint
  } | null = null
  let closestDistanceSquared = Number.POSITIVE_INFINITY

  for (let index = 0; index < points.length; index++) {
    const start = points[index]
    const end = points[(index + 1) % points.length]
    const dx = end[0] - start[0]
    const dy = end[1] - start[1]
    const lengthSquared = dx * dx + dy * dy
    const amount =
      lengthSquared === 0
        ? 0
        : Math.max(
            0,
            Math.min(
              1,
              ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) /
                lengthSquared,
            ),
          )
    const projected: AnnotationPoint = [
      start[0] + dx * amount,
      start[1] + dy * amount,
    ]
    const distanceSquared =
      (point[0] - projected[0]) ** 2 + (point[1] - projected[1]) ** 2
    if (distanceSquared < closestDistanceSquared) {
      closestDistanceSquared = distanceSquared
      closest = { insertAt: index + 1, projected }
    }
  }

  return closest
}

export function useMinimalAnnotationEditing(args: {
  enabled: boolean
  temporarilyPanning: boolean
  annotations: ImageAnnotation[]
  selectedAnnotationId: string | null
  sessionId: string | null
  onSelectAnnotation: (id: string | null) => void
  onDeleteAnnotation: (id: string) => void
  onPreviewAnnotationPoints: (id: string, points: AnnotationPoint[]) => void
  onRestoreAnnotationGeometry: (
    id: string,
    geometry: AnnotationGeometrySnapshot,
  ) => void
  onCommitAnnotationGeometry: (
    id: string,
    previous: AnnotationGeometrySnapshot,
  ) => void
}) {
  const {
    annotations,
    enabled,
    onCommitAnnotationGeometry,
    onDeleteAnnotation,
    onPreviewAnnotationPoints,
    onRestoreAnnotationGeometry,
    onSelectAnnotation,
    selectedAnnotationId,
    sessionId,
    temporarilyPanning,
  } = args
  const [editHover, setEditHover] = useState<'body' | 'vertex' | null>(null)
  const [insertionHandle, setInsertionHandle] =
    useState<MinimalAnnotationInsertionHandle | null>(null)
  const [geometryEditing, setGeometryEditing] = useState(false)
  const editRef = useRef<GeometryEdit | null>(null)
  const temporarilyPanningRef = useRef(temporarilyPanning)
  temporarilyPanningRef.current = temporarilyPanning

  const selectedAnnotation = useMemo(() => {
    if (!enabled || !selectedAnnotationId) return null
    return (
      annotations.find(
        (annotation) => annotation.id === selectedAnnotationId,
      ) ?? null
    )
  }, [annotations, enabled, selectedAnnotationId])

  const vertexHandles = useMemo<MinimalAnnotationVertexHandle[]>(
    () => {
      if (!selectedAnnotation) return []
      const tool = annotationTool(selectedAnnotation)
      const handles =
        tool === 'ellipse'
          ? ellipseHandles(selectedAnnotation.points)
          : selectedAnnotation.points.map((position, index) => ({
              index,
              position,
            }))
      return handles.map((handle) => ({
        annotationId: selectedAnnotation.id,
        ...handle,
      }))
    },
    [selectedAnnotation],
  )

  const finishEdit = useCallback(
    (commit: boolean, publishState = true) => {
      const edit = editRef.current
      editRef.current = null
      if (edit) {
        if (commit) {
          onCommitAnnotationGeometry(edit.annotationId, edit.original)
        } else {
          onRestoreAnnotationGeometry(edit.annotationId, edit.original)
        }
      }
      if (publishState) setGeometryEditing(false)
    },
    [onCommitAnnotationGeometry, onRestoreAnnotationGeometry],
  )

  // Pane/session changes and leaving the annotation surface cancel a gesture
  // rather than committing a partial edit against an invisible document.
  useEffect(() => {
    const edit = editRef.current
    if (
      edit &&
      (edit.annotationId !== selectedAnnotation?.id || !enabled)
    ) {
      finishEdit(false)
    }
    if (!enabled || temporarilyPanning) {
      setEditHover(null)
      setInsertionHandle(null)
    } else {
      setInsertionHandle((current) =>
        current && current.annotationId !== selectedAnnotation?.id
          ? null
          : current,
      )
    }
  }, [enabled, finishEdit, selectedAnnotation?.id, sessionId, temporarilyPanning])

  useEffect(() => {
    const cancel = () => finishEdit(false)
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') cancel()
    }
    window.addEventListener('blur', cancel)
    window.addEventListener('pointercancel', cancel)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.removeEventListener('blur', cancel)
      window.removeEventListener('pointercancel', cancel)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      finishEdit(false, false)
    }
  }, [finishEdit])

  const handleAnnotationBodyHover = useCallback(
    (info: AnnotationPointerInfo<ImageAnnotation>) => {
      if (temporarilyPanningRef.current || editRef.current) return
      setEditHover((current) =>
        info.object ? 'body' : current === 'body' ? null : current,
      )
    },
    [],
  )

  const handleVertexHover = useCallback(
    (info: AnnotationPointerInfo<MinimalAnnotationVertexHandle>) => {
      if (temporarilyPanningRef.current || editRef.current) return
      setEditHover((current) =>
        info.object ? 'vertex' : current === 'vertex' ? null : current,
      )
    },
    [],
  )

  const beginEdit = useCallback(
    (
      annotation: ImageAnnotation,
      vertexIndex: number | null,
      coordinate: number[] | null | undefined,
      event: DeckInteractionEvent,
      ellipseSide?: EllipseHandleSide,
    ) => {
      if (
        temporarilyPanningRef.current ||
        isRightButtonEvent(event.srcEvent)
      ) {
        return false
      }
      const point = validAnnotationPoint(coordinate)
      if (!point) return false
      event.srcEvent?.preventDefault()
      event.srcEvent?.stopPropagation()
      onSelectAnnotation(annotation.id)
      setInsertionHandle(null)
      editRef.current = {
        annotationId: annotation.id,
        tool: annotationTool(annotation),
        vertexIndex,
        ellipseSide,
        start: point,
        original: snapshotAnnotationGeometry(annotation),
      }
      setGeometryEditing(true)
      setEditHover(vertexIndex === null ? 'body' : 'vertex')
      return true
    },
    [onSelectAnnotation],
  )

  const updateEdit = useCallback(
    (
      coordinate: number[] | null | undefined,
      event: DeckInteractionEvent,
    ) => {
      const edit = editRef.current
      const point = validAnnotationPoint(coordinate)
      if (!edit || !point || isRightButtonEvent(event.srcEvent)) return false
      event.srcEvent?.preventDefault()
      event.srcEvent?.stopPropagation()
      const points =
        edit.vertexIndex === null
          ? edit.original.points.map(
              (original) =>
                [
                  original[0] + point[0] - edit.start[0],
                  original[1] + point[1] - edit.start[1],
                ] as AnnotationPoint,
            )
          : edit.tool === 'rectangle'
            ? rectangleFromDraggedCorner(
                edit.original.points,
                edit.vertexIndex,
                point,
              )
            : edit.tool === 'ellipse' && edit.ellipseSide
              ? ellipseFromDraggedHandle(
                  edit.original.points,
                  edit.ellipseSide,
                  point,
                )
              : edit.original.points.map((original, index) =>
                  index === edit.vertexIndex
                    ? point
                    : ([original[0], original[1]] as AnnotationPoint),
                )
      if (points.length < 3) return false
      onPreviewAnnotationPoints(edit.annotationId, points)
      return true
    },
    [onPreviewAnnotationPoints],
  )

  const endEdit = useCallback(
    (info: AnnotationPointerInfo, event: DeckInteractionEvent) => {
      if (!editRef.current) return false
      updateEdit(info.coordinate, event)
      finishEdit(true)
      setEditHover(null)
      return true
    },
    [finishEdit, updateEdit],
  )

  const handleAnnotationBodyDragStart = useCallback(
    (
      info: AnnotationPointerInfo<ImageAnnotation>,
      event: DeckInteractionEvent,
    ) =>
      info.object
        ? beginEdit(info.object, null, info.coordinate, event)
        : false,
    [beginEdit],
  )

  const handleVertexDragStart = useCallback(
    (
      info: AnnotationPointerInfo<MinimalAnnotationVertexHandle>,
      event: DeckInteractionEvent,
    ) => {
      const handle = info.object
      const annotation = handle
        ? annotations.find(
            (candidate) => candidate.id === handle.annotationId,
          )
        : null
      return handle && annotation
        ? beginEdit(
            annotation,
            handle.index,
            info.coordinate ?? handle.position,
            event,
            handle.ellipseSide,
          )
        : false
    },
    [annotations, beginEdit],
  )

  const handleVertexClick = useCallback(
    (
      info: AnnotationPointerInfo<MinimalAnnotationVertexHandle>,
      event: DeckInteractionEvent,
    ) => {
      const handle = info.object
      if (!handle || isRightButtonEvent(event.srcEvent)) return false
      // A handle click belongs to the editor even when no modifier is held;
      // otherwise the deck-level polygon hit test may deselect an edge point.
      event.srcEvent?.preventDefault()
      event.srcEvent?.stopPropagation()
      const annotation = annotations.find(
        (candidate) => candidate.id === handle.annotationId,
      )
      if (
        !hasAlternateModifier(event.srcEvent) ||
        !annotation ||
        !isEditablePolygonTool(annotationTool(annotation)) ||
        annotation.points.length <= 3
      ) {
        return true
      }

      const original = snapshotAnnotationGeometry(annotation)
      const points = annotation.points.filter(
        (_point, index) => index !== handle.index,
      )
      onSelectAnnotation(annotation.id)
      onPreviewAnnotationPoints(annotation.id, points)
      onCommitAnnotationGeometry(annotation.id, original)
      return true
    },
    [
      annotations,
      onCommitAnnotationGeometry,
      onPreviewAnnotationPoints,
      onSelectAnnotation,
    ],
  )

  const handleAnnotationEdgeClick = useCallback(
    (
      info: AnnotationPointerInfo<ImageAnnotation>,
      event: DeckInteractionEvent,
    ) => {
      if (
        !info.object ||
        isRightButtonEvent(event.srcEvent)
      ) {
        return false
      }
      // ⌥ click deletes the annotation anywhere on it. The edge band reaches
      // a few pixels outside the outline, past the canvas's inside-polygon
      // hit test, so it has to delete here rather than fall through.
      if (hasAlternateModifier(event.srcEvent)) {
        if (temporarilyPanningRef.current) return false
        event.srcEvent?.preventDefault()
        event.srcEvent?.stopPropagation()
        setInsertionHandle(null)
        onDeleteAnnotation(info.object.id)
        return true
      }
      const clicked = validAnnotationPoint(info.coordinate)
      const annotation = annotations.find(
        (candidate) => candidate.id === info.object?.id,
      )
      if (
        !clicked ||
        !annotation ||
        !isEditablePolygonTool(annotationTool(annotation))
      ) {
        return false
      }
      const insertion = closestPointOnAnnotationEdge(
        clicked,
        annotation.points,
      )
      if (!insertion) return false

      event.srcEvent?.preventDefault()
      event.srcEvent?.stopPropagation()
      const original = snapshotAnnotationGeometry(annotation)
      const points = [
        ...annotation.points.slice(0, insertion.insertAt),
        insertion.projected,
        ...annotation.points.slice(insertion.insertAt),
      ]
      setInsertionHandle(null)
      onSelectAnnotation(annotation.id)
      onPreviewAnnotationPoints(annotation.id, points)
      onCommitAnnotationGeometry(annotation.id, original)
      return true
    },
    [
      annotations,
      onCommitAnnotationGeometry,
      onDeleteAnnotation,
      onPreviewAnnotationPoints,
      onSelectAnnotation,
    ],
  )

  const handleAnnotationEdgeHover = useCallback(
    (info: AnnotationPointerInfo<ImageAnnotation>) => {
      if (
        temporarilyPanningRef.current ||
        editRef.current ||
        !info.object
      ) {
        setInsertionHandle(null)
        return
      }
      const pointer = validAnnotationPoint(info.coordinate)
      const annotation = annotations.find(
        (candidate) => candidate.id === info.object?.id,
      )
      const edge =
        pointer &&
        annotation &&
        isEditablePolygonTool(annotationTool(annotation))
          ? closestPointOnAnnotationEdge(pointer, annotation.points)
          : null
      if (!annotation || !edge) {
        setInsertionHandle(null)
        return
      }
      const start = annotation.points[edge.insertAt - 1]
      const end = annotation.points[edge.insertAt % annotation.points.length]
      setInsertionHandle((current) =>
        current?.annotationId === annotation.id &&
        current.insertAt === edge.insertAt
          ? current
          : {
              annotationId: annotation.id,
              insertAt: edge.insertAt,
              position: [
                (start[0] + end[0]) / 2,
                (start[1] + end[1]) / 2,
              ],
            },
      )
    },
    [annotations],
  )

  const handleGeometryDrag = useCallback(
    (info: AnnotationPointerInfo, event: DeckInteractionEvent) =>
      updateEdit(info.coordinate, event),
    [updateEdit],
  )

  return {
    selectedAnnotation,
    vertexHandles,
    insertionHandle,
    editingEnabled:
      selectedAnnotation !== null && !temporarilyPanning,
    editHover,
    geometryEditing,
    handleAnnotationBodyHover,
    handleAnnotationBodyDragStart,
    handleAnnotationEdgeClick,
    handleAnnotationEdgeHover,
    handleVertexHover,
    handleVertexClick,
    handleVertexDragStart,
    handleGeometryDrag,
    handleGeometryDragEnd: endEdit,
  }
}
