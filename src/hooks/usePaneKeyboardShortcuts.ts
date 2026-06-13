import { useEffect, useLayoutEffect, useRef } from 'react'
import type { ActiveAnnotationTool, AnnotationTool } from '../types'

const ANNOTATION_TOOLS: AnnotationTool[] = [
  'freehand',
  'rectangle',
  'polygon',
  'ellipse',
]

const SHIFTED_TOOL_SHORTCUTS: Record<string, ActiveAnnotationTool> = {
  f: 'freehand',
  r: 'rectangle',
  p: 'polygon',
  e: 'ellipse',
  s: 'smart',
}

type PaneKeyboardShortcutActions = {
  clearAnnotationSelection: () => void
  copyAnnotationsToPanes: () => void
  deleteAnnotation: (annotationId: string) => void
  openCopyPaneAnnotations: () => void
  openCopySelectedAnnotation: () => void
  setAnnotationTool: (tool: ActiveAnnotationTool | null) => void
  undoAnnotationAction: () => void
}

type UsePaneKeyboardShortcutsArgs = {
  isActive: boolean
  hasImage: boolean
  hasOpenCopyDialog: boolean
  annotationTool: ActiveAnnotationTool | null
  selectedAnnotationId: string | null
  hasPickedSegmentation: boolean
  hasAnnotations: boolean
  hasChannels: boolean
  hasVisibleChannels: boolean
  canCopyAnnotationsToPanes: boolean
  actions: PaneKeyboardShortcutActions
}

function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName.toLowerCase()
  return (
    target.isContentEditable ||
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select'
  )
}

export function usePaneKeyboardShortcuts({
  isActive,
  hasImage,
  hasOpenCopyDialog,
  annotationTool,
  selectedAnnotationId,
  hasPickedSegmentation,
  hasAnnotations,
  hasChannels,
  hasVisibleChannels,
  canCopyAnnotationsToPanes,
  actions,
}: UsePaneKeyboardShortcutsArgs) {
  const currentRef = useRef({
    actions,
    annotationTool,
    canCopyAnnotationsToPanes,
    hasChannels,
    hasImage,
    hasOpenCopyDialog,
    hasPickedSegmentation,
    hasAnnotations,
    hasVisibleChannels,
    isActive,
    selectedAnnotationId,
  })

  useLayoutEffect(() => {
    currentRef.current = {
      actions,
      annotationTool,
      canCopyAnnotationsToPanes,
      hasChannels,
      hasImage,
      hasOpenCopyDialog,
      hasPickedSegmentation,
      hasAnnotations,
      hasVisibleChannels,
      isActive,
      selectedAnnotationId,
    }
  })

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const current = currentRef.current
      if (!current.hasImage || !current.isActive) return
      if (isEditableShortcutTarget(event.target)) return
      if (current.hasOpenCopyDialog) return

      const key = event.key.toLowerCase()
      const command = event.metaKey || event.ctrlKey

      if (command && !event.shiftKey && key === 'z') {
        event.preventDefault()
        current.actions.undoAnnotationAction()
        return
      }

      if (command && !event.shiftKey && !event.altKey && key === 'c') {
        // A selected annotation has first priority. With no annotation or
        // segmentation selection, copy every annotation in the active pane.
        // Otherwise leave normal OS copy (for example text selection) alone.
        if (current.selectedAnnotationId && current.hasVisibleChannels) {
          event.preventDefault()
          current.actions.openCopySelectedAnnotation()
        } else if (
          !current.hasPickedSegmentation &&
          current.hasAnnotations &&
          current.hasChannels
        ) {
          event.preventDefault()
          current.actions.openCopyPaneAnnotations()
        }
        return
      }

      if (command && event.shiftKey && !event.altKey && key === 'c') {
        if (current.selectedAnnotationId && current.hasVisibleChannels) {
          event.preventDefault()
          current.actions.openCopySelectedAnnotation()
        }
        return
      }

      if (command && !event.shiftKey && event.altKey && key === 'c') {
        if (current.hasAnnotations && current.canCopyAnnotationsToPanes) {
          event.preventDefault()
          current.actions.copyAnnotationsToPanes()
        }
        return
      }

      if (command && event.shiftKey && !event.altKey && key === 'h') {
        event.preventDefault()
        current.actions.setAnnotationTool(null)
        return
      }

      if (command && event.shiftKey && !event.altKey) {
        const tool = SHIFTED_TOOL_SHORTCUTS[key]
        if (tool) {
          event.preventDefault()
          current.actions.setAnnotationTool(
            current.annotationTool === tool ? null : tool,
          )
          return
        }
      }

      if (
        !command &&
        event.shiftKey &&
        !event.altKey &&
        event.key === 'Delete' &&
        current.selectedAnnotationId
      ) {
        event.preventDefault()
        current.actions.deleteAnnotation(current.selectedAnnotationId)
        return
      }

      if (command || event.altKey || event.shiftKey) return

      if (
        (event.key === 'Delete' || event.key === 'Backspace') &&
        current.selectedAnnotationId
      ) {
        event.preventDefault()
        current.actions.deleteAnnotation(current.selectedAnnotationId)
        return
      }

      if (ANNOTATION_TOOLS.includes(key as AnnotationTool)) {
        event.preventDefault()
        const tool = key as AnnotationTool
        current.actions.setAnnotationTool(
          current.annotationTool === tool ? null : tool,
        )
        return
      }

      if (event.key !== 'Escape') return
      if (current.annotationTool) {
        event.preventDefault()
        current.actions.setAnnotationTool(null)
        return
      }
      if (current.selectedAnnotationId) {
        event.preventDefault()
        current.actions.clearAnnotationSelection()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])
}
