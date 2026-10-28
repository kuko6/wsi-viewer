import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { OrthographicView } from 'deck.gl'
import { DETAIL_VIEW_ID, DetailView } from '@hms-dbmi/viv'
import type {
  ActiveAnnotationTool,
  AnnotationPoint,
  AnnotationTool,
  ImageAnnotation,
} from '../types'
import type { SmartSegmentationPrompt } from '../lib/smartSegmentationExecution'
import type { AnnotationGeometrySnapshot } from './model/annotationDocument'
import {
  makeEllipsePoints,
  makeRectanglePoints,
} from './lib/annotationGeometry'
import {
  type AnnotationPointerInfo,
  type DeckInteractionEvent,
  hasAlternateModifier,
  isRightButtonEvent,
  validAnnotationPoint,
} from './lib/annotationPointer'
import { useMinimalAnnotationEditing } from './useMinimalAnnotationEditing'

type ScreenPoint = [number, number]

const MIN_SCREEN_SAMPLE_DISTANCE = 2
const MAX_LIVE_DRAFT_POINTS = 2048

function isShapeTool(
  tool: ActiveAnnotationTool | null,
): tool is 'rectangle' | 'ellipse' {
  return tool === 'rectangle' || tool === 'ellipse'
}

function shapePoints(
  tool: 'rectangle' | 'ellipse',
  start: AnnotationPoint,
  end: AnnotationPoint,
  constrain: boolean,
): AnnotationPoint[] {
  return tool === 'rectangle'
    ? makeRectanglePoints(start, end, constrain)
    : makeEllipsePoints(start, end, constrain)
}

function shiftKeyForEvent(event?: Event): boolean {
  return Boolean(event && 'shiftKey' in event && event.shiftKey)
}

function screenPointForEvent(
  info: AnnotationPointerInfo,
  event: DeckInteractionEvent,
): ScreenPoint | null {
  if (Number.isFinite(info.x) && Number.isFinite(info.y)) {
    return [info.x as number, info.y as number]
  }

  const source = event.srcEvent as
    | (Event & { clientX?: number; clientY?: number })
    | undefined
  if (
    source &&
    Number.isFinite(source.clientX) &&
    Number.isFinite(source.clientY)
  ) {
    return [source.clientX as number, source.clientY as number]
  }
  return null
}

// Ray-casting point-in-polygon test. Annotations are drawn as closed rings in
// image-pixel coordinates; clicking anywhere inside selects the shape.
const annotationBoundsCache = new WeakMap<AnnotationPoint[], [number, number, number, number]>()

function annotationBounds(points: AnnotationPoint[]): [number, number, number, number] {
  const cached = annotationBoundsCache.get(points)
  if (cached) return cached
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const [x, y] of points) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  const bounds: [number, number, number, number] = [minX, minY, maxX, maxY]
  annotationBoundsCache.set(points, bounds)
  return bounds
}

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

// Drawing and geometry editing temporarily own left-drag. Viv's DetailView
// hardcodes `controller: true`, so subclass it to disable Deck panning only
// while the pointer is over an editable region/handle or a gesture is active.
class InteractiveDetailView extends DetailView {
  blockDragPan: boolean

  constructor(args: {
    id: string
    height: number
    width: number
    blockDragPan: boolean
  }) {
    const { blockDragPan, ...viewArgs } = args
    super(viewArgs)
    this.blockDragPan = blockDragPan
  }

