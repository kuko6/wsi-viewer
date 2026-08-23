import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { normalizeOrthoViewState } from '../lib/orthoViewState'
import { DetailView, DETAIL_VIEW_ID } from '@hms-dbmi/viv'
import type {
  ActiveAnnotationTool,
  AnnotationPoint,
  AnnotationTool,
  ImageAnnotation,
  LoadedSegmentation,
  SegmentationMode,
  SegmentationProperties,
} from '../types'
import { hitTestPolygon } from '../lib/geojson'
import { isPointInAnnotationPolygon } from '../lib/annotationQuantification'
import { RotatableOrthographicView } from '../lib/rotatableOrthographicView'

const INTERACTION_SETTLE_MS = 150
const DEGREES_TO_RADIANS = Math.PI / 180
const BLANK_VIEW_STATE = { target: [0, 0, 0], zoom: 0 }

type ViewerViewState = {
  target?: unknown
  zoom?: number
  rotationOrbit?: number
  [key: string]: unknown
}

type ManualPanState = {
  pointerId: number
  screenX: number
  screenY: number
  viewState: ViewerViewState
}

export type AnnotationVertexHandle = {
  annotationId: string
  index: number
  position: AnnotationPoint
  color: [number, number, number]
  tool: AnnotationTool
  kind: 'vertex' | 'insert'
}

export type AnnotationVertexInfo = {
  object?: AnnotationVertexHandle
  coordinate?: number[] | null
}

export type DeckInteractionEvent = {
  srcEvent?: Event
}

export type SmartSegmentationPrompt = {
  point: AnnotationPoint
  box?: {
    minX: number
    minY: number
    maxX: number
    maxY: number
  }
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

function makeRectanglePoints(
  start: AnnotationPoint,
  end: AnnotationPoint,
  constrainSquare: boolean,
): AnnotationPoint[] {
  let endX = end[0]
  let endY = end[1]
  if (constrainSquare) {
    const dx = endX - start[0]
    const dy = endY - start[1]
    const side = Math.max(Math.abs(dx), Math.abs(dy))
    endX = start[0] + Math.sign(dx || 1) * side
    endY = start[1] + Math.sign(dy || 1) * side
  }
  if (Math.abs(endX - start[0]) < 0.5 || Math.abs(endY - start[1]) < 0.5) {
    return []
  }
  return [
    [start[0], start[1]],
    [endX, start[1]],
    [endX, endY],
    [start[0], endY],
  ]
}

function makeEllipsePoints(
  start: AnnotationPoint,
  end: AnnotationPoint,
  constrainCircle: boolean,
): AnnotationPoint[] {
  let endX = end[0]
  let endY = end[1]
  if (constrainCircle) {
    const dx = endX - start[0]
    const dy = endY - start[1]
    const side = Math.max(Math.abs(dx), Math.abs(dy))
    endX = start[0] + Math.sign(dx || 1) * side
    endY = start[1] + Math.sign(dy || 1) * side
  }
  const cx = (start[0] + endX) / 2
  const cy = (start[1] + endY) / 2
  const rx = Math.abs(endX - start[0]) / 2
  const ry = Math.abs(endY - start[1]) / 2
  if (rx < 0.25 || ry < 0.25) return []
  const points: AnnotationPoint[] = []
  const segments = 72
  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2
    points.push([cx + Math.cos(theta) * rx, cy + Math.sin(theta) * ry])
  }
  return points
}

function makeShapePoints(
  tool: AnnotationTool,
  start: AnnotationPoint,
  end: AnnotationPoint,
  shiftKey: boolean,
): AnnotationPoint[] {
  if (tool === 'rectangle') return makeRectanglePoints(start, end, shiftKey)
  if (tool === 'ellipse') return makeEllipsePoints(start, end, shiftKey)
  return []
}

