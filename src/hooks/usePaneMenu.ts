import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type {
  ActiveAnnotationTool,
  ImageAnnotation,
  LoadedImage,
  PickedSegmentation,
} from '../types'
import {
  onMenuEvent,
  removePaneMenuState,
  reportPaneMenuState,
} from '../lib/menuBridge'
import type { SnapshotScale } from '../lib/viewSnapshot'

type PaneMenuActions = {
  closeImage: () => void
  closePane: () => void
  closeSegmentation: () => void
  copyAnnotationsToPanes: () => void
  deleteAnnotation: (annotationId: string) => void
  exportAnnotations: () => void
  openCopyImageHistograms: () => void
  openCopySelectedHistogram: () => void
  openImageHistogram: (channelIndex: number) => void
  openMorphology: () => void
  openAnnotationHistogram: (annotationId: string, channelIndex: number) => void
  openThresholding: () => void
  openViewExport: (scale: SnapshotScale) => void
  setAnnotationTool: (tool: ActiveAnnotationTool | null) => void
  clearAnnotationSelection: () => void
  toggleDowncast: () => void
  undoAnnotationAction: () => void
}

type UsePaneMenuArgs = {
  paneId: string
  isActive: boolean
  image: LoadedImage | null
  hasSegmentation: boolean
  downcastEnabled: boolean
  canDowncast: boolean
  isEightBit: boolean
  canClosePane: boolean
  annotationTool: ActiveAnnotationTool | null
  annotations: ImageAnnotation[]
  selectedAnnotationId: string | null
  pickedSegmentation: PickedSegmentation | null
  canCopyAnnotationsToPanes: boolean
  canUndoAnnotationAction: boolean
  visibleChannelIndices: number[]
  channelCount: number
  actions: PaneMenuActions
}

