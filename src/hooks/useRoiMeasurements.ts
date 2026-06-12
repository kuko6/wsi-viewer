import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react'
import type { FreehandRoiAnnotation, LoadedImage } from '../types'
import { getDomainMax } from '../lib/contrast'
import {
  histogramToCsv,
  type ChannelHistogram,
} from '../lib/histogram'
import {
  computeRoiHistogramForChannel,
  quantifyFreehandRoi,
} from '../lib/roiQuantification'
import {
  allAnnotationHistogramsToTsv,
  type AnnotationHistogramExporter,
  type AnnotationHistogramGroup,
} from '../lib/allAnnotationHistograms'

export type RoiHistogramModalState = {
  roiId: string
  channelIndex: number
}

type UseRoiMeasurementsArgs = {
  paneId: string
  image: LoadedImage | null
  rois: FreehandRoiAnnotation[]
  setRois: Dispatch<SetStateAction<FreehandRoiAnnotation[]>>
  visibleChannelIndices: number[]
  channelCount: number
  selectionCount: number
  roiHistogramModal: RoiHistogramModalState | null
  onAnnotationHistogramExporterChange: (
    paneId: string,
    exporter: AnnotationHistogramExporter | null,
  ) => void
}

export function useRoiMeasurements({
  paneId,
  image,
  rois,
  setRois,
  visibleChannelIndices,
  channelCount,
  selectionCount,
  roiHistogramModal,
  onAnnotationHistogramExporterChange,
}: UseRoiMeasurementsArgs) {
  const roisRef = useRef(rois)
  const visibleChannelIndicesRef = useRef(visibleChannelIndices)
  const selectionCountRef = useRef(selectionCount)
  roisRef.current = rois
  visibleChannelIndicesRef.current = visibleChannelIndices
  selectionCountRef.current = selectionCount

  const [roiModalHistogram, setRoiModalHistogram] =
    useState<ChannelHistogram | null>(null)

  // Measurements are scientific data, not view exports. Always read the
  // original loader and source domain so display-only processing cannot change
  // quantification, histogram dialogs, or clipboard output.
  const measurementLoader = image?.loader ?? null
  const sourcePixelType = image?.metadata?.Pixels?.Type ?? 'uint16'
  const measurementDomainMax = getDomainMax(sourcePixelType)
  const normalizedSourcePixelType = sourcePixelType.toLowerCase()
  const measurementIntegerValues =
    !['float', 'double', 'float32', 'float64'].includes(
      normalizedSourcePixelType,
    )
  const visibleChannelSignature = visibleChannelIndices.join(',')

  const roiGeometrySignature = useMemo(
    () =>
      rois
        .map((roi) =>
          `${roi.id}:${roi.points
            .map((point) => `${point[0].toFixed(3)},${point[1].toFixed(3)}`)
            .join(';')}`,
        )
        .join('|'),
    [rois],
  )

  const roiHistogramSignature = useMemo(() => {
    if (!roiHistogramModal) return ''
    const roi = rois.find(({ id }) => id === roiHistogramModal.roiId)
    if (!roi) return ''
    return `${roi.id}:${roiHistogramModal.channelIndex}:${roi.points
      .map((point) => `${point[0].toFixed(3)},${point[1].toFixed(3)}`)
      .join(';')}`
  }, [roiHistogramModal, rois])

  useEffect(() => {
    const annotations = roisRef.current
    if (!image || !measurementLoader || annotations.length === 0) return

    const controller = new AbortController()
    const visibleChannels = visibleChannelIndicesRef.current
    const sourceChannels = image.metadata?.Pixels?.Channels ?? []
    const sizeC = image.metadata?.Pixels?.SizeC ?? selectionCountRef.current
    const channelNames = Array.from(
      { length: sizeC },
      (_, index) => sourceChannels[index]?.Name ?? `Channel ${index}`,
    )
    const pixelType =
      image.metadata?.Pixels?.Type ??
      ((image.loader[0] as { dtype?: string } | undefined)?.dtype ?? undefined)

    setRois((current) =>
      current.map((roi) => ({
        ...roi,
        quantification: { status: 'running', visibleChannels },
      })),
    )

    ;(async () => {
      for (const roi of annotations) {
        try {
          const result = await quantifyFreehandRoi({
            loader: measurementLoader,
            points: roi.points,
            visibleChannels,
            channelNames,
            pixelType,
            signal: controller.signal,
          })
          if (controller.signal.aborted) return
          setRois((current) =>
            current.map((annotation) =>
              annotation.id === roi.id
                ? {
                    ...annotation,
                    quantification: {
                      status: 'complete',
                      visibleChannels,
                      geometry: result.geometry,
                      channels: result.channels,
                      elapsedMs: result.elapsedMs,
                    },
                  }
                : annotation,
            ),
          )
        } catch (error) {
          if (controller.signal.aborted) return
          setRois((current) =>
            current.map((annotation) =>
              annotation.id === roi.id
                ? {
                    ...annotation,
                    quantification: {
                      status: 'error',
                      visibleChannels,
                      error:
                        error instanceof Error
                          ? error.message
                          : 'Annotation quantification failed',
                    },
                  }
                : annotation,
            ),
          )
        }
      }
    })()

    return () => {
      controller.abort()
    }
    // Geometry and visible-channel signatures deliberately exclude the
    // quantification status updates produced by this effect.
  }, [
    image,
    measurementLoader,
    roiGeometrySignature,
    setRois,
    visibleChannelSignature,
  ])

  useEffect(() => {
    if (!image || !measurementLoader || !roiHistogramModal) {
      setRoiModalHistogram(null)
      return
    }
    const roi = roisRef.current.find(
      ({ id }) => id === roiHistogramModal.roiId,
    )
    if (!roi) {
      setRoiModalHistogram(null)
      return
    }

    const controller = new AbortController()
    setRoiModalHistogram(null)
    computeRoiHistogramForChannel({
      loader: measurementLoader,
      points: roi.points,
      channelIndex: roiHistogramModal.channelIndex,
      domainMax: measurementDomainMax,
      binCount: 256,
      integerDomain: measurementIntegerValues,
      signal: controller.signal,
    })
      .then((histogram) => {
        if (!controller.signal.aborted) setRoiModalHistogram(histogram)
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          console.warn('Annotation histogram failed:', error)
        }
      })

    return () => {
      controller.abort()
    }
  }, [
    image,
    measurementDomainMax,
    measurementIntegerValues,
    measurementLoader,
    roiHistogramModal,
    roiHistogramSignature,
  ])

  const clearRoiModalHistogram = useCallback(() => {
    setRoiModalHistogram(null)
  }, [])

  const copySelectedRoiHistogramCsv = useCallback(async (
    roiId: string,
    channelIndices: number[],
  ) => {
    if (!image || !measurementLoader) return
    const roi = roisRef.current.find(({ id }) => id === roiId)
    if (!roi || channelIndices.length === 0) return

    const sourceChannels = image.metadata?.Pixels?.Channels ?? []
    const histograms: ChannelHistogram[] = []
    for (const channelIndex of channelIndices) {
      histograms.push(
        await computeRoiHistogramForChannel({
          loader: measurementLoader,
          points: roi.points,
          channelIndex,
          domainMax: measurementDomainMax,
          binCount: 256,
          integerDomain: measurementIntegerValues,
        }),
      )
    }

    const first = histograms[0]
    if (!first) return
    const names = channelIndices.map(
      (channelIndex) =>
        sourceChannels[channelIndex]?.Name ?? `Channel ${channelIndex}`,
    )
    const width = first.binWidth
    const integerWidth = Number.isInteger(width)
    const lines = [[
      image.fileName,
      ...names.map((name) => `${roi.name} (${name})`),
    ].join('\t')]
    for (let index = 0; index < first.binCount; index++) {
      const low = index * width
      const lowLabel = integerWidth ? String(low) : low.toFixed(4)
      lines.push([
        lowLabel,
        ...histograms.map((histogram) => histogram.bins[index]),
      ].join('\t'))
    }
    await navigator.clipboard.writeText(lines.join('\n'))
  }, [
    image,
    measurementDomainMax,
    measurementIntegerValues,
    measurementLoader,
  ])

  const copyRoiHistogramCsv = useCallback(async (
    roiId: string,
    channelIndex: number,
    onProgress?: (fraction: number) => void,
    signal?: AbortSignal,
  ) => {
    if (!image || !measurementLoader) return
    const roi = roisRef.current.find(({ id }) => id === roiId)
    if (!roi) return

    const histogram = await computeRoiHistogramForChannel({
      loader: measurementLoader,
      points: roi.points,
      channelIndex,
      domainMax: measurementDomainMax,
      binCount: 256,
      integerDomain: measurementIntegerValues,
      signal,
      onProgress: (done, total) =>
        onProgress?.(total > 0 ? done / total : 0),
    })
    if (signal?.aborted) return
    const channelName =
      image.metadata?.Pixels?.Channels?.[channelIndex]?.Name ??
      `Channel ${channelIndex}`
    await navigator.clipboard.writeText(
      histogramToCsv(
        histogram,
        roi.name,
        `${image.fileName} (${channelName})`,
      ),
    )
  }, [
    image,
    measurementDomainMax,
    measurementIntegerValues,
    measurementLoader,
  ])

  const exportAllAnnotationHistograms = useCallback(async (
    channelIndices: number[],
  ): Promise<AnnotationHistogramGroup[]> => {
    if (!image || !measurementLoader || channelIndices.length === 0) return []
    const annotations = roisRef.current
    if (annotations.length === 0) return []

    const sourceChannels = image.metadata?.Pixels?.Channels ?? []
    const groups: AnnotationHistogramGroup[] = []
    for (const channelIndex of channelIndices) {
      const channelName =
        sourceChannels[channelIndex]?.Name ?? `Channel ${channelIndex}`
      const histograms: AnnotationHistogramGroup['annotations'] = []
      for (const roi of annotations) {
        histograms.push({
          name: roi.name,
          histogram: await computeRoiHistogramForChannel({
            loader: measurementLoader,
            points: roi.points,
            channelIndex,
            domainMax: measurementDomainMax,
            binCount: 256,
            integerDomain: measurementIntegerValues,
          }),
        })
      }
      groups.push({
        imageName: image.fileName,
        channelName: channelCount > 1 ? channelName : null,
        annotations: histograms,
      })
    }
    return groups
  }, [
    channelCount,
    image,
    measurementDomainMax,
    measurementIntegerValues,
    measurementLoader,
  ])

  const annotationHistogramExporter =
    useMemo<AnnotationHistogramExporter | null>(() => {
      if (!image || rois.length === 0 || channelCount === 0) return null
      const sourceChannels = image.metadata?.Pixels?.Channels ?? []
      return {
        imageName: image.fileName,
        channelNames: Array.from(
          { length: channelCount },
          (_, channelIndex) =>
            sourceChannels[channelIndex]?.Name ?? `Channel ${channelIndex}`,
        ),
        initialChannels:
          visibleChannelIndices.length > 0
            ? visibleChannelIndices
            : Array.from({ length: channelCount }, (_, index) => index),
        annotationCount: rois.length,
        exportChannels: exportAllAnnotationHistograms,
      }
    }, [
      channelCount,
      exportAllAnnotationHistograms,
      image,
      rois.length,
      visibleChannelIndices,
    ])

  const copyPaneAnnotationHistograms = useCallback(async (
    channelIndices: number[],
  ) => {
    const groups = await exportAllAnnotationHistograms(channelIndices)
    const tsv = allAnnotationHistogramsToTsv(groups)
    if (tsv) await navigator.clipboard.writeText(tsv)
  }, [exportAllAnnotationHistograms])

  useEffect(() => {
    onAnnotationHistogramExporterChange(paneId, annotationHistogramExporter)
    return () => onAnnotationHistogramExporterChange(paneId, null)
  }, [
    annotationHistogramExporter,
    onAnnotationHistogramExporterChange,
    paneId,
  ])

  return {
    clearRoiModalHistogram,
    copyPaneAnnotationHistograms,
    copyRoiHistogramCsv,
    copySelectedRoiHistogramCsv,
    measurementDomainMax,
    measurementIntegerValues,
    roiModalHistogram,
  }
}
