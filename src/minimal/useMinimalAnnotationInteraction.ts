import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { OrthographicView } from 'deck.gl'
import { DETAIL_VIEW_ID, DetailView } from '@hms-dbmi/viv'
import type { AnnotationPoint, ImageAnnotation } from '../types'

type DeckInteractionEvent = {
  srcEvent?: Event
}

function validPoint(coordinate?: number[] | null): AnnotationPoint | null {
  if (
    !coordinate ||
    !Number.isFinite(coordinate[0]) ||
    !Number.isFinite(coordinate[1])
  ) {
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

// Ray-casting point-in-polygon test. Annotations are drawn as closed rings in
// image-pixel coordinates; clicking anywhere inside selects the shape.
function pointInAnnotationPolygon(
  x: number,
  y: number,
  points: AnnotationPoint[],
): boolean {
  let inside = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i]
    const [xj, yj] = points[j]
    const intersects =
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi) + xi
    if (intersects) inside = !inside
  }
  return inside
}

// While an annotation tool is active, left-drag must draw instead of panning.
// Viv's DetailView hardcodes `controller: true`, so subclass it to swap in an
// OrthographicView that disables drag panning (and double-click zoom) for the
// duration of the tool.
class AnnotatableDetailView extends DetailView {
  annotationMode: boolean

  constructor(args: {
    id: string
    height: number
    width: number
    annotationMode: boolean
  }) {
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

// Pointer-level annotation interaction: freehand draft collection, draft
// lifecycle, and click-to-select. deck.gl reports drag coordinates in image
// pixels (the viewport unprojects them even without pickable layers), so this
// hook stays coordinate-agnostic and only ever hands AnnotationPoints up.
export function useMinimalAnnotationInteraction(args: {
  height: number
  width: number
  annotationTool: 'freehand' | null
  annotations: ImageAnnotation[]
  sessionId: string | null
  onCreateAnnotation: (points: AnnotationPoint[]) => void
  onSelectAnnotation: (id: string | null) => void
}) {
  const {
    annotationTool,
    annotations,
    height,
    onCreateAnnotation,
    onSelectAnnotation,
    sessionId,
    width,
  } = args
  const [draftPoints, setDraftPoints] = useState<AnnotationPoint[]>([])
  const drawingRef = useRef(false)
  const draftRef = useRef<AnnotationPoint[]>([])
  const annotationMode = annotationTool !== null

  // A tool switch or image change mid-drag must not leave a stale draft
  // behind (or let a drag-end commit it against the new image).
  useEffect(() => {
    if (annotationTool !== 'freehand' || sessionId === null) {
      drawingRef.current = false
      draftRef.current = []
      setDraftPoints([])
    }
  }, [annotationTool, sessionId])

  const detailView = useMemo(
    () =>
      new AnnotatableDetailView({
        id: DETAIL_VIEW_ID,
        width,
        height,
        annotationMode,
      }),
    [annotationMode, height, width],
  )

  const appendDraftPoint = useCallback((coordinate?: number[] | null) => {
    const point = validPoint(coordinate)
    if (!point) return
    const previous = draftRef.current[draftRef.current.length - 1]
    if (
      previous &&
      Math.hypot(point[0] - previous[0], point[1] - previous[1]) < 0.5
    ) {
      return
    }
    const next = [...draftRef.current, point]
    draftRef.current = next
    setDraftPoints(next)
  }, [])

  const handleDragStart = useCallback(
    (
      info: { coordinate?: number[] | null },
      event: DeckInteractionEvent,
    ) => {
      if (isRightButtonEvent(event.srcEvent)) return
      if (annotationTool !== 'freehand' || sessionId === null) return
      const point = validPoint(info.coordinate)
      if (!point) return
      event.srcEvent?.preventDefault()
      // Starting a new stroke clears the current selection so the fresh shape
      // doesn't inherit the old highlight.
      onSelectAnnotation(null)
      drawingRef.current = true
      draftRef.current = [point]
      setDraftPoints([point])
    },
    [annotationTool, onSelectAnnotation, sessionId],
  )

  const handleDrag = useCallback(
    (
      info: { coordinate?: number[] | null },
      event: DeckInteractionEvent,
    ) => {
      if (!drawingRef.current || annotationTool !== 'freehand') return
      event.srcEvent?.preventDefault()
      appendDraftPoint(info.coordinate)
    },
    [appendDraftPoint, annotationTool],
  )

  const handleDragEnd = useCallback(
    (
      info: { coordinate?: number[] | null },
      event: DeckInteractionEvent,
    ) => {
      if (!drawingRef.current) return
      event.srcEvent?.preventDefault()
      appendDraftPoint(info.coordinate)
      drawingRef.current = false
      const completed = draftRef.current
      draftRef.current = []
      setDraftPoints([])
      if (completed.length >= 3) {
        onCreateAnnotation(completed)
      }
    },
    [appendDraftPoint, onCreateAnnotation],
  )

  const handleDeckClick = useCallback(
    (
      info: { coordinate?: number[] | null },
      event?: { srcEvent?: MouseEvent },
    ) => {
      if (isRightButtonEvent(event?.srcEvent)) return
      const coordinate = info.coordinate
      if (!coordinate) return
      const [x, y] = coordinate
      for (let index = annotations.length - 1; index >= 0; index--) {
        const annotation = annotations[index]
        if (pointInAnnotationPolygon(x, y, annotation.points)) {
          onSelectAnnotation(annotation.id)
          return
        }
      }
      onSelectAnnotation(null)
    },
    [annotations, onSelectAnnotation],
  )

  return {
    annotationMode,
    detailView,
    draftPoints,
    handleDeckClick,
    handleDrag,
    handleDragEnd,
    handleDragStart,
  }
}
