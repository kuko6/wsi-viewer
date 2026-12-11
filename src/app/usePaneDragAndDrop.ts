import {
  useCallback,
  useEffect,
  useState,
  type DragEvent,
} from 'react'
import type { PaneDropZone } from '../types'

// A drag carries one tab: the pane of the image being moved.
const PANE_DRAG_MIME = 'application/x-pane-id'

export function isTabDrag(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(PANE_DRAG_MIME)
}

// Readable on drop only; during dragover browsers expose just the type.
export function draggedTabId(event: DragEvent): string | null {
  return event.dataTransfer.getData(PANE_DRAG_MIME) || null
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

export function usePaneDragAndDrop({
  tabCount,
  acceptsTabs,
  onPaneDrop: movePane,
}: {
  // Tabs in this split. Its own tab can go to one of its edges (a new split)
  // only when another tab stays behind; its center is never a target.
  tabCount: number
  // False in a floating window, which holds one image: a tab dragged over
  // it shows no drop zones and cannot be dropped.
  acceptsTabs: boolean
  onPaneDrop: (sourceId: string, zone: PaneDropZone) => void
}) {
  const [dropZone, setDropZone] = useState<PaneDropZone | null>(null)
  // The tab of this split being dragged, if any.
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null)
  const isDragSource = draggingTabId !== null

  const clearDropTarget = useCallback(() => setDropZone(null), [])
  const clearDragState = useCallback(() => {
    document.documentElement.classList.remove('app-pane-dragging')
    setDropZone(null)
    setDraggingTabId(null)
  }, [])

  useEffect(() => {
    // Native drags can finish outside the pane (or outside the window), so a
    // pane-local dragleave is not sufficient to retire the preview reliably.
    window.addEventListener('dragend', clearDragState)
    window.addEventListener('drop', clearDragState)
    return () => {
      window.removeEventListener('dragend', clearDragState)
      window.removeEventListener('drop', clearDragState)
      document.documentElement.classList.remove('app-pane-dragging')
    }
  }, [clearDragState])

  const onPaneDragOver = useCallback(
    (event: DragEvent): boolean => {
      if (!isTabDrag(event)) return false
      // Handled, but not accepted: without preventDefault the drop is
      // refused and the cursor says so.
      if (!acceptsTabs) return true
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      const zone = dropZoneAt(event)
      if (isDragSource && (tabCount < 2 || zone === 'center')) {
        clearDropTarget()
      } else {
        setDropZone(zone)
      }
      return true
    },
    [acceptsTabs, clearDropTarget, isDragSource, tabCount],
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
      const sourceId = draggedTabId(event)
      if (!sourceId) return false
      if (!acceptsTabs) return true
      event.preventDefault()
      const zone = dropZoneAt(event)
      clearDropTarget()
      // The workspace checks whether the tab may land here.
      movePane(sourceId, zone)
      return true
    },
    [acceptsTabs, clearDropTarget, movePane],
  )

  const onTabDragStart = useCallback(
    (event: DragEvent, tabId: string) => {
      event.dataTransfer.setData(PANE_DRAG_MIME, tabId)
      event.dataTransfer.effectAllowed = 'move'
      // An open inspector would otherwise cover part of the right-hand drop
      // zone while a native drag is in progress.
      document.documentElement.classList.add('app-pane-dragging')
      setDraggingTabId(tabId)
    },
    [],
  )

  const onTabDragEnd = useCallback(() => {
    clearDragState()
  }, [clearDragState])

  return {
    dropZone,
    draggingTabId,
    clearDropTarget,
    onTabDragEnd,
    onTabDragStart,
    onPaneDragLeave,
    onPaneDragOver,
    onPaneDrop,
  }
}