  getDeckGlView() {
    return new OrthographicView({
      controller: this.blockDragPan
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

// Pointer-level annotation coordination: freehand drafts, click selection,
// temporary Space-panning, and the focused geometry-editing hook. deck.gl
// reports drag coordinates in image pixels, so none of these paths needs to
// know about the TIFF pyramid or the current zoom.
export function useMinimalAnnotationInteraction(args: {
  height: number
  width: number
  annotationTool: ActiveAnnotationTool | null
  smartSegmentationBusy: boolean
  editingAllowed: boolean
  annotations: ImageAnnotation[]
  selectedAnnotationId: string | null
  sessionId: string | null
  onCreateAnnotation: (
    points: AnnotationPoint[],
    tool?: AnnotationTool,
  ) => void
  onSmartSegment: (prompt: SmartSegmentationPrompt) => void
  onSelectAnnotation: (id: string | null) => void
  onDeleteAnnotation: (id: string) => void
  onPickWholeSlideNucleus?: (point: AnnotationPoint) => boolean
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
    annotationTool,
    annotations,
    editingAllowed,
    height,
    onCommitAnnotationGeometry,
    onCreateAnnotation,
    onDeleteAnnotation,
    onPreviewAnnotationPoints,
    onPickWholeSlideNucleus,
    onRestoreAnnotationGeometry,
    onSelectAnnotation,
    onSmartSegment,
    selectedAnnotationId,
    sessionId,
    smartSegmentationBusy,
    width,
  } = args
  const [draftPoints, setDraftPoints] = useState<AnnotationPoint[]>([])
  const [polygonHoverPoint, setPolygonHoverPoint] =
    useState<AnnotationPoint | null>(null)
  const [temporaryPan, setTemporaryPan] = useState(false)
  const drawingRef = useRef(false)
  const draftRef = useRef<AnnotationPoint[]>([])
  const draftStartRef = useRef<AnnotationPoint | null>(null)
  const draftStartScreenRef = useRef<ScreenPoint | null>(null)
  const lastScreenPointRef = useRef<ScreenPoint | null>(null)
  const publishFrameRef = useRef<number | null>(null)
  const temporaryPanRef = useRef(false)
  const annotationMode =
    annotationTool !== null &&
    !(annotationTool === 'smart' && smartSegmentationBusy)
  const drawingMode = annotationMode && !temporaryPan
  const canvasDeleteEnabled = editingAllowed && annotationTool === null

  // ⌥ click deletes an annotation in Select mode (the same mode in which ⌥
  // click on a vertex deletes only that vertex). Deleting through the list
  // selects the next row for keyboard flow, but the next row can be anywhere
  // on the slide, so a canvas delete of the selected annotation clears the
  // selection instead. Undo restores the annotation.
  const deleteAnnotationFromCanvas = useCallback(
    (id: string) => {
      onDeleteAnnotation(id)
      if (id === selectedAnnotationId) onSelectAnnotation(null)
    },
    [onDeleteAnnotation, onSelectAnnotation, selectedAnnotationId],
  )
  const editing = useMinimalAnnotationEditing({
    enabled: editingAllowed && annotationTool === null,
    temporarilyPanning: temporaryPan,
    annotations,
    selectedAnnotationId,
    sessionId,
    onSelectAnnotation,
    onDeleteAnnotation: deleteAnnotationFromCanvas,
    onPreviewAnnotationPoints,
    onRestoreAnnotationGeometry,
    onCommitAnnotationGeometry,
  })
  const navigationOverrideAvailable =
    annotationMode || editing.selectedAnnotation !== null

  const cancelScheduledPublication = useCallback(() => {
    if (publishFrameRef.current !== null) {
      cancelAnimationFrame(publishFrameRef.current)
      publishFrameRef.current = null
    }
  }, [])

  // Pointer events can arrive much faster than React (and deck.gl) should
  // redraw. Keep the authoritative stroke in a mutable buffer and expose at
  // most one immutable snapshot per animation frame.
  const requestDraftPublication = useCallback(() => {
    if (publishFrameRef.current !== null) return
    publishFrameRef.current = requestAnimationFrame(() => {
      publishFrameRef.current = null
      setDraftPoints([...draftRef.current])
    })
  }, [])

  const discardDraft = useCallback(
    (publish: boolean) => {
      drawingRef.current = false
      draftRef.current = []
      draftStartRef.current = null
      draftStartScreenRef.current = null
      lastScreenPointRef.current = null
      cancelScheduledPublication()
      if (publish) {
        setDraftPoints((current) => (current.length === 0 ? current : []))
        setPolygonHoverPoint(null)
      }
    },
    [cancelScheduledPublication],
  )

  // A tool switch or image change mid-drag must not leave a stale draft
  // behind (or let a drag-end commit it against the new image). Clearing on
  // every identity change also covers one non-null image replacing another.
  useEffect(() => {
    discardDraft(true)
  }, [annotationTool, discardDraft, sessionId])

  // Holding Space temporarily restores the ordinary Deck controller, matching
  // common graphics tools: the user can navigate without leaving Freehand or
  // deselecting an editable annotation. Do not steal Space from text-editing
  // controls or an in-progress gesture; toolbar buttons are intentionally
  // allowed because Chromium leaves focus on the selected tool.
  useEffect(() => {
    if (!navigationOverrideAvailable) {
      temporaryPanRef.current = false
      setTemporaryPan(false)
      return
    }

    const isEditableTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false
      return (
        target.isContentEditable ||
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      )
    }
    const stopTemporaryPan = () => {
      temporaryPanRef.current = false
      setTemporaryPan(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.code !== 'Space' ||
        event.repeat ||
        drawingRef.current ||
        editing.geometryEditing ||
        isEditableTarget(event.target)
      ) {
        return
      }
      event.preventDefault()
      temporaryPanRef.current = true
      setTemporaryPan(true)
    }
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return
      if (temporaryPanRef.current) event.preventDefault()
      stopTemporaryPan()
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('keyup', handleKeyUp)
    window.addEventListener('blur', stopTemporaryPan)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('keyup', handleKeyUp)
      window.removeEventListener('blur', stopTemporaryPan)
      temporaryPanRef.current = false
    }
  }, [editing.geometryEditing, navigationOverrideAvailable])

  // deck.gl normally supplies drag-end even when the pointer leaves the
  // canvas. Window interruption and pointer cancellation are the exceptional
  // paths; discard rather than committing an incomplete stroke.
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        discardDraft(true)
      }
    }
    const handleInterruption = () => {
      discardDraft(true)
    }
    window.addEventListener('blur', handleInterruption)
    window.addEventListener('pointercancel', handleInterruption)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.removeEventListener('blur', handleInterruption)
      window.removeEventListener('pointercancel', handleInterruption)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      // Do not publish state from an unmount cleanup.
      discardDraft(false)
    }
  }, [discardDraft])

  const finishPolygonDraft = useCallback(() => {
    if (draftRef.current.length < 3) return false
    const completed = [...draftRef.current]
    draftRef.current = []
    setDraftPoints([])
    setPolygonHoverPoint(null)
    onCreateAnnotation(completed, 'polygon')
    return true
  }, [onCreateAnnotation])

  useEffect(() => {
    if (annotationTool !== 'polygon') return
    const isTextInput = (target: EventTarget | null) =>
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable)
    const handlePolygonKeyDown = (event: KeyboardEvent) => {
      if (isTextInput(event.target)) return
      if (event.key === 'Enter' && draftRef.current.length >= 3) {
        event.preventDefault()
        event.stopPropagation()
        finishPolygonDraft()
        return
      }
      if (
        (event.key === 'Backspace' || event.key === 'Delete') &&
        draftRef.current.length > 0
      ) {
        event.preventDefault()
        event.stopPropagation()
        draftRef.current = draftRef.current.slice(0, -1)
        setDraftPoints([...draftRef.current])
        setPolygonHoverPoint(null)
        return
      }
      if (event.key === 'Escape' && draftRef.current.length > 0) {
        event.preventDefault()
        event.stopPropagation()
        discardDraft(true)
      }
    }
    // Capture before the global chrome Escape handler so cancelling an
    // unfinished polygon does not also close the annotation toolbar.
    window.addEventListener('keydown', handlePolygonKeyDown, true)
    return () =>
      window.removeEventListener('keydown', handlePolygonKeyDown, true)
  }, [annotationTool, discardDraft, finishPolygonDraft])

  const panBlockedByEditing =
    !temporaryPan &&
    (editing.geometryEditing || editing.editHover !== null)

  const detailView = useMemo(
    () =>
      new InteractiveDetailView({
        id: DETAIL_VIEW_ID,
        width,
        height,
        blockDragPan: drawingMode || panBlockedByEditing,
      }),
    [drawingMode, height, panBlockedByEditing, width],
  )

  const appendDraftPoint = useCallback(
    (
      info: AnnotationPointerInfo,
      event: DeckInteractionEvent,
      force = false,
    ) => {
      const point = validAnnotationPoint(info.coordinate)
      if (!point) return
      const previous = draftRef.current[draftRef.current.length - 1]
      if (previous && point[0] === previous[0] && point[1] === previous[1]) {
        return
      }

      const screenPoint = screenPointForEvent(info, event)
      const previousScreenPoint = lastScreenPointRef.current
      if (
        !force &&
        screenPoint &&
        previousScreenPoint &&
        Math.hypot(
          screenPoint[0] - previousScreenPoint[0],
          screenPoint[1] - previousScreenPoint[1],
        ) < MIN_SCREEN_SAMPLE_DISTANCE
      ) {
        return
      }
      if (
        !force &&
        !screenPoint &&
        previous &&
        Math.hypot(point[0] - previous[0], point[1] - previous[1]) < 0.5
      ) {
        return
      }

      if (draftRef.current.length >= MAX_LIVE_DRAFT_POINTS) {
        // Keep the live PathLayer bounded even during an unusually long
        // scribble. Halving in place preserves the full stroke chronology;
        // the committed polygon receives the stricter 160-vertex pass later.
        draftRef.current = draftRef.current.filter(
          (_, index) => index % 2 === 0,
        )
      }
      draftRef.current.push(point)
      lastScreenPointRef.current = screenPoint
      requestDraftPublication()
    },
    [requestDraftPublication],
  )

  const handleDragStart = useCallback(
    (
      info: AnnotationPointerInfo,
      event: DeckInteractionEvent,
    ) => {
      if (isRightButtonEvent(event.srcEvent)) return
      if (temporaryPanRef.current) return
      if (
        (annotationTool !== 'freehand' &&
          annotationTool !== 'smart' &&
          !isShapeTool(annotationTool)) ||
        (annotationTool === 'smart' && smartSegmentationBusy) ||
        sessionId === null
      ) {
        return
      }
      const point = validAnnotationPoint(info.coordinate)
      if (!point) return
      event.srcEvent?.preventDefault()
      // Starting a new stroke clears the current selection so the fresh shape
      // doesn't inherit the old highlight.
      onSelectAnnotation(null)
      drawingRef.current = true
      draftStartRef.current = point
      draftStartScreenRef.current = screenPointForEvent(info, event)
      draftRef.current = annotationTool === 'freehand' ? [point] : []
      lastScreenPointRef.current = screenPointForEvent(info, event)
      if (annotationTool === 'freehand') {
        requestDraftPublication()
      } else {
        setDraftPoints([])
      }
    },
    [
      annotationTool,
      onSelectAnnotation,
      requestDraftPublication,
      sessionId,
      smartSegmentationBusy,
    ],
  )

  const handleDrag = useCallback(
    (
      info: AnnotationPointerInfo,
      event: DeckInteractionEvent,
    ) => {
      if (!drawingRef.current || !annotationTool) return
      event.srcEvent?.preventDefault()
      if (annotationTool === 'freehand') {
        appendDraftPoint(info, event)
        return
      }
      if (annotationTool === 'smart') {
        const start = draftStartRef.current
        const end = validAnnotationPoint(info.coordinate)
        if (!start || !end) return
        const next = makeRectanglePoints(
          start,
          end,
          shiftKeyForEvent(event.srcEvent),
        )
        draftRef.current = next
        setDraftPoints(next)
        return
      }
      if (!isShapeTool(annotationTool)) return
      const start = draftStartRef.current
      const end = validAnnotationPoint(info.coordinate)
      if (!start || !end) return
      const next = shapePoints(
        annotationTool,
        start,
        end,
        shiftKeyForEvent(event.srcEvent),
      )
      draftRef.current = next
      setDraftPoints(next)
    },
    [appendDraftPoint, annotationTool],
  )

  const handleDragEnd = useCallback(
    (
      info: AnnotationPointerInfo,
      event: DeckInteractionEvent,
    ) => {
      if (!drawingRef.current) return
      event.srcEvent?.preventDefault()
      const completedTool = annotationTool
      let smartPrompt: SmartSegmentationPrompt | null = null
      if (completedTool === 'freehand') {
        appendDraftPoint(info, event, true)
      } else if (isShapeTool(completedTool)) {
        const start = draftStartRef.current
        const end = validAnnotationPoint(info.coordinate)
        if (start && end) {
          draftRef.current = shapePoints(
            completedTool,
            start,
            end,
            shiftKeyForEvent(event.srcEvent),
          )
        }
      } else if (completedTool === 'smart') {
        const start = draftStartRef.current
        const end = validAnnotationPoint(info.coordinate)
        const startScreen = draftStartScreenRef.current
        const endScreen = screenPointForEvent(info, event)
        const dragged = Boolean(
          startScreen &&
          endScreen &&
          Math.hypot(
            endScreen[0] - startScreen[0],
            endScreen[1] - startScreen[1],
          ) >= 4,
        )
        if (start && end && dragged) {
          draftRef.current = makeRectanglePoints(
            start,
            end,
            shiftKeyForEvent(event.srcEvent),
          )
          if (draftRef.current.length >= 4) {
            const xs = draftRef.current.map((point) => point[0])
            const ys = draftRef.current.map((point) => point[1])
            const box = {
              minX: Math.min(...xs),
              minY: Math.min(...ys),
              maxX: Math.max(...xs),
              maxY: Math.max(...ys),
            }
            smartPrompt = {
              point: [
                (box.minX + box.maxX) / 2,
                (box.minY + box.maxY) / 2,
              ],
              box,
            }
          } else {
            // Deck has already classified this as a drag, so no subsequent
            // click event will rescue a horizontal, vertical, or sub-pixel
            // box. Treat it as the point prompt the gesture started from.
            smartPrompt = { point: start }
          }
        } else if (start) {
          smartPrompt = { point: start }
        }
      }
      drawingRef.current = false
      const completed = [...draftRef.current]
      draftRef.current = []
      draftStartRef.current = null
      draftStartScreenRef.current = null
      lastScreenPointRef.current = null
      cancelScheduledPublication()
      setDraftPoints((current) => (current.length === 0 ? current : []))
      if (completedTool === 'smart') {
        if (smartPrompt) onSmartSegment(smartPrompt)
      } else if (completed.length >= 3) {
        onCreateAnnotation(completed, completedTool ?? 'freehand')
      }
    },
    [
      annotationTool,
      appendDraftPoint,
      cancelScheduledPublication,
      onCreateAnnotation,
      onSmartSegment,
    ],
  )

  const handleDeckClick = useCallback(
    (
      info: { coordinate?: number[] | null },
      event?: { srcEvent?: MouseEvent },
    ) => {
      if (
        temporaryPanRef.current ||
        isRightButtonEvent(event?.srcEvent)
      ) {
        return
      }
      const point = validAnnotationPoint(info.coordinate)
      if (!point) return
      if (annotationTool === 'smart') {
        if (smartSegmentationBusy) return
        event?.srcEvent?.preventDefault()
        onSelectAnnotation(null)
        onSmartSegment({ point })
        return
      }
      if (annotationTool === 'polygon') {
        event?.srcEvent?.preventDefault()
        onSelectAnnotation(null)
        const previous = draftRef.current[draftRef.current.length - 1]
        if (
          !previous ||
          Math.hypot(point[0] - previous[0], point[1] - previous[1]) >= 0.5
        ) {
          draftRef.current = [...draftRef.current, point]
          setDraftPoints([...draftRef.current])
        }
        setPolygonHoverPoint(null)
        if ((event?.srcEvent?.detail ?? 1) >= 2) {
          finishPolygonDraft()
        }
        return
      }
      if (annotationTool !== null) return
      const coordinate = info.coordinate
      if (!coordinate) return
      const [x, y] = coordinate
      const deleting =
        canvasDeleteEnabled && hasAlternateModifier(event?.srcEvent)
      for (let index = annotations.length - 1; index >= 0; index--) {
        const annotation = annotations[index]
        const [minX, minY, maxX, maxY] = annotationBounds(annotation.points)
        if (x < minX || x > maxX || y < minY || y > maxY) continue
        if (pointInAnnotationPolygon(x, y, annotation.points)) {
          if (deleting) deleteAnnotationFromCanvas(annotation.id)
          else onSelectAnnotation(annotation.id)
          return
        }
      }
      // A missed ⌥ click changes nothing: it neither clears the selection
      // nor picks a whole image nucleus, which this gesture cannot delete.
      if (deleting) return
      if (onPickWholeSlideNucleus?.(point)) return
      onSelectAnnotation(null)
    },
    [
      annotationTool,
      annotations,
      canvasDeleteEnabled,
      deleteAnnotationFromCanvas,
      finishPolygonDraft,
      onSelectAnnotation,
      onPickWholeSlideNucleus,
      onSmartSegment,
      smartSegmentationBusy,
    ],
  )

  const handleDeckHover = useCallback(
    (info: AnnotationPointerInfo) => {
      if (
        annotationTool !== 'polygon' ||
        temporaryPanRef.current ||
        draftRef.current.length === 0
      ) {
        setPolygonHoverPoint(null)
        return
      }
      setPolygonHoverPoint(validAnnotationPoint(info.coordinate))
    },
    [annotationTool],
  )

  const handlePolygonDraftVertexClick = useCallback(
    (
      info: AnnotationPointerInfo<{ index: number }>,
      event: DeckInteractionEvent,
    ) => {
      if (
        temporaryPanRef.current ||
        annotationTool !== 'polygon' ||
        info.object?.index !== 0 ||
        draftRef.current.length < 3 ||
        isRightButtonEvent(event.srcEvent)
      ) {
        return false
      }
      event.srcEvent?.preventDefault()
      event.srcEvent?.stopPropagation()
      return finishPolygonDraft()
    },
    [annotationTool, finishPolygonDraft],
  )

  return {
    annotationMode,
    temporaryPan,
    ...editing,
    detailView,
    draftPoints,
    polygonHoverPoint,
    handleDeckHover,
    handleDeckClick,
    handleDrag,
    handleDragEnd,
    handleDragStart,
    handlePolygonDraftVertexClick,
  }
}
