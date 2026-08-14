import {
  useCallback,
  useEffect,
  useState,
  type DragEvent,
} from 'react'
import type { PaneDropZone } from '../types'

const PANE_DRAG_MIME = 'application/x-pane-id'

function isPaneDrag(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(PANE_DRAG_MIME)
}

function dropZoneAt(event: DragEvent): PaneDropZone {
  const rect = event.currentTarget.getBoundingClientRect()
  const x = (event.clientX - rect.left) / rect.width
  const y = (event.clientY - rect.top) / rect.height
  if (x >= 0.25 && x <= 0.75 && y >= 0.25 && y <= 0.75) {
    return 'center'
  }

  const distances: Array<[Exclude<PaneDropZone, 'center'>, number]> = [
    ['left', x],
    ['right', 1 - x],
    ['top', y],
    ['bottom', 1 - y],
  ]
  distances.sort((a, b) => a[1] - b[1])
  return distances[0][0]
}

export function useMinimalPaneDragAndDrop({
  paneId,
  onPaneDrop: movePane,
}: {
  paneId: string
  onPaneDrop: (sourceId: string, zone: PaneDropZone) => void
}) {
  const [dropZone, setDropZone] = useState<PaneDropZone | null>(null)
  const [isDragSource, setIsDragSource] = useState(false)

  const clearDropTarget = useCallback(() => setDropZone(null), [])
  const clearDragState = useCallback(() => {
    document.documentElement.classList.remove('minimal-pane-dragging')
    setDropZone(null)
    setIsDragSource(false)
  }, [])

  useEffect(() => {
    // Native drags can finish outside the pane (or outside the window), so a
    // pane-local dragleave is not sufficient to retire the preview reliably.
    window.addEventListener('dragend', clearDragState)
    window.addEventListener('drop', clearDragState)
    return () => {
      window.removeEventListener('dragend', clearDragState)
      window.removeEventListener('drop', clearDragState)
      document.documentElement.classList.remove('minimal-pane-dragging')
    }
  }, [clearDragState])

  const onPaneDragOver = useCallback(
    (event: DragEvent): boolean => {
      if (!isPaneDrag(event)) return false
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      if (isDragSource) {
        clearDropTarget()
      } else {
        setDropZone(dropZoneAt(event))
      }
      return true
    },
    [clearDropTarget, isDragSource],
  )

  const onPaneDragLeave = useCallback(
    (event: DragEvent) => {
      if (
        event.relatedTarget instanceof Node &&
        event.currentTarget.contains(event.relatedTarget)
      ) {
        return
      }
      clearDropTarget()
    },
    [clearDropTarget],
  )

  const onPaneDrop = useCallback(
    (event: DragEvent): boolean => {
      const sourceId = event.dataTransfer.getData(PANE_DRAG_MIME)
      if (!sourceId) return false
      event.preventDefault()
      const zone = dropZoneAt(event)
      clearDropTarget()
      if (sourceId !== paneId) movePane(sourceId, zone)
      return true
    },
    [clearDropTarget, movePane, paneId],
  )

  const onLabelDragStart = useCallback(
    (event: DragEvent) => {
      event.dataTransfer.setData(PANE_DRAG_MIME, paneId)
      event.dataTransfer.effectAllowed = 'move'
      // The fixed dock would otherwise cover part of the right-hand drop zone
      // while a native drag is in progress.
      document.documentElement.classList.add('minimal-pane-dragging')
      setIsDragSource(true)
    },
    [paneId],
  )

  const onLabelDragEnd = useCallback(() => {
    clearDragState()
  }, [clearDragState])

  return {
    dropZone,
    isDragSource,
    onLabelDragEnd,
    onLabelDragStart,
    onPaneDragLeave,
    onPaneDragOver,
    onPaneDrop,
  }
}