export function usePaneMenu({
  paneId,
  isActive,
  image,
  hasSegmentation,
  downcastEnabled,
  canDowncast,
  isEightBit,
  canClosePane,
  annotationTool,
  annotations,
  selectedAnnotationId,
  pickedSegmentation,
  canCopyAnnotationsToPanes,
  canUndoAnnotationAction,
  visibleChannelIndices,
  channelCount,
  actions,
}: UsePaneMenuArgs) {
  const lastSelectedAnnotationChannelsRef = useRef<
    { channelIndex: number; channelName: string }[]
  >([])

  const selectedAnnotationChannels = useMemo(() => {
    const annotation = selectedAnnotationId
      ? annotations.find((candidate) => candidate.id === selectedAnnotationId)
      : null
    if (!annotation) {
      lastSelectedAnnotationChannelsRef.current = []
      return lastSelectedAnnotationChannelsRef.current
    }
    // Retain the prior channel set while geometry edits recompute
    // quantification. Avoiding [] -> channels flicker prevents native-menu
    // rebuilds on every vertex-drag frame.
    if (annotation.quantification.status !== 'complete') {
      return lastSelectedAnnotationChannelsRef.current
    }
    lastSelectedAnnotationChannelsRef.current = annotation.quantification.channels.map(
      (channel) => ({
        channelIndex: channel.channelIndex,
        channelName: channel.channelName,
      }),
    )
    return lastSelectedAnnotationChannelsRef.current
  }, [annotations, selectedAnnotationId])

  const imageChannels = useMemo(() => {
    if (!image) return []
    const sourceChannels = image.metadata?.Pixels?.Channels ?? []
    return Array.from({ length: channelCount }, (_, channelIndex) => ({
      channelIndex,
      channelName:
        sourceChannels[channelIndex]?.Name ?? `Channel ${channelIndex}`,
    }))
  }, [channelCount, image])

  useEffect(() => {
    reportPaneMenuState(paneId, {
      hasImage: image !== null,
      hasSegmentation,
      downcastEnabled,
      canDowncast,
      isEightBit,
      annotationTool,
      freehandMode: annotationTool === 'freehand',
      hasAnnotations: annotations.length > 0,
      hasSelectedAnnotation: selectedAnnotationId !== null,
      canCopyAnnotationsToPanes,
      canUndoAnnotationAction,
      canCopySelectedAnnotationHistogram:
        image !== null &&
        selectedAnnotationId !== null &&
        visibleChannelIndices.length > 0,
      canCopyImageAnnotationHistograms:
        image !== null &&
        annotations.length > 0 &&
        selectedAnnotationId === null &&
        pickedSegmentation === null &&
        channelCount > 0,
      canCopyAllAnnotationHistograms:
        image !== null &&
        annotations.length > 0 &&
        visibleChannelIndices.length > 0,
      selectedAnnotationChannels,
      imageChannels,
    })
    return () => {
      removePaneMenuState(paneId)
    }
  }, [
    annotationTool,
    canCopyAnnotationsToPanes,
    canDowncast,
    canUndoAnnotationAction,
    channelCount,
    downcastEnabled,
    hasSegmentation,
    image,
    imageChannels,
    isEightBit,
    paneId,
    pickedSegmentation,
    annotations.length,
    selectedAnnotationChannels,
    selectedAnnotationId,
    visibleChannelIndices.length,
  ])

  const currentRef = useRef({
    actions,
    canClosePane,
    canDowncast,
    downcastEnabled,
    hasImage: image !== null,
    hasAnnotations: annotations.length > 0,
    hasSegmentation,
    isActive,
    selectedAnnotationId,
  })
  useLayoutEffect(() => {
    currentRef.current = {
      actions,
      canClosePane,
      canDowncast,
      downcastEnabled,
      hasImage: image !== null,
      hasAnnotations: annotations.length > 0,
      hasSegmentation,
      isActive,
      selectedAnnotationId,
    }
  })

  useEffect(() => {
    const active = () => currentRef.current.isActive
    const offCloseSegmentation = onMenuEvent('close-segmentation', () => {
      const current = currentRef.current
      if (active() && current.hasSegmentation) {
        current.actions.closeSegmentation()
      }
    })
    const offCloseImage = onMenuEvent('close-image', () => {
      const current = currentRef.current
      if (active() && current.hasImage) current.actions.closeImage()
    })
    const offClosePane = onMenuEvent('close-pane', () => {
      const current = currentRef.current
      if (active() && current.canClosePane) current.actions.closePane()
    })
    const offType = onMenuEvent('set-type', ({ type, scope }) => {
      const current = currentRef.current
      if ((scope === 'active' && !active()) || !current.hasImage) return
      const wantsDowncast = type === 'uint8'
      if (wantsDowncast === current.downcastEnabled) return
      if (wantsDowncast && !current.canDowncast) return
      current.actions.toggleDowncast()
    })
    const offMorphology = onMenuEvent('morphology', () => {
      const current = currentRef.current
      if (active() && current.hasImage) current.actions.openMorphology()
    })
    const offThresholding = onMenuEvent('thresholding', () => {
      const current = currentRef.current
      if (active() && current.hasImage) current.actions.openThresholding()
    })
    const offImageHistogram = onMenuEvent(
      'open-channel-histogram',
      (channelIndex) => {
        const current = currentRef.current
        if (active() && current.hasImage) {
          current.actions.openImageHistogram(channelIndex)
        }
      },
    )
    const offAnnotationTool = onMenuEvent(
      'set-annotation-tool',
      (tool) => {
        const current = currentRef.current
        if (active() && current.hasImage) {
          current.actions.setAnnotationTool(tool)
        }
      },
    )
    const offFreehand = onMenuEvent('set-freehand-mode', (enabled) => {
      const current = currentRef.current
      if (active() && current.hasImage) {
        current.actions.setAnnotationTool(enabled ? 'freehand' : null)
      }
    })
    const offUndo = onMenuEvent('undo-annotation-action', () => {
      if (active()) currentRef.current.actions.undoAnnotationAction()
    })
    const offDelete = onMenuEvent('delete-selected-annotation', () => {
      const current = currentRef.current
      if (active() && current.selectedAnnotationId) {
        current.actions.deleteAnnotation(current.selectedAnnotationId)
      }
    })
    const offClearSelection = onMenuEvent('clear-annotation-selection', () => {
      if (active()) currentRef.current.actions.clearAnnotationSelection()
    })
    const offCopyHistogram = onMenuEvent(
      'copy-selected-annotation-histogram',
      () => {
        if (active()) {
          currentRef.current.actions.openCopySelectedHistogram()
        }
      },
    )
    const offCopyImageHistograms = onMenuEvent(
      'copy-image-annotation-histograms',
      () => {
        const current = currentRef.current
        if (active() && current.hasAnnotations) {
          current.actions.openCopyImageHistograms()
        }
      },
    )
    const offAnnotationHistogram = onMenuEvent(
      'open-selected-annotation-channel-histogram',
      (channelIndex) => {
        const current = currentRef.current
        if (active() && current.selectedAnnotationId) {
          current.actions.openAnnotationHistogram(
            current.selectedAnnotationId,
            channelIndex,
          )
        }
      },
    )
    const offCopyToPanes = onMenuEvent('copy-annotations-to-panes', () => {
      const current = currentRef.current
      if (active() && current.hasAnnotations) {
        current.actions.copyAnnotationsToPanes()
      }
    })
    const offExport = onMenuEvent('export-annotations', () => {
      const current = currentRef.current
      if (active() && current.hasAnnotations) {
        current.actions.exportAnnotations()
      }
    })
    const offExportView = onMenuEvent('export-view-options', (scale) => {
      const current = currentRef.current
      if (active() && current.hasImage) {
        current.actions.openViewExport(scale)
      }
    })

    return () => {
      offCloseSegmentation()
      offCloseImage()
      offClosePane()
      offType()
      offMorphology()
      offThresholding()
      offImageHistogram()
      offAnnotationTool()
      offFreehand()
      offUndo()
      offDelete()
      offClearSelection()
      offCopyHistogram()
      offCopyImageHistograms()
      offAnnotationHistogram()
      offCopyToPanes()
      offExport()
      offExportView()
    }
  }, [])
}
