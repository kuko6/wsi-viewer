import { useCallback, useEffect, useState, type DragEvent } from 'react'
import type { PaneDropZone } from '../types'
import {
  decodeImageDirectoryDragPayload,
  IMAGE_DIRECTORY_ENTRY_DRAG_MIME,
  type ImageDirectoryDragPayload,
} from '../lib/imageDirectory'

const PANE_DRAG_MIME = 'application/x-pane-id'

type UsePaneDragAndDropArgs = {
  paneId: string
  hasImage: boolean
  onLoadFiles: (files: File[], zone: PaneDropZone) => void
  onLoadImageDirectoryEntry: (
    payload: ImageDirectoryDragPayload,
    zone: PaneDropZone,
  ) => void
  onPaneDrop: (sourceId: string, zone: PaneDropZone) => void
}

function isPaneDrag(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(PANE_DRAG_MIME)
}

function isImageDirectoryEntryDrag(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(
    IMAGE_DIRECTORY_ENTRY_DRAG_MIME,
  )
}

function isOverlayFile(file: File): boolean {
  const name = file.name.toLowerCase()
  return name.endsWith('.geojson') || name.endsWith('.json')
}

function isOverlayMime(type: string): boolean {
  const lower = type.toLowerCase()
  return lower === 'application/json' ||
    lower === 'application/geo+json' ||
    lower === 'application/vnd.geo+json'
}

function isOverlayOnlyFileDrop(event: DragEvent): boolean {
  const files = Array.from(event.dataTransfer.files ?? [])
  if (files.length > 0) return files.every(isOverlayFile)

  const fileItems = Array.from(event.dataTransfer.items ?? []).filter(
    (item) => item.kind === 'file',
  )
  if (fileItems.length === 0) return false

  return fileItems.every((item) => {
    const file = item.getAsFile()
    if (file && file.name) return isOverlayFile(file)
    return isOverlayMime(item.type)
  })
}

function dropZoneAt(event: DragEvent): PaneDropZone {
  const rect = event.currentTarget.getBoundingClientRect()
  const x = (event.clientX - rect.left) / rect.width
  const y = (event.clientY - rect.top) / rect.height
  if (x >= 0.25 && x <= 0.75 && y >= 0.25 && y <= 0.75) return 'center'

  const distances: [PaneDropZone, number][] = [
    ['left', x],
    ['right', 1 - x],
    ['top', y],
    ['bottom', 1 - y],
  ]
  distances.sort((a, b) => a[1] - b[1])
  return distances[0][0]
}

export function usePaneDragAndDrop({
  paneId,
  hasImage,
  onLoadFiles,
  onLoadImageDirectoryEntry,
  onPaneDrop,
}: UsePaneDragAndDropArgs) {
  const [dragOver, setDragOver] = useState(false)
  const [dropZone, setDropZone] = useState<PaneDropZone | null>(null)
  const [isDragSource, setIsDragSource] = useState(false)

  const clearDropState = useCallback(() => {
    setDragOver(false)
    setDropZone(null)
  }, [])

  const resolveDropZone = useCallback(
    (event: DragEvent): PaneDropZone =>
      // An empty pane is already the destination; edge docking would create a
      // sibling while needlessly leaving the original pane empty. Overlay-only
      // files also apply to the target image rather than creating panes.
      hasImage && !isOverlayOnlyFileDrop(event) ? dropZoneAt(event) : 'center',
    [hasImage],
  )

  useEffect(() => {
    window.addEventListener('dragend', clearDropState)
    window.addEventListener('drop', clearDropState)
    return () => {
      window.removeEventListener('dragend', clearDropState)
      window.removeEventListener('drop', clearDropState)
    }
  }, [clearDropState])

  const onDragOver = useCallback((event: DragEvent) => {
    event.preventDefault()
    const paneDrag = isPaneDrag(event)
    const directoryEntryDrag = isImageDirectoryEntryDrag(event)
    event.dataTransfer.dropEffect = paneDrag ? 'move' : 'copy'
    if (paneDrag && isDragSource) {
      clearDropState()
      return
    }
    setDragOver(!paneDrag || directoryEntryDrag)
    setDropZone(resolveDropZone(event))
  }, [clearDropState, isDragSource, resolveDropZone])

  const onDragLeave = useCallback((event: DragEvent) => {
    // Ignore spurious leave events when transitioning to a child element.
    if (event.currentTarget.contains(event.relatedTarget as Node)) return
    clearDropState()
  }, [clearDropState])

  const onDrop = useCallback((event: DragEvent) => {
    event.preventDefault()
    const zone = resolveDropZone(event)
    clearDropState()
    const sourceId = event.dataTransfer.getData(PANE_DRAG_MIME)
    if (sourceId) {
      if (sourceId !== paneId) onPaneDrop(sourceId, zone)
      return
    }
    const directoryEntryPayload = decodeImageDirectoryDragPayload(
      event.dataTransfer.getData(IMAGE_DIRECTORY_ENTRY_DRAG_MIME),
    )
    if (directoryEntryPayload) {
      onLoadImageDirectoryEntry(directoryEntryPayload, zone)
      return
    }
    const files = Array.from(event.dataTransfer.files ?? [])
    if (files.length > 0) onLoadFiles(files, zone)
  }, [
    clearDropState,
    onLoadFiles,
    onLoadImageDirectoryEntry,
    onPaneDrop,
    paneId,
    resolveDropZone,
  ])

  const onLabelDragStart = useCallback((event: DragEvent) => {
    event.dataTransfer.setData(PANE_DRAG_MIME, paneId)
    event.dataTransfer.effectAllowed = 'move'
    setIsDragSource(true)
  }, [paneId])

  const onLabelDragEnd = useCallback(() => {
    setIsDragSource(false)
    clearDropState()
  }, [clearDropState])

  return {
    dragOver,
    dropZone,
    isDragSource,
    onDragLeave,
    onDragOver,
    onDrop,
    onLabelDragEnd,
    onLabelDragStart,
  }
}
