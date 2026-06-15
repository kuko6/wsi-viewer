import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react'
import type { ImageAnnotation, LoadedImage } from '../types'
import { getDomainMax } from '../lib/contrast'
import {
  histogramToCsv,
  type ChannelHistogram,
} from '../lib/histogram'
import {
  computeAnnotationHistogramForChannel,
  quantifyAnnotation,
} from '../lib/annotationQuantification'
import {
  allAnnotationHistogramsToTsv,
  type AnnotationHistogramExporter,
  type AnnotationHistogramGroup,
} from '../lib/allAnnotationHistograms'

export type AnnotationHistogramModalState = {
  annotationId: string
  channelIndex: number
}

type UseAnnotationMeasurementsArgs = {
  paneId: string
  image: LoadedImage | null
  annotations: ImageAnnotation[]
  setAnnotations: Dispatch<SetStateAction<ImageAnnotation[]>>
  visibleChannelIndices: number[]
  channelCount: number
  selectionCount: number
  annotationHistogramModal: AnnotationHistogramModalState | null
  onAnnotationHistogramExporterChange: (
    paneId: string,
    exporter: AnnotationHistogramExporter | null,
  ) => void
}

export function useAnnotationMeasurements({
  paneId,
  image,
  annotations,
  setAnnotations,
  visibleChannelIndices,
  channelCount,
  selectionCount,
  annotationHistogramModal,
  onAnnotationHistogramExporterChange,
}: UseAnnotationMeasurementsArgs) {
  const annotationsRef = useRef(annotations)
  const visibleChannelIndicesRef = useRef(visibleChannelIndices)
  const selectionCountRef = useRef(selectionCount)
  annotationsRef.current = annotations
  visibleChannelIndicesRef.current = visibleChannelIndices
  selectionCountRef.current = selectionCount

  const [annotationModalHistogram, setAnnotationModalHistogram] =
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

  const annotationGeometrySignature = useMemo(
    () =>
      annotations
        .map((annotation) =>
          `${annotation.id}:${annotation.points
            .map((point) => `${point[0].toFixed(3)},${point[1].toFixed(3)}`)
            .join(';')}`,
        )
        .join('|'),
    [annotations],
  )

  const annotationHistogramSignature = useMemo(() => {
    if (!annotationHistogramModal) return ''
    const annotation = annotations.find(({ id }) => id === annotationHistogramModal.annotationId)
    if (!annotation) return ''
    return `${annotation.id}:${annotationHistogramModal.channelIndex}:${annotation.points
      .map((point) => `${point[0].toFixed(3)},${point[1].toFixed(3)}`)
      .join(';')}`
  }, [annotationHistogramModal, annotations])

  useEffect(() => {
    const annotations = annotationsRef.current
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

    setAnnotations((current) =>
      current.map((annotation) => ({
        ...annotation,
        quantification: { status: 'running', visibleChannels },
      })),
    )

    ;(async () => {
      for (const sourceAnnotation of annotations) {
        try {
          const result = await quantifyAnnotation({
            loader: measurementLoader,
            points: sourceAnnotation.points,
            visibleChannels,
            channelNames,
            pixelType,
            signal: controller.signal,
          })
          if (controller.signal.aborted) return
          setAnnotations((current) =>
            current.map((annotation) =>
              annotation.id === sourceAnnotation.id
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
          setAnnotations((current) =>
            current.map((annotation) =>
              annotation.id === sourceAnnotation.id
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
    annotationGeometrySignature,
    setAnnotations,
    visibleChannelSignature,
  ])

  useEffect(() => {
    if (!image || !measurementLoader || !annotationHistogramModal) {
      setAnnotationModalHistogram(null)
      return
    }
    const annotation = annotationsRef.current.find(
      ({ id }) => id === annotationHistogramModal.annotationId,
    )
    if (!annotation) {
      setAnnotationModalHistogram(null)
      return
    }

    const controller = new AbortController()
    setAnnotationModalHistogram(null)
    computeAnnotationHistogramForChannel({
      loader: measurementLoader,
      points: annotation.points,
      channelIndex: annotationHistogramModal.channelIndex,
      domainMax: measurementDomainMax,
      binCount: 256,
      integerDomain: measurementIntegerValues,
      signal: controller.signal,
    })
      .then((histogram) => {
        if (!controller.signal.aborted) setAnnotationModalHistogram(histogram)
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
    annotationHistogramModal,
    annotationHistogramSignature,
  ])

  const clearAnnotationModalHistogram = useCallback(() => {
    setAnnotationModalHistogram(null)
  }, [])

  const copySelectedAnnotationHistogramCsv = useCallback(async (
    annotationId: string,
    channelIndices: number[],
  ) => {
    if (!image || !measurementLoader) return
    const annotation = annotationsRef.current.find(({ id }) => id === annotationId)
    if (!annotation || channelIndices.length === 0) return

    const sourceChannels = image.metadata?.Pixels?.Channels ?? []
    const histograms: ChannelHistogram[] = []
    for (const channelIndex of channelIndices) {
      histograms.push(
        await computeAnnotationHistogramForChannel({
          loader: measurementLoader,
          points: annotation.points,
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
      ...names.map((name) => `${annotation.name} (${name})`),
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

  const copyAnnotationHistogramCsv = useCallback(async (
    annotationId: string,
    channelIndex: number,
    onProgress?: (fraction: number) => void,
    signal?: AbortSignal,
  ) => {
    if (!image || !measurementLoader) return
    const annotation = annotationsRef.current.find(({ id }) => id === annotationId)
    if (!annotation) return

    const histogram = await computeAnnotationHistogramForChannel({
      loader: measurementLoader,
      points: annotation.points,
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
        annotation.name,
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
    const annotations = annotationsRef.current
    if (annotations.length === 0) return []

    const sourceChannels = image.metadata?.Pixels?.Channels ?? []
    const groups: AnnotationHistogramGroup[] = []
    for (const channelIndex of channelIndices) {
      const channelName =
        sourceChannels[channelIndex]?.Name ?? `Channel ${channelIndex}`
      const histograms: AnnotationHistogramGroup['annotations'] = []
      for (const annotation of annotations) {
        histograms.push({
          name: annotation.name,
          histogram: await computeAnnotationHistogramForChannel({
            loader: measurementLoader,
            points: annotation.points,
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
      if (!image || annotations.length === 0 || channelCount === 0) return null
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
        annotationCount: annotations.length,
        exportChannels: exportAllAnnotationHistograms,
      }
    }, [
      channelCount,
      exportAllAnnotationHistograms,
      image,
      annotations.length,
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
    clearAnnotationModalHistogram,
    copyPaneAnnotationHistograms,
    copyAnnotationHistogramCsv,
    copySelectedAnnotationHistogramCsv,
    measurementDomainMax,
    measurementIntegerValues,
    annotationModalHistogram,
  }
}
