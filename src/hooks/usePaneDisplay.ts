import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { MAX_VIV_CHANNELS } from '../constants'
import type { LoadedImage } from '../types'
import { COLOR_PALETTE, NAMED_CHANNEL_COLORS, hexToRgb } from '../lib/color'
import { estimateContrastLimits, getDomainMax } from '../lib/contrast'
import { buildDowncastLoader, type DowncastWindow } from '../lib/downcast'
import {
  computeFullResHistogramForChannel,
  computeHistogramsForChannels,
  histogramToCsv,
  type ChannelHistogram,
} from '../lib/histogram'
import {
  buildMorphologyLoader,
  type MorphologyConfig,
} from '../lib/morphology'

type ContrastLimits = [number, number][]
type VivSelection = { t: number; c: number; z: number }

export function usePaneDisplay(image: LoadedImage | null) {
  const [selections, setSelections] = useState<VivSelection[]>([])
  const [colors, setColors] = useState<[number, number, number][]>([])
  const [contrastLimits, setContrastLimits] = useState<ContrastLimits>([])
  const [channelsVisible, setChannelsVisible] = useState<boolean[]>([])
  // Loaded slots stay stable across visibility toggles. Hiding a channel only
  // flips Viv's shader uniform; loading a new channel is the operation that
  // changes selections and refetches tiles.
  const [loadedChannels, setLoadedChannels] = useState<number[]>([])
  const [renderTime, setRenderTime] = useState<number | null>(null)
  const [histograms, setHistograms] = useState<(ChannelHistogram | null)[]>([])
  const [histogramModalChannel, setHistogramModalChannel] =
    useState<number | null>(null)
  const [autoContrastLimits, setAutoContrastLimits] =
    useState<ContrastLimits | null>(null)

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

  const renderStartRef = useRef(0)
  const downcastEnabledRef = useRef(downcastEnabled)
  const grayscaleEnabledRef = useRef(grayscaleEnabled)
  const channelsVisibleRef = useRef(channelsVisible)
  const loadedChannelsRef = useRef(loadedChannels)
  const fullResCacheRef = useRef<Map<number, ChannelHistogram>>(new Map())
  downcastEnabledRef.current = downcastEnabled
  grayscaleEnabledRef.current = grayscaleEnabled
  channelsVisibleRef.current = channelsVisible
  loadedChannelsRef.current = loadedChannels

  const sourcePixelType: string = (
    image?.metadata?.Pixels?.Type ?? 'uint16'
  ).toLowerCase()
  const effectiveDomainMax = downcastEnabled
    ? 255
    : getDomainMax(sourcePixelType)
  const canDowncast = !!image && sourcePixelType !== 'uint8'
  const isEightBit = !!image && (sourcePixelType === 'uint8' || downcastEnabled)

  const visibleChannelIndices = useMemo(
    () =>
      channelsVisible
        .map((visible, index) => (visible ? index : -1))
        .filter((index) => index >= 0),
    [channelsVisible],
  )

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

  // Force image tiles to clear for one frame when image identity changes.
  // This layout effect must commit selections=[] before the passive
  // initialization effect repopulates it, otherwise Viv can retain the old
  // loader's best-available tiles across an image replacement.
  useLayoutEffect(() => {
    if (!image) return
    setSelections([])
  }, [image])

  useEffect(() => {
    if (!image) {
      setSelections([])
      setColors([])
      setContrastLimits([])
      setChannelsVisible([])
      setLoadedChannels([])
      setRenderTime(null)
      setHistograms([])
      setHistogramModalChannel(null)
      setAutoContrastLimits(null)
      return
    }

    const metadata = image.metadata
    const sizeC = metadata?.Pixels?.SizeC ?? 1
    const pixelType = metadata?.Pixels?.Type ?? 'uint16'
    const domainMax = getDomainMax(pixelType)
    const nextSelections: VivSelection[] = []
    const nextColors: [number, number, number][] = []
    const nextContrastLimits: ContrastLimits = []
    const namedRgb: boolean[] = []

    for (let channel = 0; channel < sizeC; channel++) {
      nextSelections.push({ t: 0, c: channel, z: 0 })
      const metadataChannel = metadata?.Pixels?.Channels?.[channel] as
        | {
            Color?: [number, number, number, number?]
            Name?: string
          }
        | undefined
      const namedColor = metadataChannel?.Name
        ? NAMED_CHANNEL_COLORS[metadataChannel.Name]
        : undefined
      if (namedColor) {
        nextColors.push(namedColor)
        nextContrastLimits.push([0, 255])
        namedRgb.push(true)
        continue
      }
      if (metadataChannel?.Color) {
        nextColors.push([
          metadataChannel.Color[0],
          metadataChannel.Color[1],
          metadataChannel.Color[2],
        ])
      } else {
        nextColors.push(
          COLOR_PALETTE[channel % COLOR_PALETTE.length] as [
            number,
            number,
            number,
          ],
        )
      }
      nextContrastLimits.push([0, domainMax])
      namedRgb.push(false)
    }

    if (sizeC === 1) {
      nextColors[0] = [255, 255, 255]
      nextContrastLimits[0] = [0, domainMax]
      namedRgb[0] = false
    }

    const isRgb =
      sizeC === 3 &&
      ['Red', 'Green', 'Blue'].every(
        (name, index) =>
          metadata?.Pixels?.Channels?.[index]?.Name === name,
      )
    setSelections(nextSelections)
    setColors(nextColors)
    setContrastLimits(nextContrastLimits)
    setChannelsVisible(
      Array.from({ length: sizeC }, (_, index) => isRgb || index === 0),
    )
    setLoadedChannels(isRgb ? [0, 1, 2] : [0])
    setRenderTime(null)
    renderStartRef.current = performance.now()

    // Passing only the lowest level avoids pinning the full loader array while
    // the asynchronous channel loop runs.
    const controller = new AbortController()
    estimateContrastLimits(
      image.loader[image.loader.length - 1],
      sizeC,
      domainMax,
      controller.signal,
    )
      .then((automatic) => {
        if (controller.signal.aborted) return
        const applied = nextContrastLimits.map((limit, channel) =>
          namedRgb[channel] ? limit : automatic[channel],
        )
        setAutoContrastLimits(applied)
        if (downcastEnabledRef.current) return
        setContrastLimits((current) =>
          current.map((limit, channel) =>
            namedRgb[channel] ? limit : automatic[channel],
          ),
        )
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          console.warn('auto-contrast failed:', error)
        }
      })
    return () => controller.abort()
  }, [image])

  // Histograms, annotation measurements, and automatic thresholds include the
  // selected image type cast but exclude morphology/threshold processing.
  // Keeping this loader separate from activeLoader prevents view-only filters
  // from changing measured pixel values.
  const processingInputLoader = useMemo(() => {
    if (!image) return null
    if (downcastEnabled && downcastWindows) {
      return buildDowncastLoader(image.loader, downcastWindows)
    }
    return image.loader
  }, [downcastEnabled, downcastWindows, image])

  // Re-wrapping changes loader identity, which is Viv's tile-cache trigger.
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

  useEffect(() => {
    if (!image || !processingInputLoader || selections.length === 0) {
      setHistograms([])
      return
    }
    const controller = new AbortController()
    const integerDomain =
      downcastEnabled ||
      (sourcePixelType !== 'float' && sourcePixelType !== 'double')
    computeHistogramsForChannels(
      processingInputLoader[processingInputLoader.length - 1],
      selections.length,
      effectiveDomainMax,
      256,
      integerDomain,
      controller.signal,
    )
      .then((nextHistograms) => {
        if (!controller.signal.aborted) setHistograms(nextHistograms)
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          console.warn('histogram failed:', error)
        }
      })
    return () => controller.abort()
  }, [
    downcastEnabled,
    effectiveDomainMax,
    image,
    processingInputLoader,
    selections.length,
    sourcePixelType,
  ])

  useEffect(() => {
    fullResCacheRef.current = new Map()
  }, [activeLoader])

  const onViewportLoad = useCallback(() => {
    if (renderTime === null && renderStartRef.current > 0) {
      setRenderTime(performance.now() - renderStartRef.current)
    }
  }, [renderTime])

  const toggleChannel = useCallback((index: number) => {
    const visible = channelsVisibleRef.current
    const loaded = loadedChannelsRef.current
    const showVisible = (channel: number, show: boolean) =>
      setChannelsVisible((current) => {
        const next = [...current]
        next[channel] = show
        return next
      })

    if (grayscaleEnabledRef.current) {
      if (visible[index]) return
      if (!loaded.includes(index)) {
        if (loaded.length < MAX_VIV_CHANNELS) {
          setLoadedChannels((current) => [...current, index])
        } else {
          const evicted = loaded.find((channel) => !visible[channel])
          if (evicted === undefined) return
          setLoadedChannels((current) =>
            current.map((channel) => (channel === evicted ? index : channel)),
          )
        }
      }
      setChannelsVisible((current) =>
        current.map((_, channel) => channel === index),
      )
      return
    }

    if (visible[index]) {
      showVisible(index, false)
      return
    }
    if (loaded.includes(index)) {
      showVisible(index, true)
      return
    }
    if (loaded.length < MAX_VIV_CHANNELS) {
      setLoadedChannels((current) => [...current, index])
      showVisible(index, true)
      return
    }
    const evicted = loaded.find((channel) => !visible[channel])
    if (evicted === undefined) return
    setLoadedChannels((current) =>
      current.map((channel) => (channel === evicted ? index : channel)),
    )
    setChannelsVisible((current) => {
      const next = [...current]
      next[evicted] = false
      next[index] = true
      return next
    })
  }, [])

  const setChannelColor = useCallback((index: number, hex: string) => {
    setColors((current) => {
      const next = [...current]
      next[index] = hexToRgb(hex)
      return next
    })
  }, [])

  const setChannelContrast = useCallback(
    (index: number, min: number, max: number) => {
      setContrastLimits((current) => {
        const next = [...current]
        next[index] = [min, max]
        return next
      })
    },
    [],
  )

  const resetChannelContrast = useCallback(
    (index: number) => {
      if (downcastEnabled) {
        setChannelContrast(index, 0, 255)
        return
      }
      const automatic = autoContrastLimits?.[index]
      setChannelContrast(
        index,
        automatic?.[0] ?? 0,
        automatic?.[1] ?? getDomainMax(sourcePixelType),
      )
    },
    [
      autoContrastLimits,
      downcastEnabled,
      setChannelContrast,
      sourcePixelType,
    ],
  )

  const toggleDowncast = useCallback(() => {
    if (!image) return
    setDowncastEnabled((enabled) => {
      if (enabled) {
        if (preDowncastLimits) setContrastLimits(preDowncastLimits)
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
  }, [contrastLimits, image, preDowncastLimits])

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
  }, [])

  const toggleInvert = useCallback(() => {
    setInvertEnabled((enabled) => !enabled)
  }, [])

  const openMorphology = useCallback(() => setMorphologyOpen(true), [])
  const closeMorphology = useCallback(() => {
    setMorphologyPreview(null)
    setMorphologyOpen(false)
  }, [])
  const openThresholding = useCallback(() => setThresholdingOpen(true), [])
  const closeThresholding = useCallback(() => {
    setThresholdPreview(null)
    setThresholdingOpen(false)
  }, [])
  const changeMorphology = useCallback(
    (config: MorphologyConfig | null) => setMorphologyPreview(config),
    [],
  )
  const saveMorphology = useCallback((config: MorphologyConfig) => {
    setMorphologyStack((current) => [...current, config])
    setMorphologyPreview(null)
  }, [])
  const changeThreshold = useCallback(
    (config: MorphologyConfig | null) => setThresholdPreview(config),
    [],
  )
  const saveThreshold = useCallback((config: MorphologyConfig) => {
    setMorphologyStack((current) => [...current, config])
    setThresholdPreview(null)
  }, [])
  const resetMorphology = useCallback(() => {
    setMorphologyStack([])
    setMorphologyPreview(null)
    setThresholdPreview(null)
  }, [])

  const copyFullResHistogramCsv = useCallback(
    async (
      channelIndex: number,
      onProgress?: (fraction: number) => void,
      signal?: AbortSignal,
    ) => {
      if (!activeLoader) return
      let histogram = fullResCacheRef.current.get(channelIndex)
      if (!histogram) {
        const integerDomain =
          downcastEnabled ||
          (sourcePixelType !== 'float' && sourcePixelType !== 'double')
        histogram = await computeFullResHistogramForChannel(
          activeLoader,
          channelIndex,
          effectiveDomainMax,
          256,
          integerDomain,
          signal,
          (done, total) => onProgress?.(total > 0 ? done / total : 0),
        )
        if (signal?.aborted) return
        fullResCacheRef.current.set(channelIndex, histogram)
      } else {
        onProgress?.(1)
      }
      const channelName =
        image?.metadata?.Pixels?.Channels?.[channelIndex]?.Name ??
        `Channel ${channelIndex}`
      await navigator.clipboard.writeText(
        histogramToCsv(histogram, channelName),
      )
    },
    [
      activeLoader,
      downcastEnabled,
      effectiveDomainMax,
      image,
      sourcePixelType,
    ],
  )

  // Keep selection-array identity stable across color/contrast/visibility
  // changes because Viv includes selections in its tile-cache trigger.
  const loadedSlots = useMemo(
    () => loadedChannels.filter((index) => index < selections.length),
    [loadedChannels, selections],
  )
  const activeSelections = useMemo(
    () => loadedSlots.map((index) => selections[index]),
    [loadedSlots, selections],
  )
  const activeColors = useMemo(
    () =>
      grayscaleEnabled
        ? loadedSlots.map(() => [255, 255, 255] as [number, number, number])
        : loadedSlots.map((index) => colors[index]),
    [colors, grayscaleEnabled, loadedSlots],
  )
  const activeContrastLimits = useMemo(
    () => loadedSlots.map((index) => contrastLimits[index]),
    [contrastLimits, loadedSlots],
  )
  const activeVisible = useMemo(
    () => loadedSlots.map((index) => channelsVisible[index] ?? false),
    [channelsVisible, loadedSlots],
  )

  return {
    activeCount: channelsVisible.reduce(
      (count, visible) => count + (visible ? 1 : 0),
      0,
    ),
    activeColors,
    activeContrastLimits,
    activeLoader,
    activeSelections,
    activeVisible,
    autoContrastLimits,
    canDowncast,
    changeMorphology,
    changeThreshold,
    channelsVisible,
    closeMorphology,
    closeThresholding,
    colors,
    contrastLimits,
    copyFullResHistogramCsv,
    downcastEnabled,
    effectiveDomainMax,
    grayscaleEnabled,
    histogramModalChannel,
    histograms,
    invertEnabled,
    isEightBit,
    morphologyAppliedCount: morphologyStack.length,
    morphologyOpen,
    morphologyPreviewEnabled,
    onViewportLoad,
    openMorphology,
    openThresholding,
    preDowncastLimits,
    processingInputLoader,
    renderTime,
    resetChannelContrast,
    resetMorphology,
    saveMorphology,
    saveThreshold,
    selectionCount: selections.length,
    setChannelColor,
    setChannelContrast,
    setHistogramModalChannel,
    setMorphologyPreviewEnabled,
    setThresholdPreviewEnabled,
    sourcePixelType,
    thresholdingOpen,
    thresholdPreviewEnabled,
    toggleChannel,
    toggleDowncast,
    toggleGrayscale,
    toggleInvert,
    visibleChannelIndices,
  }
}
