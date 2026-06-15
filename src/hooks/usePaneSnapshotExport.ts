import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react'
import type {
  ImageAnnotation,
  LoadedImage,
  LoadedSegmentation,
  SegmentationClass,
  SegmentationColorMode,
  SegmentationMode,
} from '../types'
import {
  exportViewSnapshot,
  type SnapshotExportRequest,
  type SnapshotLegend,
  type SnapshotScale,
} from '../lib/viewSnapshot'
import { getUniqueSegmentationColor } from '../lib/geojson'
import { calculateViewScaleBar } from '../lib/viewScale'

type UsePaneSnapshotExportArgs = {
  image: LoadedImage | null
  containerRef: RefObject<HTMLDivElement | null>
  visibleChannelIndices: number[]
  colors: [number, number, number][]
  grayscaleEnabled: boolean
  annotations: ImageAnnotation[]
  selectedAnnotationId: string | null
  segmentation: LoadedSegmentation | null
  segmentationVisible: boolean
  segmentationMode: SegmentationMode
  segmentationColorMode: SegmentationColorMode
  segmentationSingleColor: [number, number, number]
  segmentationClassOverrides: Record<string, [number, number, number]>
  segmentationClasses: SegmentationClass[]
  viewState: { zoom?: number } | null
  initialViewState: { zoom?: number } | null
}

function reportSnapshotError(error: unknown) {
  console.error('view snapshot export failed:', error)
  window.alert(
    error instanceof Error
      ? error.message
      : 'The image view could not be exported.',
  )
}

export function usePaneSnapshotExport({
  image,
  containerRef,
  visibleChannelIndices,
  colors,
  grayscaleEnabled,
  annotations,
  selectedAnnotationId,
  segmentation,
  segmentationVisible,
  segmentationMode,
  segmentationColorMode,
  segmentationSingleColor,
  segmentationClassOverrides,
  segmentationClasses,
  viewState,
  initialViewState,
}: UsePaneSnapshotExportArgs) {
  const [pendingSnapshot, setPendingSnapshot] =
    useState<SnapshotExportRequest | null>(null)
  const [dialogScale, setDialogScale] = useState<SnapshotScale | null>(null)
  const capturingRef = useRef(false)

  useLayoutEffect(() => {
    setDialogScale(null)
    setPendingSnapshot(null)
  }, [image])

  const legend = useMemo<SnapshotLegend>(() => {
    const sourceChannels = image?.metadata?.Pixels?.Channels ?? []
    const segmentationName =
      segmentationMode === 'cell'
        ? 'Cell segmentation'
        : segmentationMode === 'nucleus'
          ? 'Nuclei segmentation'
          : 'Cell + nuclei segmentation'
    let segmentations: SnapshotLegend['segmentations'] = []
    if (segmentation && segmentationVisible) {
      if (segmentationColorMode === 'class') {
        segmentations = segmentationClasses.map((segmentationClass) => ({
          name: segmentationClass.name,
          color:
            segmentationClassOverrides[segmentationClass.key] ??
            segmentationClass.color,
        }))
      } else if (segmentationColorMode === 'single') {
        segmentations = [{
          name: segmentationName,
          color: segmentationSingleColor,
        }]
      } else {
        const uniqueColors = [0, 1, 2].map((index) => {
          const [red, green, blue] = getUniqueSegmentationColor(index)
          return [red, green, blue] as [number, number, number]
        })
        segmentations = [{
          name: `${segmentationName} (unique colors)`,
          color: uniqueColors[0],
          colors: uniqueColors,
        }]
      }
    }
    return {
      imageName: image?.fileName ?? 'Image',
      channels: visibleChannelIndices.map((channelIndex) => ({
        name: sourceChannels[channelIndex]?.Name ?? `Channel ${channelIndex}`,
        color: grayscaleEnabled
          ? [255, 255, 255]
          : colors[channelIndex] ?? [255, 255, 255],
      })),
      segmentations,
      annotations: annotations.map((annotation) => ({
        name: annotation.name,
        // Selected annotations render with the viewer's yellow highlight
        // instead of their stored annotation color.
        color:
          annotation.id === selectedAnnotationId
            ? [255, 235, 0]
            : annotation.color,
      })),
    }
  }, [
    annotations,
    colors,
    grayscaleEnabled,
    image,
    segmentation,
    segmentationClasses,
    segmentationClassOverrides,
    segmentationColorMode,
    segmentationMode,
    segmentationSingleColor,
    segmentationVisible,
    selectedAnnotationId,
    visibleChannelIndices,
  ])

  const scaleBar = useMemo(
    () =>
      calculateViewScaleBar(
        (viewState ?? initialViewState)?.zoom ?? 0,
        image?.metadata,
      ),
    [image, initialViewState, viewState],
  )

  const beginExport = useCallback(
    (request: SnapshotExportRequest) => {
      if (!image) return
      setDialogScale(null)
      if (!request.includeOverlays) {
        setPendingSnapshot(request)
        return
      }
      const canvas =
        containerRef.current?.querySelector<HTMLCanvasElement>(
          'canvas#deckgl-overlay',
        )
      if (!canvas) {
        window.alert('The image view is not ready to export.')
        return
      }
      void exportViewSnapshot(
        canvas,
        image.fileName,
        request,
        legend,
        scaleBar,
      ).catch(reportSnapshotError)
    },
    [containerRef, image, legend, scaleBar],
  )

  const capturePending = useCallback(
    (canvas: HTMLCanvasElement) => {
      if (!pendingSnapshot || !image || capturingRef.current) return
      capturingRef.current = true
      // exportViewSnapshot copies the WebGL canvas into a separate 2D canvas
      // before its first await. Restore overlays immediately after that copy
      // instead of leaving the live viewer bare while the save dialog is open.
      const exportPromise = exportViewSnapshot(
        canvas,
        image.fileName,
        pendingSnapshot,
        legend,
        scaleBar,
      )
      setPendingSnapshot(null)
      void exportPromise
        .catch(reportSnapshotError)
        .finally(() => {
          capturingRef.current = false
        })
    },
    [image, legend, pendingSnapshot, scaleBar],
  )

  const closeDialog = useCallback(() => {
    setDialogScale(null)
  }, [])

  return {
    beginExport,
    capturePending,
    closeDialog,
    dialogScale,
    exportOverlaysVisible:
      pendingSnapshot === null || pendingSnapshot.includeOverlays,
    openDialog: setDialogScale,
  }
}
