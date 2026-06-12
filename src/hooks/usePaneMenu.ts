import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type {
  ActiveAnnotationTool,
  FreehandRoiAnnotation,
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
  copyRoisToPanes: () => void
  deleteRoi: (roiId: string) => void
  exportAnnotations: () => void
  openCopyImageHistograms: () => void
  openCopySelectedHistogram: () => void
  openImageHistogram: (channelIndex: number) => void
  openMorphology: () => void
  openRoiHistogram: (roiId: string, channelIndex: number) => void
  openThresholding: () => void
  openViewExport: (scale: SnapshotScale) => void
  setAnnotationTool: (tool: ActiveAnnotationTool | null) => void
  clearRoiSelection: () => void
  toggleDowncast: () => void
  undoRoiAction: () => void
}

type UsePaneMenuArgs = {
  paneId: string
  isActive: boolean
  image: LoadedImage | null
  hasSegmentation: boolean
  downcastEnabled: boolean
  canDowncast: boolean
  canClosePane: boolean
  annotationTool: ActiveAnnotationTool | null
  rois: FreehandRoiAnnotation[]
  selectedRoiId: string | null
  pickedSegmentation: PickedSegmentation | null
  canCopyRoisToPanes: boolean
  canUndoRoiAction: boolean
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
  canClosePane,
  annotationTool,
  rois,
  selectedRoiId,
  pickedSegmentation,
  canCopyRoisToPanes,
  canUndoRoiAction,
  visibleChannelIndices,
  channelCount,
  actions,
}: UsePaneMenuArgs) {
  const lastSelectedRoiChannelsRef = useRef<
    { channelIndex: number; channelName: string }[]
  >([])

  const selectedRoiChannels = useMemo(() => {
    const roi = selectedRoiId
      ? rois.find((candidate) => candidate.id === selectedRoiId)
      : null
    if (!roi) {
      lastSelectedRoiChannelsRef.current = []
      return lastSelectedRoiChannelsRef.current
    }
    // Retain the prior channel set while geometry edits recompute
    // quantification. Avoiding [] -> channels flicker prevents native-menu
    // rebuilds on every vertex-drag frame.
    if (roi.quantification.status !== 'complete') {
      return lastSelectedRoiChannelsRef.current
    }
    lastSelectedRoiChannelsRef.current = roi.quantification.channels.map(
      (channel) => ({
        channelIndex: channel.channelIndex,
        channelName: channel.channelName,
      }),
    )
    return lastSelectedRoiChannelsRef.current
  }, [rois, selectedRoiId])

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
      annotationTool,
      freehandMode: annotationTool === 'freehand',
      hasRois: rois.length > 0,
      hasSelectedRoi: selectedRoiId !== null,
      canCopyRoisToPanes,
      canUndoRoiAction,
      canCopySelectedRoiHistogram:
        image !== null &&
        selectedRoiId !== null &&
        visibleChannelIndices.length > 0,
      canCopyImageAnnotationHistograms:
        image !== null &&
        rois.length > 0 &&
        selectedRoiId === null &&
        pickedSegmentation === null &&
        channelCount > 0,
      canCopyAllAnnotationHistograms:
        image !== null &&
        rois.length > 0 &&
        visibleChannelIndices.length > 0,
      selectedRoiChannels,
      imageChannels,
    })
    return () => {
      removePaneMenuState(paneId)
    }
  }, [
    annotationTool,
    canCopyRoisToPanes,
    canDowncast,
    canUndoRoiAction,
    channelCount,
    downcastEnabled,
    hasSegmentation,
    image,
    imageChannels,
    paneId,
    pickedSegmentation,
    rois.length,
    selectedRoiChannels,
    selectedRoiId,
    visibleChannelIndices.length,
  ])

  const currentRef = useRef({
    actions,
    canClosePane,
    canDowncast,
    downcastEnabled,
    hasImage: image !== null,
    hasRois: rois.length > 0,
    hasSegmentation,
    isActive,
    selectedRoiId,
  })
  useLayoutEffect(() => {
    currentRef.current = {
      actions,
      canClosePane,
      canDowncast,
      downcastEnabled,
      hasImage: image !== null,
      hasRois: rois.length > 0,
      hasSegmentation,
      isActive,
      selectedRoiId,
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
    const offUndo = onMenuEvent('undo-roi-action', () => {
      if (active()) currentRef.current.actions.undoRoiAction()
    })
    const offDelete = onMenuEvent('delete-selected-roi', () => {
      const current = currentRef.current
      if (active() && current.selectedRoiId) {
        current.actions.deleteRoi(current.selectedRoiId)
      }
    })
    const offClearSelection = onMenuEvent('clear-roi-selection', () => {
      if (active()) currentRef.current.actions.clearRoiSelection()
    })
    const offCopyHistogram = onMenuEvent(
      'copy-selected-roi-histogram',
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
        if (active() && current.hasRois) {
          current.actions.openCopyImageHistograms()
        }
      },
    )
    const offRoiHistogram = onMenuEvent(
      'open-selected-roi-channel-histogram',
      (channelIndex) => {
        const current = currentRef.current
        if (active() && current.selectedRoiId) {
          current.actions.openRoiHistogram(
            current.selectedRoiId,
            channelIndex,
          )
        }
      },
    )
    const offCopyToPanes = onMenuEvent('copy-rois-to-panes', () => {
      const current = currentRef.current
      if (active() && current.hasRois) {
        current.actions.copyRoisToPanes()
      }
    })
    const offExport = onMenuEvent('export-annotations', () => {
      const current = currentRef.current
      if (active() && current.hasRois) {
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
      offRoiHistogram()
      offCopyToPanes()
      offExport()
      offExportView()
    }
  }, [])
}