function makeRectanglePointsFromDraggedCorner(
  current: AnnotationPoint[],
  draggedIndex: number,
  dragged: AnnotationPoint,
  constrainSquare: boolean,
): AnnotationPoint[] {
  if (current.length < 4) return []
  const oppositeIndex = (draggedIndex + 2) % 4
  const opposite = current[oppositeIndex]
  const base = makeRectanglePoints(opposite, dragged, constrainSquare)
  if (base.length < 4) return []
  const next: AnnotationPoint[] = new Array(4) as AnnotationPoint[]
  for (let i = 0; i < 4; i++) {
    next[(oppositeIndex + i) % 4] = base[i]
  }
  return next
}

function editableAnnotationTool(
  annotation: ImageAnnotation | null | undefined,
): AnnotationTool | null {
  if (!annotation) return null
  const tool = annotation.tool ?? 'freehand'
  return tool === 'freehand' || tool === 'polygon' || tool === 'rectangle'
    ? tool
    : null
}

function panViewStateByScreenDelta(
  viewState: ViewerViewState,
  dx: number,
  dy: number,
): ViewerViewState {
  const target = viewState?.target
  if (!Array.isArray(target)) return viewState
  const scale = Math.pow(2, viewState?.zoom ?? 0)
  const rotation =
    (viewState.rotationOrbit ?? 0) * DEGREES_TO_RADIANS
  const cos = Math.cos(rotation)
  const sin = Math.sin(rotation)
  // Right-button panning bypasses deck.gl's controller while annotating.
  // Rotate the screen-space drag back into image coordinates so it follows
  // the cursor at 90/180/270 degrees just like normal left-button panning.
  const imageDx = cos * dx + sin * dy
  const imageDy = -sin * dx + cos * dy
  return {
    ...viewState,
    target: [
      (target[0] ?? 0) - imageDx / scale,
      (target[1] ?? 0) - imageDy / scale,
      target[2] ?? 0,
    ],
  }
}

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
    return new RotatableOrthographicView({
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

export function useViewerInteraction(args: {
  height: number
  width: number
  initialViewState: ViewerViewState
  viewState: ViewerViewState | null
  loader: unknown[] | null
  annotationTool: ActiveAnnotationTool | null
  annotations: ImageAnnotation[]
  selectedAnnotationId: string | null
  segmentation: LoadedSegmentation | null
  segmentationMode: SegmentationMode
  segmentationVisible: boolean
  smartSegmentationBusy: boolean
  onViewStateChange?: (args: { viewState: object }) => void
  onPickFeature?: (picked: {
    source: 'cell' | 'nucleus'
    cellIndex: number
    nucleusIndex: number | null
    properties: SegmentationProperties
  } | null) => void
  onCreateAnnotation?: (
    points: AnnotationPoint[],
    tool: AnnotationTool,
  ) => void
  onSmartSegment?: (prompt: SmartSegmentationPrompt) => void
  onUpdateAnnotationPoints?: (
    id: string,
    points: AnnotationPoint[],
  ) => void
  onCommitAnnotationEdit?: (previous: ImageAnnotation) => void
  onSelectAnnotation?: (id: string | null) => void
}) {
  const {
    annotationTool,
    annotations,
    height,
    initialViewState,
    loader,
    onCommitAnnotationEdit,
    onCreateAnnotation,
    onPickFeature,
    onSelectAnnotation,
    onSmartSegment,
    onUpdateAnnotationPoints,
    onViewStateChange,
    segmentation,
    segmentationMode,
    segmentationVisible,
    selectedAnnotationId,
    smartSegmentationBusy,
    viewState,
    width,
  } = args
  const annotationMode = annotationTool !== null
  const [isInteracting, setIsInteracting] = useState(false)
  const [draftPoints, setDraftPoints] = useState<AnnotationPoint[]>([])
  const [cursorPosition, setCursorPosition] =
    useState<AnnotationPoint | null>(null)
  const [hoveringVertexHandle, setHoveringVertexHandle] = useState(false)
  const [rightButtonPanning, setRightButtonPanning] = useState(false)
  const settleTimer = useRef<number | null>(null)
  const initialViewStateRef = useRef(true)
  const draftRef = useRef<AnnotationPoint[]>([])
  const draftStartRef = useRef<AnnotationPoint | null>(null)
  const drawingRef = useRef(false)
  const manualPanRef = useRef<ManualPanState | null>(null)
  const editingHandleRef = useRef<{
    annotationId: string
    index: number
    tool: AnnotationTool
    previous: ImageAnnotation
  } | null>(null)

  // Expensive polygon overlays fall back to centroid dots until viewport
  // movement has settled.
  const startSettle = useCallback(() => {
    setIsInteracting(true)
    if (settleTimer.current !== null) {
      window.clearTimeout(settleTimer.current)
    }
    settleTimer.current = window.setTimeout(() => {
      setIsInteracting(false)
      settleTimer.current = null
    }, INTERACTION_SETTLE_MS)
  }, [])

  useEffect(() => {
    return () => {
      if (settleTimer.current !== null) {
        window.clearTimeout(settleTimer.current)
      }
    }
  }, [])

  const handleViewStateChange = useCallback(
    (next: { viewState: object }) => {
      startSettle()
      onViewStateChange?.({
        viewState: normalizeOrthoViewState(next.viewState),
      })
    },
    [onViewStateChange, startSettle],
  )

  useEffect(() => {
    if (initialViewStateRef.current) {
      initialViewStateRef.current = false
      return
    }
    startSettle()
  }, [startSettle, viewState])

  useEffect(() => {
    if (!annotationMode || !loader) {
      drawingRef.current = false
      draftStartRef.current = null
      draftRef.current = []
      setDraftPoints([])
    }
  }, [annotationMode, loader])

  useEffect(() => {
    if (!rightButtonPanning) return
    const stopRightButtonPanning = () => {
      manualPanRef.current = null
      setRightButtonPanning(false)
    }
    window.addEventListener('pointerup', stopRightButtonPanning)
    window.addEventListener('mouseup', stopRightButtonPanning)
    window.addEventListener('blur', stopRightButtonPanning)
    return () => {
      window.removeEventListener('pointerup', stopRightButtonPanning)
      window.removeEventListener('mouseup', stopRightButtonPanning)
      window.removeEventListener('blur', stopRightButtonPanning)
    }
  }, [rightButtonPanning])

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

  const handleAnnotationDragStart = useCallback(
    (
      info: { coordinate?: number[] | null },
      event: DeckInteractionEvent,
    ) => {
      if (isRightButtonEvent(event.srcEvent)) return
      if (
        editingHandleRef.current ||
        !annotationTool ||
        annotationTool === 'polygon' ||
        !loader
      ) {
        return
      }
      if (annotationTool === 'smart' && smartSegmentationBusy) return
      const point = validPoint(info.coordinate)
      if (!point) return
      event.srcEvent?.preventDefault()
      drawingRef.current = true
      draftStartRef.current = point
      draftRef.current =
        annotationTool === 'freehand' || annotationTool === 'smart'
          ? [point]
          : []
      setDraftPoints(draftRef.current)
    },
    [annotationTool, loader, smartSegmentationBusy],
  )

  const handleAnnotationDrag = useCallback(
    (
      info: { coordinate?: number[] | null },
      event: DeckInteractionEvent,
    ) => {
      if (isRightButtonEvent(event.srcEvent)) return
      if (
        !drawingRef.current ||
        !annotationTool ||
        annotationTool === 'polygon'
      ) {
        return
      }
      event.srcEvent?.preventDefault()
      if (annotationTool === 'freehand') {
        appendDraftPoint(info.coordinate)
        return
      }
      const start = draftStartRef.current
      const end = validPoint(info.coordinate)
      if (!start || !end) return
      const shiftKey = !!(
        event.srcEvent &&
        'shiftKey' in event.srcEvent &&
        event.srcEvent.shiftKey
      )
      const next =
        annotationTool === 'smart'
          ? makeRectanglePoints(start, end, shiftKey)
          : makeShapePoints(annotationTool, start, end, shiftKey)
      draftRef.current = next
      setDraftPoints(next)
    },
    [annotationTool, appendDraftPoint],
  )

  const handleAnnotationDragEnd = useCallback(
    (
      info: { coordinate?: number[] | null },
      event: DeckInteractionEvent,
    ) => {
      if (isRightButtonEvent(event.srcEvent) && !drawingRef.current) return
      if (!drawingRef.current) return
      event.srcEvent?.preventDefault()
      if (annotationTool === 'freehand') {
        appendDraftPoint(info.coordinate)
      } else if (
        annotationTool &&
        annotationTool !== 'polygon'
      ) {
        const start = draftStartRef.current
        const end = validPoint(info.coordinate)
        if (start && end) {
          const shiftKey = !!(
            event.srcEvent &&
            'shiftKey' in event.srcEvent &&
            event.srcEvent.shiftKey
          )
          const next =
            annotationTool === 'smart'
              ? makeRectanglePoints(start, end, shiftKey)
              : makeShapePoints(annotationTool, start, end, shiftKey)
          draftRef.current = next
          setDraftPoints(next)
        }
      }
      drawingRef.current = false
      draftStartRef.current = null
      const completed = draftRef.current
      draftRef.current = []
      setDraftPoints([])
      if (completed.length >= 3 && annotationTool === 'smart') {
        const xs = completed.map((point) => point[0])
        const ys = completed.map((point) => point[1])
        const box = {
          minX: Math.min(...xs),
          minY: Math.min(...ys),
          maxX: Math.max(...xs),
          maxY: Math.max(...ys),
        }
        onSmartSegment?.({
          point: [
            (box.minX + box.maxX) / 2,
            (box.minY + box.maxY) / 2,
          ],
          box,
        })
      } else if (
        completed.length >= 3 &&
        annotationTool &&
        annotationTool !== 'smart'
      ) {
        onCreateAnnotation?.(completed, annotationTool)
      }
    },
    [annotationTool, appendDraftPoint, onCreateAnnotation, onSmartSegment],
  )

  const finishPolygonDraft = useCallback(() => {
    if (draftRef.current.length < 3) return
    const completed = draftRef.current
    draftRef.current = []
    setDraftPoints([])
    onCreateAnnotation?.(completed, 'polygon')
  }, [onCreateAnnotation])

  useEffect(() => {
    if (annotationTool !== 'polygon') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Enter') {
        if (draftRef.current.length >= 3) {
          event.preventDefault()
          finishPolygonDraft()
        }
      } else if (event.key === 'Escape' && draftRef.current.length > 0) {
        event.preventDefault()
        draftRef.current = []
        setDraftPoints([])
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [annotationTool, finishPolygonDraft])

  const selectedEditableAnnotation = useMemo(() => {
    if (!selectedAnnotationId) return null
    const annotation = annotations.find(
      (candidate) => candidate.id === selectedAnnotationId,
    )
    return editableAnnotationTool(annotation) ? annotation : null
  }, [annotations, selectedAnnotationId])

  const vertexHandles = useMemo<AnnotationVertexHandle[]>(() => {
    const tool = editableAnnotationTool(selectedEditableAnnotation)
    if (!selectedEditableAnnotation || !tool) return []
    const handles: AnnotationVertexHandle[] =
      selectedEditableAnnotation.points.map((position, index) => ({
        annotationId: selectedEditableAnnotation.id,
        index,
        position,
        color: selectedEditableAnnotation.color,
        tool,
        kind: 'vertex',
      }))
    if (tool === 'freehand' || tool === 'polygon') {
      for (
        let index = 0;
        index < selectedEditableAnnotation.points.length;
        index++
      ) {
        const current = selectedEditableAnnotation.points[index]
        const next =
          selectedEditableAnnotation.points[
            (index + 1) % selectedEditableAnnotation.points.length
          ]
        handles.push({
          annotationId: selectedEditableAnnotation.id,
          index: index + 1,
          position: [
            (current[0] + next[0]) / 2,
            (current[1] + next[1]) / 2,
          ],
          color: selectedEditableAnnotation.color,
          tool,
          kind: 'insert',
        })
      }
    }
    return handles
  }, [selectedEditableAnnotation])

  useEffect(() => {
    if (vertexHandles.length === 0 && hoveringVertexHandle) {
      setHoveringVertexHandle(false)
    }
  }, [hoveringVertexHandle, vertexHandles.length])

  const updateDraggedHandle = useCallback(
    (
      handle: AnnotationVertexHandle,
      coordinate?: number[] | null,
      srcEvent?: Event,
    ) => {
      const point = validPoint(coordinate)
      if (!point) return
      const annotation = annotations.find(
        (candidate) => candidate.id === handle.annotationId,
      )
      if (!annotation) return
      if (handle.kind === 'insert') {
        const insertAt = Math.min(
          Math.max(handle.index, 0),
          annotation.points.length,
        )
        onUpdateAnnotationPoints?.(handle.annotationId, [
          ...annotation.points.slice(0, insertAt),
          point,
          ...annotation.points.slice(insertAt),
        ])
        return
      }
      const next =
        handle.tool === 'rectangle'
          ? makeRectanglePointsFromDraggedCorner(
              annotation.points,
              handle.index,
              point,
              !!(
                srcEvent &&
                'shiftKey' in srcEvent &&
                srcEvent.shiftKey
              ),
            )
          : annotation.points.map((existing, index) =>
              index === handle.index
                ? point
                : ([existing[0], existing[1]] as AnnotationPoint),
            )
      if (next.length >= 3) {
        onUpdateAnnotationPoints?.(handle.annotationId, next)
      }
    },
    [annotations, onUpdateAnnotationPoints],
  )

  const handleVertexDragStart = useCallback(
    (info: AnnotationVertexInfo, event: DeckInteractionEvent) => {
      const handle = info.object
      if (!handle || isRightButtonEvent(event.srcEvent)) return false
      if (
        handle.kind === 'vertex' &&
        (handle.tool === 'freehand' || handle.tool === 'polygon') &&
        event.srcEvent &&
        'altKey' in event.srcEvent &&
        event.srcEvent.altKey
      ) {
        return false
      }
      const annotation = annotations.find(
        (candidate) => candidate.id === handle.annotationId,
      )
      if (!annotation) return false
      event.srcEvent?.preventDefault()
      event.srcEvent?.stopPropagation()
      setHoveringVertexHandle(true)
      editingHandleRef.current = {
        annotationId: handle.annotationId,
        index: handle.index,
        tool: handle.tool,
        previous: {
          ...annotation,
          points: annotation.points.map(
            (point) => [point[0], point[1]] as AnnotationPoint,
          ),
        },
      }
      updateDraggedHandle(
        handle,
        info.coordinate ?? handle.position,
        event.srcEvent,
      )
      return true
    },
    [annotations, updateDraggedHandle],
  )

  const handleVertexDrag = useCallback(
    (info: AnnotationVertexInfo, event: DeckInteractionEvent) => {
      const handle = info.object
      if (
        !handle ||
        !editingHandleRef.current ||
        isRightButtonEvent(event.srcEvent)
      ) {
        return false
      }
      event.srcEvent?.preventDefault()
      event.srcEvent?.stopPropagation()
      const edit = editingHandleRef.current
      updateDraggedHandle(
        handle.kind === 'insert'
          ? { ...handle, kind: 'vertex', index: edit.index }
          : handle,
        info.coordinate,
        event.srcEvent,
      )
      return true
    },
    [updateDraggedHandle],
  )

  const handleVertexDragEnd = useCallback(
    (_info: AnnotationVertexInfo, event: DeckInteractionEvent) => {
      const edit = editingHandleRef.current
      if (!edit) return false
      event.srcEvent?.preventDefault()
      event.srcEvent?.stopPropagation()
      editingHandleRef.current = null
      setHoveringVertexHandle(false)
      onCommitAnnotationEdit?.(edit.previous)
      return true
    },
    [onCommitAnnotationEdit],
  )

  const handleVertexClick = useCallback(
    (info: AnnotationVertexInfo, event: DeckInteractionEvent) => {
      const handle = info.object
      if (!handle || isRightButtonEvent(event.srcEvent)) return false
      const annotation = annotations.find(
        (candidate) => candidate.id === handle.annotationId,
      )
      if (!annotation) return false
      const srcEvent = event.srcEvent
      const altKey = !!(
        srcEvent &&
        'altKey' in srcEvent &&
        srcEvent.altKey
      )
      if (handle.kind === 'vertex') {
        if (
          !altKey ||
          (handle.tool !== 'freehand' && handle.tool !== 'polygon') ||
          annotation.points.length <= 3
        ) {
          return false
        }
        event.srcEvent?.preventDefault()
        event.srcEvent?.stopPropagation()
        onUpdateAnnotationPoints?.(
          handle.annotationId,
          annotation.points.filter(
            (_point, index) => index !== handle.index,
          ),
        )
        onCommitAnnotationEdit?.({
          ...annotation,
          points: annotation.points.map(
            (point) => [point[0], point[1]] as AnnotationPoint,
          ),
        })
        return true
      }
      const point = validPoint(info.coordinate) ?? handle.position
      const insertAt = Math.min(
        Math.max(handle.index, 0),
        annotation.points.length,
      )
      event.srcEvent?.preventDefault()
      event.srcEvent?.stopPropagation()
      onUpdateAnnotationPoints?.(handle.annotationId, [
        ...annotation.points.slice(0, insertAt),
        point,
        ...annotation.points.slice(insertAt),
      ])
      onCommitAnnotationEdit?.({
        ...annotation,
        points: annotation.points.map(
          (existing) => [existing[0], existing[1]] as AnnotationPoint,
        ),
      })
      return true
    },
    [annotations, onCommitAnnotationEdit, onUpdateAnnotationPoints],
  )

  const panBlockedByVertexHandles =
    vertexHandles.length > 0 || hoveringVertexHandle
  const detailView = useMemo(
    () =>
      new AnnotatableDetailView({
        id: DETAIL_VIEW_ID,
        height,
        width,
        annotationMode: annotationMode || panBlockedByVertexHandles,
      }),
    [annotationMode, height, panBlockedByVertexHandles, width],
  )

  const onDeckClick = useMemo(() => {
    if (annotationTool === 'smart') {
      return (
        info: { coordinate?: number[] | null },
        event?: { srcEvent?: MouseEvent },
      ) => {
        if (
          isRightButtonEvent(event?.srcEvent) ||
          smartSegmentationBusy
        ) {
          return
        }
        const point = validPoint(info.coordinate)
        if (!point || !loader) return
        event?.srcEvent?.preventDefault()
        onSmartSegment?.({ point })
      }
    }
    if (annotationTool === 'polygon') {
      return (
        info: { coordinate?: number[] | null },
        event?: { srcEvent?: MouseEvent },
      ) => {
        if (isRightButtonEvent(event?.srcEvent)) return
        const point = validPoint(info.coordinate)
        if (!point || !loader) return
        event?.srcEvent?.preventDefault()
        const previous = draftRef.current[draftRef.current.length - 1]
        const next =
          previous &&
          Math.hypot(
            point[0] - previous[0],
            point[1] - previous[1],
          ) < 0.5
            ? draftRef.current
            : [...draftRef.current, point]
        if ((event?.srcEvent?.detail ?? 1) >= 2) {
          if (next.length >= 3) {
            draftRef.current = next
            finishPolygonDraft()
          }
          return
        }
        draftRef.current = next
        setDraftPoints(next)
      }
    }
    if (annotationTool) return undefined
    const hasSelectableAnnotations =
      annotations.length > 0 && !!onSelectAnnotation
    const hasSelectableSegmentation =
      !!segmentation && !!onPickFeature && segmentationVisible
    if (!hasSelectableAnnotations && !hasSelectableSegmentation) {
      return undefined
    }
    return (
      info: { coordinate?: number[] | null },
      event?: { srcEvent?: MouseEvent },
    ) => {
      if (isRightButtonEvent(event?.srcEvent)) return
      const coordinate = info.coordinate
      if (!coordinate) return
      const [x, y] = coordinate
      if (hasSelectableAnnotations && onSelectAnnotation) {
        for (let index = annotations.length - 1; index >= 0; index--) {
          const annotation = annotations[index]
          if (isPointInAnnotationPolygon(x, y, annotation.points)) {
            onSelectAnnotation(annotation.id)
            onPickFeature?.(null)
            return
          }
        }
        if (selectedAnnotationId) onSelectAnnotation(null)
      }
      if (!segmentation || !onPickFeature || !segmentationVisible) return
      if (
        segmentationMode !== 'cell' &&
        segmentation.nucleusBinary &&
        segmentation.nucleusHitIndex &&
        segmentation.nucleusToCellIdx
      ) {
        const nucleusIndex = hitTestPolygon(
          x,
          y,
          segmentation.nucleusBinary,
          segmentation.nucleusHitIndex,
        )
        if (nucleusIndex >= 0) {
          const properties =
            (segmentation.nucleusBinary.polygons?.properties?.[
              nucleusIndex
            ] ?? {}) as SegmentationProperties
          onPickFeature({
            source: 'nucleus',
            cellIndex: segmentation.nucleusToCellIdx[nucleusIndex],
            nucleusIndex,
            properties,
          })
          return
        }
      }
      if (segmentationMode !== 'nucleus') {
        const cellIndex = hitTestPolygon(
          x,
          y,
          segmentation.cellBinary,
          segmentation.cellHitIndex,
        )
        if (cellIndex >= 0) {
          const properties =
            (segmentation.cellBinary.polygons?.properties?.[cellIndex] ??
              {}) as SegmentationProperties
          const nucleusIndex = segmentation.cellToNucleusIdx
            ? segmentation.cellToNucleusIdx[cellIndex]
            : -1
          onPickFeature({
            source: 'cell',
            cellIndex,
            nucleusIndex: nucleusIndex >= 0 ? nucleusIndex : null,
            properties,
          })
          return
        }
      }
      onPickFeature(null)
    }
  }, [
    annotationTool,
    annotations,
    finishPolygonDraft,
    loader,
    onPickFeature,
    onSelectAnnotation,
    onSmartSegment,
    segmentation,
    segmentationMode,
    segmentationVisible,
    selectedAnnotationId,
    smartSegmentationBusy,
  ])

  const effectiveViewState =
    viewState ?? initialViewState ?? BLANK_VIEW_STATE
  const beginManualPan = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 2) return
      event.preventDefault()
      event.stopPropagation()
      event.currentTarget.setPointerCapture(event.pointerId)
      setRightButtonPanning(true)
      manualPanRef.current = {
        pointerId: event.pointerId,
        screenX: event.clientX,
        screenY: event.clientY,
        viewState: effectiveViewState,
      }
    },
    [effectiveViewState],
  )
  const updateManualPan = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const pan = manualPanRef.current
      if (!pan || pan.pointerId !== event.pointerId) return
      event.preventDefault()
      event.stopPropagation()
      handleViewStateChange({
        viewState: panViewStateByScreenDelta(
          pan.viewState,
          event.clientX - pan.screenX,
          event.clientY - pan.screenY,
        ),
      })
    },
    [handleViewStateChange],
  )
  const endManualPan = useCallback(
    (event?: ReactPointerEvent<HTMLDivElement>) => {
      if (event && manualPanRef.current?.pointerId !== event.pointerId) return
      event?.preventDefault()
      event?.stopPropagation()
      manualPanRef.current = null
      setRightButtonPanning(false)
    },
    [],
  )

  return {
    annotationMode,
    beginManualPan,
    clearCursorPosition: () => setCursorPosition(null),
    cursorPosition,
    detailView,
    draftPoints,
    effectiveViewState,
    endManualPan,
    handleAnnotationDrag,
    handleAnnotationDragEnd,
    handleAnnotationDragStart,
    handleDeckHover: (info: { coordinate?: number[] | null }) => {
      setCursorPosition(validPoint(info.coordinate))
    },
    handleVertexClick,
    handleVertexDrag,
    handleVertexDragEnd,
    handleVertexDragStart,
    handleViewStateChange,
    isInteracting,
    onDeckClick,
    panBlockedByVertexHandles,
    rightButtonPanning,
    setHoveringVertexHandle,
    updateManualPan,
    vertexHandles,
  }
}
