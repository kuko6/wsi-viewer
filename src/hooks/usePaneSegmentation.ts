import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  ImageAnnotation,
  LoadedImage,
  LoadedSegmentation,
  PickedSegmentation,
  SegmentationColorMode,
  SegmentationFillMode,
  SegmentationMode,
} from '../types'
import { annotationsFromGeoJson } from '../lib/annotationExport'
import {
  buildGeoJsonSegmentation,
  DEFAULT_SEGMENTATION_COLOR,
  enumerateSegmentationClasses,
  partitionGeoJsonFeatures,
  readGeoJsonFeatureCollection,
  type SegmentationSource,
} from '../lib/geojson'
import { releaseSegmentation } from '../lib/imageLifecycle'

type QueuedSegmentationLoad = {
  source: SegmentationSource
  loader: LoadedImage['loader']
}

type UsePaneSegmentationArgs = {
  image: LoadedImage | null
  pendingSource?: SegmentationSource
  isImageLoading: boolean
  replacingImage: boolean
  onPendingSourceConsumed: () => void
  onImportAnnotations: (annotations: ImageAnnotation[]) => void
}

export function usePaneSegmentation({
  image,
  pendingSource,
  isImageLoading,
  replacingImage,
  onPendingSourceConsumed,
  onImportAnnotations,
}: UsePaneSegmentationArgs) {
  const [segmentation, setSegmentation] = useState<LoadedSegmentation | null>(null)
  const [visible, setVisible] = useState(true)
  const [mode, setMode] = useState<SegmentationMode>('cell')
  const [colorMode, setColorMode] =
    useState<SegmentationColorMode>('class')
  const [singleColor, setSingleColor] =
    useState<[number, number, number]>(DEFAULT_SEGMENTATION_COLOR)
  const [classOverrides, setClassOverrides] =
    useState<Record<string, [number, number, number]>>({})
  const [fillMode, setFillMode] =
    useState<SegmentationFillMode>('outline')
  const [opacity, setOpacity] = useState(1)
  const [picked, setPicked] = useState<PickedSegmentation | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [queuedLoad, setQueuedLoad] =
    useState<QueuedSegmentationLoad | null>(null)

  const generationRef = useRef(0)
  const imageRef = useRef(image)
  useLayoutEffect(() => {
    imageRef.current = image
  }, [image])

  const classes = useMemo(
    () =>
      segmentation
        ? enumerateSegmentationClasses(segmentation.data.features)
        : [],
    [segmentation],
  )

  // deck.gl can retain internal tessellator references after a layer diff.
  // Empty the previous segmentation's typed arrays whenever it is replaced so
  // surviving layer state cannot pin the full binary geometry.
  useEffect(() => {
    return () => {
      if (segmentation) releaseSegmentation(segmentation)
    }
  }, [segmentation])

  useEffect(() => {
    generationRef.current++
    if (image) return
    setSegmentation(null)
    setLoading(false)
    setQueuedLoad(null)
    setError(null)
    setPicked(null)
  }, [image])

  useEffect(() => {
    const generation = generationRef
    return () => {
      generation.current++
    }
  }, [])

  const invalidate = useCallback(() => {
    generationRef.current++
    setQueuedLoad(null)
    setLoading(false)
  }, [])

  const prepareForImageLoad = useCallback(() => {
    generationRef.current++
    setQueuedLoad(null)
    setLoading(false)
    setSegmentation(null)
    setError(null)
  }, [])

  const queueForImage = useCallback((
    source: SegmentationSource,
    loader: LoadedImage['loader'],
  ) => {
    setQueuedLoad({ source, loader })
  }, [])

  const clear = useCallback(() => {
    generationRef.current++
    setQueuedLoad(null)
    setLoading(false)
    setSegmentation(null)
    setError(null)
    setPicked(null)
  }, [])

  const load = useCallback(
    async (
      source: SegmentationSource,
      expectedLoader?: LoadedImage['loader'],
    ) => {
      const targetLoader = expectedLoader ?? imageRef.current?.loader
      if (!targetLoader) return
      const generation = ++generationRef.current
      setLoading(true)
      setError(null)
      try {
        const start = performance.now()
        const { data, fileName } = await readGeoJsonFeatureCollection(source)
        if (
          generation !== generationRef.current ||
          imageRef.current?.loader !== targetLoader
        ) {
          return
        }

        const { annotations, segmentations } = partitionGeoJsonFeatures(data)
        const importedAnnotations = annotationsFromGeoJson(annotations)
        if (importedAnnotations.length > 0) onImportAnnotations(importedAnnotations)

        if (segmentations.length > 0) {
          const loaded = buildGeoJsonSegmentation(
            { type: 'FeatureCollection', features: segmentations },
            fileName,
            start,
          )
          if (
            generation !== generationRef.current ||
            imageRef.current?.loader !== targetLoader
          ) {
            releaseSegmentation(loaded)
            return
          }
          setSegmentation(loaded)
          setVisible(true)
          setMode('cell')
          setColorMode('class')
          setSingleColor(DEFAULT_SEGMENTATION_COLOR)
          setClassOverrides({})
          setFillMode('outline')
          setOpacity(1)
          setPicked(null)
        }

        if (importedAnnotations.length === 0 && segmentations.length === 0) {
          throw new Error('GeoJSON contains no supported polygon features')
        }
      } catch (loadError) {
        if (generation !== generationRef.current) return
        console.error(loadError)
        setError(
          loadError instanceof Error
            ? loadError.message
            : 'Failed to load GeoJSON',
        )
      } finally {
        if (generation === generationRef.current) setLoading(false)
      }
    },
    [onImportAnnotations],
  )

  // A GeoJSON paired with an image replacement is held until that exact
  // loader is committed. This prevents it from being parsed against the
  // outgoing image during the two-frame deck.gl teardown.
  useEffect(() => {
    if (
      !queuedLoad ||
      !image ||
      image.loader !== queuedLoad.loader
    ) {
      return
    }
    setQueuedLoad(null)
    void load(queuedLoad.source, queuedLoad.loader)
  }, [image, load, queuedLoad])

  useEffect(() => {
    if (
      !image ||
      !pendingSource ||
      isImageLoading ||
      replacingImage ||
      queuedLoad
    ) {
      return
    }
    void load(pendingSource, image.loader)
    onPendingSourceConsumed()
  }, [
    image,
    isImageLoading,
    load,
    onPendingSourceConsumed,
    pendingSource,
    queuedLoad,
    replacingImage,
  ])

  const toggleVisible = useCallback(() => {
    setVisible((current) => !current)
  }, [])

  const setClassOverride = useCallback((
    key: string,
    color: [number, number, number] | null,
  ) => {
    setClassOverrides((current) =>
      color === null
        ? Object.fromEntries(
            Object.entries(current).filter(([currentKey]) => currentKey !== key),
          )
        : { ...current, [key]: color },
    )
  }, [])

  return {
    segmentation,
    visible,
    mode,
    colorMode,
    singleColor,
    classOverrides,
    classes,
    fillMode,
    opacity,
    picked,
    loading,
    error,
    clear,
    invalidate,
    load,
    prepareForImageLoad,
    queueForImage,
    setClassOverride,
    setColorMode,
    setFillMode,
    setMode,
    setOpacity,
    setPicked,
    setSingleColor,
    toggleVisible,
  }
}
