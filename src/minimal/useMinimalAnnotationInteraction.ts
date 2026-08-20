import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { OrthographicView } from 'deck.gl'
import { DETAIL_VIEW_ID, DetailView } from '@hms-dbmi/viv'
import type { AnnotationPoint, ImageAnnotation } from '../types'

type DeckInteractionEvent = {
  srcEvent?: Event
}

type DeckInteractionInfo = {
  coordinate?: number[] | null
  x?: number
  y?: number
}

type ScreenPoint = [number, number]

const MIN_SCREEN_SAMPLE_DISTANCE = 2
const MAX_LIVE_DRAFT_POINTS = 2048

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

function screenPointForEvent(
  info: DeckInteractionInfo,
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
  const [temporaryPan, setTemporaryPan] = useState(false)
  const drawingRef = useRef(false)
  const draftRef = useRef<AnnotationPoint[]>([])
  const lastScreenPointRef = useRef<ScreenPoint | null>(null)
  const publishFrameRef = useRef<number | null>(null)
  const temporaryPanRef = useRef(false)
  const annotationMode = annotationTool !== null
  const drawingMode = annotationMode && !temporaryPan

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
      lastScreenPointRef.current = null
      cancelScheduledPublication()
      if (publish) {
        setDraftPoints((current) => (current.length === 0 ? current : []))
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
  // common graphics tools: the user can navigate a large image without
  // leaving Freehand and then continue drawing on release. Do not steal Space
  // from text-editing controls or an in-progress stroke; toolbar buttons are
  // intentionally allowed because Chromium leaves focus on Freehand after it
  // is selected.
  useEffect(() => {
    if (!annotationMode) {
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
  }, [annotationMode])

  // deck.gl normally supplies drag-end even when the pointer leaves the
  // canvas. Window interruption and pointer cancellation are the exceptional
  // paths; discard rather than committing an incomplete stroke.
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') discardDraft(true)
    }
    const handleInterruption = () => discardDraft(true)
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

  const detailView = useMemo(
    () =>
      new AnnotatableDetailView({
        id: DETAIL_VIEW_ID,
        width,
        height,
        annotationMode: drawingMode,
      }),
    [drawingMode, height, width],
  )

  const appendDraftPoint = useCallback(
    (
      info: DeckInteractionInfo,
      event: DeckInteractionEvent,
      force = false,
    ) => {
      const point = validPoint(info.coordinate)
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
      info: DeckInteractionInfo,
      event: DeckInteractionEvent,
    ) => {
      if (isRightButtonEvent(event.srcEvent)) return
      if (temporaryPanRef.current) return
      if (annotationTool !== 'freehand' || sessionId === null) return
      const point = validPoint(info.coordinate)
      if (!point) return
      event.srcEvent?.preventDefault()
      // Starting a new stroke clears the current selection so the fresh shape
      // doesn't inherit the old highlight.
      onSelectAnnotation(null)
      drawingRef.current = true
      draftRef.current = [point]
      lastScreenPointRef.current = screenPointForEvent(info, event)
      requestDraftPublication()
    },
    [
      annotationTool,
      onSelectAnnotation,
      requestDraftPublication,
      sessionId,
    ],
  )

  const handleDrag = useCallback(
    (
      info: DeckInteractionInfo,
      event: DeckInteractionEvent,
    ) => {
      if (!drawingRef.current || annotationTool !== 'freehand') return
      event.srcEvent?.preventDefault()
      appendDraftPoint(info, event)
    },
    [appendDraftPoint, annotationTool],
  )

  const handleDragEnd = useCallback(
    (
      info: DeckInteractionInfo,
      event: DeckInteractionEvent,
    ) => {
      if (!drawingRef.current) return
      event.srcEvent?.preventDefault()
      appendDraftPoint(info, event, true)
      drawingRef.current = false
      const completed = [...draftRef.current]
      draftRef.current = []
      lastScreenPointRef.current = null
      cancelScheduledPublication()
      setDraftPoints((current) => (current.length === 0 ? current : []))
      if (completed.length >= 3) {
        onCreateAnnotation(completed)
      }
    },
    [appendDraftPoint, cancelScheduledPublication, onCreateAnnotation],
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
    temporaryPan,
    detailView,
    draftPoints,
    handleDeckClick,
    handleDrag,
    handleDragEnd,
    handleDragStart,
  }
}
