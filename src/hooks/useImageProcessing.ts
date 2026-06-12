import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react'
import type { LoadedImage } from '../types'
import { getDomainMax } from '../lib/contrast'
import { buildDowncastLoader, type DowncastWindow } from '../lib/downcast'
import {
  buildMorphologyLoader,
  type MorphologyConfig,
} from '../lib/morphology'

type ContrastLimits = [number, number][]

type UseImageProcessingArgs = {
  image: LoadedImage | null
  contrastLimits: ContrastLimits
  setContrastLimits: Dispatch<SetStateAction<ContrastLimits>>
  channelsVisible: boolean[]
  setChannelsVisible: Dispatch<SetStateAction<boolean[]>>
  loadedChannels: number[]
}

export function useImageProcessing({
  image,
  contrastLimits,
  setContrastLimits,
  channelsVisible,
  setChannelsVisible,
  loadedChannels,
}: UseImageProcessingArgs) {
  // Downcast snapshots the current source-domain contrast windows and uses
  // them to produce a reversible uint8 view without mutating the raw loader.
  const [downcastEnabled, setDowncastEnabled] = useState(false)
  const [downcastWindows, setDowncastWindows] =
    useState<DowncastWindow[] | null>(null)
  const [preDowncastLimits, setPreDowncastLimits] =
    useState<ContrastLimits | null>(null)
  const [grayscaleEnabled, setGrayscaleEnabled] = useState(false)
  const [invertEnabled, setInvertEnabled] = useState(false)

  // Saved operations chain in order. Each dialog also owns one unsaved
  // preview that is wrapped outermost while its live-preview toggle is active.
  const [morphologyStack, setMorphologyStack] =
    useState<MorphologyConfig[]>([])
  const [morphologyPreview, setMorphologyPreview] =
    useState<MorphologyConfig | null>(null)
  const [thresholdPreview, setThresholdPreview] =
    useState<MorphologyConfig | null>(null)
  const [morphologyPreviewEnabled, setMorphologyPreviewEnabled] =
    useState(false)
  const [thresholdPreviewEnabled, setThresholdPreviewEnabled] =
    useState(false)
  const [morphologyOpen, setMorphologyOpen] = useState(false)
  const [thresholdingOpen, setThresholdingOpen] = useState(false)

  const downcastEnabledRef = useRef(downcastEnabled)
  const grayscaleEnabledRef = useRef(grayscaleEnabled)
  const channelsVisibleRef = useRef(channelsVisible)
  const loadedChannelsRef = useRef(loadedChannels)
  downcastEnabledRef.current = downcastEnabled
  grayscaleEnabledRef.current = grayscaleEnabled
  channelsVisibleRef.current = channelsVisible
  loadedChannelsRef.current = loadedChannels

  useEffect(() => {
    setMorphologyStack([])
    setMorphologyPreview(null)
    setThresholdPreview(null)
    setMorphologyPreviewEnabled(false)
    setThresholdPreviewEnabled(false)
    setMorphologyOpen(false)
    setThresholdingOpen(false)
    if (image) return

    setDowncastEnabled(false)
    setDowncastWindows(null)
    setPreDowncastLimits(null)
    setGrayscaleEnabled(false)
    setInvertEnabled(false)
  }, [image])

  // Histograms and automatic thresholds consume this loader so they include
  // downcast but exclude live morphology/threshold previews.
  const processingInputLoader = useMemo(() => {
    if (!image) return null
    if (downcastEnabled && downcastWindows) {
      return buildDowncastLoader(image.loader, downcastWindows)
    }
    return image.loader
  }, [downcastEnabled, downcastWindows, image])

  // Re-wrapping changes loader identity, which is Viv's tile-cache trigger.
  // Saved operations apply first, followed by each enabled unsaved preview.
  const activeLoader = useMemo(() => {
    if (!processingInputLoader) return null
    let loader = processingInputLoader
    if (morphologyPreviewEnabled || thresholdPreviewEnabled) {
      for (const operation of morphologyStack) {
        loader = buildMorphologyLoader(loader, operation)
      }
      if (morphologyPreviewEnabled && morphologyPreview) {
        loader = buildMorphologyLoader(loader, morphologyPreview)
      }
      if (thresholdPreviewEnabled && thresholdPreview) {
        loader = buildMorphologyLoader(loader, thresholdPreview)
      }
    }
    return loader
  }, [
    morphologyPreview,
    morphologyPreviewEnabled,
    morphologyStack,
    processingInputLoader,
    thresholdPreview,
    thresholdPreviewEnabled,
  ])

  const sourcePixelType: string =
    image?.metadata?.Pixels?.Type ?? 'uint16'
  const effectiveDomainMax = downcastEnabled
    ? 255
    : getDomainMax(sourcePixelType)
  const canDowncast = !!image && sourcePixelType !== 'uint8'

  const toggleDowncast = useCallback(() => {
    if (!image) return
    setDowncastEnabled((enabled) => {
      if (enabled) {
        if (preDowncastLimits) {
          setContrastLimits(preDowncastLimits)
        }
        setDowncastWindows(null)
        setPreDowncastLimits(null)
        return false
      }

      setPreDowncastLimits(contrastLimits)
      setDowncastWindows(
        contrastLimits.map(([min, max]) => ({ min, max })),
      )
      setContrastLimits(
        contrastLimits.map(() => [0, 255] as [number, number]),
      )
      return true
    })
  }, [contrastLimits, image, preDowncastLimits, setContrastLimits])

  const toggleGrayscale = useCallback(() => {
    const enabling = !grayscaleEnabledRef.current
    grayscaleEnabledRef.current = enabling
    if (enabling) {
      const visible = channelsVisibleRef.current
      const loaded = loadedChannelsRef.current
      const selected = visible.findIndex(Boolean)
      const keep = selected >= 0 ? selected : (loaded[0] ?? 0)
      setChannelsVisible((current) =>
        current.map((_, index) => index === keep),
      )
    }
    setGrayscaleEnabled(enabling)
  }, [setChannelsVisible])

  const toggleInvert = useCallback(() => {
    setInvertEnabled((enabled) => !enabled)
  }, [])

  const isDowncastEnabled = useCallback(
    () => downcastEnabledRef.current,
    [],
  )
  const isGrayscaleEnabled = useCallback(
    () => grayscaleEnabledRef.current,
    [],
  )

  const openMorphology = useCallback(() => {
    setMorphologyOpen(true)
  }, [])
  const closeMorphology = useCallback(() => {
    setMorphologyPreview(null)
    setMorphologyOpen(false)
  }, [])
  const openThresholding = useCallback(() => {
    setThresholdingOpen(true)
  }, [])
  const closeThresholding = useCallback(() => {
    setThresholdPreview(null)
    setThresholdingOpen(false)
  }, [])

  const changeMorphology = useCallback((config: MorphologyConfig | null) => {
    setMorphologyPreview(config)
  }, [])
  const saveMorphology = useCallback((config: MorphologyConfig) => {
    setMorphologyStack((current) => [...current, config])
    setMorphologyPreview(null)
  }, [])
  const changeThreshold = useCallback((config: MorphologyConfig | null) => {
    setThresholdPreview(config)
  }, [])
  const saveThreshold = useCallback((config: MorphologyConfig) => {
    setMorphologyStack((current) => [...current, config])
    setThresholdPreview(null)
  }, [])
  const resetMorphology = useCallback(() => {
    setMorphologyStack([])
    setMorphologyPreview(null)
    setThresholdPreview(null)
  }, [])

  return {
    activeLoader,
    canDowncast,
    changeMorphology,
    changeThreshold,
    closeMorphology,
    closeThresholding,
    downcastEnabled,
    effectiveDomainMax,
    grayscaleEnabled,
    invertEnabled,
    isDowncastEnabled,
    isGrayscaleEnabled,
    morphologyAppliedCount: morphologyStack.length,
    morphologyOpen,
    morphologyPreviewEnabled,
    openMorphology,
    openThresholding,
    preDowncastLimits,
    processingInputLoader,
    resetMorphology,
    saveMorphology,
    saveThreshold,
    setMorphologyPreviewEnabled,
    setThresholdPreviewEnabled,
    sourcePixelType,
    thresholdingOpen,
    thresholdPreviewEnabled,
    toggleDowncast,
    toggleGrayscale,
    toggleInvert,
  }
}
