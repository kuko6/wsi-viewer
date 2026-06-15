import type { ChannelHistogram } from '../lib/histogram'
import type { MorphologyConfig } from '../lib/morphology'
import type {
  SnapshotExportRequest,
  SnapshotScale,
} from '../lib/viewSnapshot'
import type { ImageAnnotation, LoadedImage } from '../types'
import { CopyAnnotationChannelsDialog } from './CopyAnnotationChannelsDialog'
import { ExportViewDialog } from './ExportViewDialog'
import { HistogramModal } from './HistogramModal'
import { MorphologyModal } from './MorphologyModal'
import { ThresholdModal } from './ThresholdModal'

type ContrastLimits = [number, number][]

type AnnotationHistogramModalState = {
  annotationId: string
  channelIndex: number
}

type CopySelectedChannelsState = {
  annotationId: string
  initialChannels: number[]
}

type Props = {
  image: LoadedImage
  display: {
    colors: [number, number, number][]
    contrastLimits: ContrastLimits
    autoContrastLimits: ContrastLimits | null
    preDowncastLimits: ContrastLimits | null
    channelsVisible: boolean[]
    histograms: (ChannelHistogram | null)[]
    effectiveDomainMax: number
    sourcePixelType: string
    downcastEnabled: boolean
  }
  histogram: {
    channel: number | null
    onChangeContrast: (
      channelIndex: number,
      min: number,
      max: number,
    ) => void
    onReset: (channelIndex: number) => void
    onCopy: (
      channelIndex: number,
      onProgress: (fraction: number) => void,
      signal: AbortSignal,
    ) => Promise<void>
    onClose: () => void
  }
  processing: {
    morphologyOpen: boolean
    thresholdingOpen: boolean
    appliedCount: number
    morphologyPreview: boolean
    thresholdPreview: boolean
    onMorphologyPreviewChange: (enabled: boolean) => void
    onThresholdPreviewChange: (enabled: boolean) => void
    onMorphologyChange: (config: MorphologyConfig | null) => void
    onThresholdChange: (config: MorphologyConfig | null) => void
    onMorphologySave: (config: MorphologyConfig) => void
    onThresholdSave: (config: MorphologyConfig) => void
    onReset: () => void
    onCloseMorphology: () => void
    onCloseThresholding: () => void
  }
  annotationHistogram: {
    annotations: ImageAnnotation[]
    modal: AnnotationHistogramModalState | null
    histogram: ChannelHistogram | null
    domainMax: number
    integerValues: boolean
    onCopy: (
      annotationId: string,
      channelIndex: number,
      onProgress?: (fraction: number) => void,
      signal?: AbortSignal,
    ) => Promise<void>
    onClose: () => void
  }
  snapshot: {
    scale: SnapshotScale | null
    onExport: (request: SnapshotExportRequest) => void
    onClose: () => void
  }
  copy: {
    annotations: ImageAnnotation[]
    selectedChannels: CopySelectedChannelsState | null
    paneChannels: number[] | null
    onCopySelected: (
      annotationId: string,
      channelIndices: number[],
    ) => Promise<void>
    onCopyPane: (channelIndices: number[]) => Promise<void>
    onCloseSelected: () => void
    onClosePane: () => void
  }
}

export function PaneDialogs({
  image,
  display,
  histogram,
  processing,
  annotationHistogram,
  snapshot,
  copy,
}: Props) {
  const channelName = (channelIndex: number) =>
    image.metadata?.Pixels?.Channels?.[channelIndex]?.Name ??
    `Channel ${channelIndex}`
  const channelNames = display.colors.map(
    (_, channelIndex) => channelName(channelIndex),
  )
  const histogramChannel = histogram.channel
  const histogramIntegerValues =
    display.downcastEnabled ||
    !['float', 'double'].includes(display.sourcePixelType)
  const thresholdIntegerValues = !['float', 'double'].includes(
    display.sourcePixelType,
  )

  const annotationModal = annotationHistogram.modal
  const annotationHistogramAnnotation = annotationModal
    ? annotationHistogram.annotations.find(
        (annotation) => annotation.id === annotationModal.annotationId,
      ) ?? null
    : null
  const annotationHistogramContrast =
    annotationModal === null
      ? ([0, annotationHistogram.domainMax] as [number, number])
      : display.downcastEnabled
        ? display.preDowncastLimits?.[
            annotationModal.channelIndex
          ] ??
          display.autoContrastLimits?.[
            annotationModal.channelIndex
          ] ??
          ([0, annotationHistogram.domainMax] as [number, number])
        : display.contrastLimits[annotationModal.channelIndex] ??
          ([0, annotationHistogram.domainMax] as [number, number])

  const selectedCopyChannels = copy.selectedChannels
  const copySelectedAnnotation = selectedCopyChannels
    ? copy.annotations.find(
        (annotation) =>
          annotation.id === selectedCopyChannels.annotationId,
      ) ?? null
    : null

  return (
    <>
      {histogramChannel !== null && (
        <HistogramModal
          channelIndex={histogramChannel}
          channelName={channelName(histogramChannel)}
          histogram={display.histograms[histogramChannel] ?? null}
          color={
            display.colors[histogramChannel] ?? [255, 255, 255]
          }
          contrastMin={
            display.contrastLimits[histogramChannel]?.[0] ?? 0
          }
          contrastMax={
            display.contrastLimits[histogramChannel]?.[1] ??
            display.effectiveDomainMax
          }
          domainMax={display.effectiveDomainMax}
          integerValues={histogramIntegerValues}
          onChangeContrast={(min, max) =>
            histogram.onChangeContrast(histogramChannel, min, max)
          }
          onReset={() => histogram.onReset(histogramChannel)}
          onCopyCsv={(onProgress, signal) =>
            histogram.onCopy(histogramChannel, onProgress, signal)
          }
          onClose={histogram.onClose}
        />
      )}

      {processing.morphologyOpen && (
        <MorphologyModal
          channelNames={channelNames}
          visibleChannels={display.channelsVisible}
          domainMax={display.effectiveDomainMax}
          appliedCount={processing.appliedCount}
          preview={processing.morphologyPreview}
          onPreviewChange={processing.onMorphologyPreviewChange}
          onChange={processing.onMorphologyChange}
          onSave={processing.onMorphologySave}
          onReset={processing.onReset}
          onClose={processing.onCloseMorphology}
        />
      )}

      {processing.thresholdingOpen && (
        <ThresholdModal
          channelNames={channelNames}
          visibleChannels={display.channelsVisible}
          histograms={display.histograms}
          channelColors={display.colors}
          domainMax={display.effectiveDomainMax}
          integerValues={thresholdIntegerValues}
          appliedCount={processing.appliedCount}
          preview={processing.thresholdPreview}
          onPreviewChange={processing.onThresholdPreviewChange}
          onChange={processing.onThresholdChange}
          onSave={processing.onThresholdSave}
          onReset={processing.onReset}
          onClose={processing.onCloseThresholding}
        />
      )}

      {annotationModal && annotationHistogramAnnotation && (
        <HistogramModal
          channelIndex={annotationModal.channelIndex}
          channelName={`${annotationHistogramAnnotation.name} · ${
            channelName(annotationModal.channelIndex)
          }`}
          histogram={annotationHistogram.histogram}
          color={
            display.colors[annotationModal.channelIndex] ??
            [255, 255, 255]
          }
          contrastMin={annotationHistogramContrast[0]}
          contrastMax={annotationHistogramContrast[1]}
          domainMax={annotationHistogram.domainMax}
          integerValues={annotationHistogram.integerValues}
          showContrastWindow={false}
          onCopyCsv={(onProgress, signal) =>
            annotationHistogram.onCopy(
              annotationModal.annotationId,
              annotationModal.channelIndex,
              onProgress,
              signal,
            )
          }
          onClose={annotationHistogram.onClose}
        />
      )}

      {snapshot.scale !== null && (
        <ExportViewDialog
          scale={snapshot.scale}
          onExport={snapshot.onExport}
          onClose={snapshot.onClose}
        />
      )}

      {selectedCopyChannels && copySelectedAnnotation && (
        <CopyAnnotationChannelsDialog
          title="Copy Annotation Histogram"
          subtitle={copySelectedAnnotation.name}
          channelNames={channelNames}
          initialChannels={selectedCopyChannels.initialChannels}
          onCopy={(channelIndices) => {
            copy.onCloseSelected()
            void copy
              .onCopySelected(
                copySelectedAnnotation.id,
                channelIndices,
              )
              .catch((error) => {
                console.warn(
                  'Annotation histogram copy failed:',
                  error,
                )
              })
          }}
          onClose={copy.onCloseSelected}
        />
      )}

      {copy.paneChannels && (
        <CopyAnnotationChannelsDialog
          title="Copy Image Annotation Histograms"
          subtitle={`${image.fileName} · ${copy.annotations.length} ${
            copy.annotations.length === 1
              ? 'annotation'
              : 'annotations'
          }`}
          channelNames={channelNames}
          initialChannels={copy.paneChannels}
          onCopy={(channelIndices) => {
            copy.onClosePane()
            void copy.onCopyPane(channelIndices).catch((error) => {
              console.warn(
                'Image annotation histogram copy failed:',
                error,
              )
            })
          }}
          onClose={copy.onClosePane}
        />
      )}
    </>
  )
}
