import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MAX_VIV_CHANNELS } from '../constants'
import { COLOR_PALETTE, NAMED_CHANNEL_COLORS, hexToRgb } from '../lib/color'
import { getDomainMax } from '../lib/contrast'
import {
  buildDisplayTypeLoader,
  displayPixelTypeDomainMax,
  type DisplayPixelType,
  type DowncastWindow,
} from '../lib/downcast'
import {
  analyzeChannel,
  computeHistogramForChannel,
  type ChannelAnalysis,
  type ChannelHistogram,
} from '../lib/histogram'
import type { OmeLikeMetadata } from '../lib/imageLoaders/types'
import type { ImageSession } from './model/imageSession'

type VivSelection = { t: number; c: number; z: number }
type Rgb = [number, number, number]
type ContrastWindow = [number, number]
export type DisplayType = 'source' | DisplayPixelType
type DisplayConversionState = {
  sessionId: string
  targetType: DisplayPixelType
  windows: DowncastWindow[]
  sourceContrastLimits: ContrastWindow[]
}

const analysesBySession = new WeakMap<
  ImageSession,
  Map<number, Promise<ChannelAnalysis>>
>()

export type Channel = {
  index: number
  name: string
}

export type ChannelControls = {
  channels: Channel[]
  channelsVisible: boolean[]
  colors: Rgb[]
  contrastLimits: ContrastWindow[]
  histograms: (ChannelHistogram | null)[] | null
  displayLoader: ImageSession['loader'] | null
  displayType: DisplayType
  sourcePixelType: string
  loadedCount: number
  activeSelections: VivSelection[]
  activeColors: Rgb[]
  activeContrastLimits: ContrastWindow[]
  activeVisible: boolean[]
  canEnable: (index: number) => boolean
  toggleChannel: (index: number) => void
  setChannelColor: (index: number, hex: string) => void
  setChannelContrast: (
    index: number,
    edge: 'low' | 'high',
    value: number,
  ) => void
  resetChannelContrast: (index: number) => void
  // The whole representable range: 0 to the displayed type's maximum (255 for
  // RGB-named channels in the source type).
  setChannelContrastFullRange: (index: number) => void
  requestChannelAnalysis: (index: number) => void
  setDisplayType: (type: DisplayType) => void
}

function metadataFor(session: ImageSession): OmeLikeMetadata {
  return session.metadata as OmeLikeMetadata
}

function channelCount(metadata: OmeLikeMetadata): number {
  const value = Number(metadata.Pixels?.SizeC ?? 1)
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 1
}

function initialColor(
  metadata: OmeLikeMetadata,
  index: number,
): Rgb {
  const channel = metadata.Pixels?.Channels?.[index]
  const named = channel?.Name
    ? NAMED_CHANNEL_COLORS[channel.Name]
    : undefined
  if (named) return named
  if (channel?.Color) {
    return [channel.Color[0], channel.Color[1], channel.Color[2]]
  }
  return COLOR_PALETTE[index % COLOR_PALETTE.length]
}

function isRgbChannel(metadata: OmeLikeMetadata, index: number): boolean {
  const name = metadata.Pixels?.Channels?.[index]?.Name
  return name === 'Red' || name === 'Green' || name === 'Blue'
}

function normalizedWindow(
  window: ContrastWindow,
  edge: 'low' | 'high',
  value: number,
  minimumStep: number,
): ContrastWindow {
  const normalized = Math.max(
    0,
    minimumStep === 1 ? Math.trunc(value) : value,
  )
  if (edge === 'low') {
    return [normalized, Math.max(window[1], normalized + minimumStep)]
  }
  const high = Math.max(minimumStep, normalized)
  return [Math.min(window[0], high - minimumStep), high]
}

function integerWindow(window: ContrastWindow): ContrastWindow {
  const low = Math.max(0, Math.floor(window[0]))
  const high = Math.max(low + 1, Math.ceil(window[1]))
  return [low, high]
}

function analysisForSession(
  session: ImageSession,
  metadata: OmeLikeMetadata,
  channelIndex: number,
  domainMax: number,
): Promise<ChannelAnalysis> {
  let analyses = analysesBySession.get(session)
  if (!analyses) {
    analyses = new Map()
    analysesBySession.set(session, analyses)
  }
  const existing = analyses.get(channelIndex)
  if (existing) return existing
  const pixelType = (metadata.Pixels?.Type ?? 'uint16').toLowerCase()
  const rgb = isRgbChannel(metadata, channelIndex)
  const integerDomain =
    rgb || !['float', 'double', 'float32', 'float64'].includes(pixelType)
  const pending = analyzeChannel(
    session.loader[session.loader.length - 1],
    channelIndex,
    rgb ? 255 : domainMax,
    integerDomain,
    !rgb,
    session.analysis.signal,
  ).catch((error) => {
    // Failed work remains retryable; successful work is shared by mirrors.
    analyses?.delete(channelIndex)
    throw error
  })
  analyses.set(channelIndex, pending)
  return pending
}

// analysisEnabled holds back the pixel reads below until a pane first gets a
// viewer. Opening many images would otherwise read a raster for every channel
// of every tab at once, and OpenSlide's single FIFO queue would keep the front
// tab's tiles waiting behind them.
export function useChannels(
  session: ImageSession | null,
  analysisEnabled: boolean,
): ChannelControls {
  const [selections, setSelections] = useState<VivSelection[]>([])
  const [colors, setColors] = useState<Rgb[]>([])
  const [contrastLimits, setContrastLimits] = useState<ContrastWindow[]>([])
  const [automaticLimits, setAutomaticLimits] = useState<
    (ContrastWindow | null)[] | null
  >(null)
  const [histograms, setHistograms] = useState<
    (ChannelHistogram | null)[] | null
  >(null)
  const [requestedAnalysisChannels, setRequestedAnalysisChannels] =
    useState<ReadonlySet<number>>(() => new Set())
  const [displayConversionState, setDisplayConversionState] =
    useState<DisplayConversionState | null>(null)
  const [channelsVisible, setChannelsVisible] = useState<boolean[]>([])
  const [loadedChannels, setLoadedChannels] = useState<number[]>([])
  const manuallyEditedContrastRef = useRef<Set<number>>(new Set())
  const displayConversionRef = useRef(false)
  const visibleRef = useRef(channelsVisible)
  const loadedRef = useRef(loadedChannels)
  visibleRef.current = channelsVisible
  loadedRef.current = loadedChannels

  const metadata = session ? metadataFor(session) : null
  const sourcePixelType = (metadata?.Pixels?.Type ?? 'uint16').toLowerCase()
  const domainMax = getDomainMax(sourcePixelType)
  const displayConversionEnabled =
    session !== null && displayConversionState?.sessionId === session.id
  const displayType: DisplayType = displayConversionEnabled
    ? displayConversionState.targetType
    : 'source'
  const displayDomainMax = displayConversionEnabled
    ? displayPixelTypeDomainMax(displayConversionState.targetType)
    : domainMax
  const displayIsInteger = displayConversionEnabled
    ? displayConversionState.targetType !== 'float32'
    : !['float', 'double', 'float32', 'float64'].includes(sourcePixelType)
  const displayMinimumStep = displayIsInteger ? 1 : 0.000001
  displayConversionRef.current = displayConversionEnabled

  const requestChannelAnalysis = useCallback((index: number) => {
    setRequestedAnalysisChannels((current) => {
      if (current.has(index)) return current
      const next = new Set(current)
      next.add(index)
      return next
    })
  }, [])

  const analysisChannels = useMemo(
    () => Array.from(
      new Set([...loadedChannels, ...requestedAnalysisChannels]),
    ),
    [loadedChannels, requestedAnalysisChannels],
  )

  const displayLoader = useMemo(() => {
    if (!session) return null
    if (!displayConversionEnabled || !displayConversionState) {
      return session.loader
    }
    return buildDisplayTypeLoader(
      session.loader,
      displayConversionState.windows,
      displayConversionState.targetType,
    ) as ImageSession['loader']
  }, [displayConversionEnabled, displayConversionState, session])

  useEffect(() => {
    manuallyEditedContrastRef.current.clear()
    if (!session) {
      setSelections([])
      setColors([])
      setContrastLimits([])
      setAutomaticLimits(null)
      setHistograms(null)
      setDisplayConversionState(null)
      displayConversionRef.current = false
      setChannelsVisible([])
      setLoadedChannels([])
      setRequestedAnalysisChannels(new Set())
      return
    }

    const nextMetadata = metadataFor(session)
    const sizeC = channelCount(nextMetadata)
    const nextSelections = Array.from(
      { length: sizeC },
      (_, c) => ({ t: 0, c, z: 0 }),
    )
    const nextColors = Array.from(
      { length: sizeC },
      (_, index) => initialColor(nextMetadata, index),
    )
    const isRgb =
      sizeC === 3 &&
      ['Red', 'Green', 'Blue'].every(
        (name, index) =>
          nextMetadata.Pixels?.Channels?.[index]?.Name === name,
      )
    if (sizeC === 1) nextColors[0] = [255, 255, 255]

    const fallbackLimits = Array.from(
      { length: sizeC },
      (_, index) =>
        [
          0,
          isRgbChannel(nextMetadata, index) ? 255 : domainMax,
        ] as ContrastWindow,
    )
    const initiallyLoaded = isRgb ? [0, 1, 2] : [0]

    setSelections(nextSelections)
    setColors(nextColors)
    setContrastLimits(fallbackLimits)
    setAutomaticLimits(
      isRgb ? fallbackLimits : Array.from({ length: sizeC }, () => null),
    )
    setHistograms(Array.from({ length: sizeC }, () => null))
    setDisplayConversionState(null)
    displayConversionRef.current = false
    setChannelsVisible(
      Array.from({ length: sizeC }, (_, index) => isRgb || index === 0),
    )
    setLoadedChannels(initiallyLoaded)
    setRequestedAnalysisChannels(new Set(initiallyLoaded))
  }, [domainMax, session])

  // Analyze only loaded or explicitly inspected channels. Contrast and
  // histogram share one low-resolution raster read; mirrors share successful
  // source analysis through the ImageSession cache. Converted display work is
  // pane-local and aborts immediately when its mode or requested set changes.
  useEffect(() => {
    if (!analysisEnabled || !session || !displayLoader) return
    const nextMetadata = metadataFor(session)
    const sizeC = channelCount(nextMetadata)
    const sourcePixelType = (
      nextMetadata.Pixels?.Type ?? 'uint16'
    ).toLowerCase()
    const sourceIsInteger = ![
      'float',
      'double',
      'float32',
      'float64',
    ].includes(sourcePixelType)
    const channelsToAnalyze = analysisChannels.filter(
      (index) => index >= 0 && index < sizeC,
    )
    const controller = displayConversionEnabled
      ? new AbortController()
      : null
    let cancelled = false

    const run = async () => {
      for (const index of channelsToAnalyze) {
        if (cancelled) return
        try {
          if (displayConversionEnabled) {
            const histogram = await computeHistogramForChannel(
              displayLoader[displayLoader.length - 1],
              index,
              displayDomainMax,
              256,
              displayIsInteger,
              controller?.signal,
            )
            if (cancelled) return
            setHistograms((current) => {
              const next = current
                ? [...current]
                : Array.from({ length: sizeC }, () => null)
              next[index] = histogram
              return next
            })
            continue
          }

          const analysis = await analysisForSession(
            session,
            nextMetadata,
            index,
            domainMax,
          )
          if (cancelled) return
          const rgb = isRgbChannel(nextMetadata, index)
          const limit = rgb
            ? [0, 255] as ContrastWindow
            : sourceIsInteger
              ? integerWindow(analysis.contrastLimits)
              : analysis.contrastLimits
          setAutomaticLimits((current) => {
            const next = current
              ? [...current]
              : Array.from({ length: sizeC }, () => null)
            next[index] = limit
            return next
          })
          setHistograms((current) => {
            const next = current
              ? [...current]
              : Array.from({ length: sizeC }, () => null)
            next[index] = analysis.histogram
            return next
          })
          if (
            !displayConversionRef.current &&
            !manuallyEditedContrastRef.current.has(index)
          ) {
            setContrastLimits((current) => {
              const next = [...current]
              next[index] = limit
              return next
            })
          }
        } catch (error) {
          if (
            !cancelled &&
            !controller?.signal.aborted &&
            !session.analysis.signal.aborted
          ) {
            console.warn(`Unable to analyze channel ${index}:`, error)
          }
        }
      }
    }
    void run()
    return () => {
      cancelled = true
      controller?.abort()
    }
  }, [
    analysisChannels,
    analysisEnabled,
    displayConversionEnabled,
    displayDomainMax,
    displayIsInteger,
    displayLoader,
    domainMax,
    session,
  ])

  useEffect(() => {
    setHistograms(
      session
        ? Array.from(
            { length: channelCount(metadataFor(session)) },
            () => null,
          )
        : null,
    )
  }, [displayLoader, session])

  const channels = useMemo<Channel[]>(() => {
    if (!metadata) return []
    return Array.from({ length: channelCount(metadata) }, (_, index) => ({
      index,
      name: metadata.Pixels?.Channels?.[index]?.Name ?? `Channel ${index + 1}`,
    }))
  }, [metadata])

  const canEnable = useCallback((index: number) => {
    const visible = visibleRef.current
    const loaded = loadedRef.current
    // A channel is enableable when, in order:
    if (visible[index]) return true // already shown (no-op toggle target)
    if (loaded.includes(index)) return true // loaded but hidden — uniform-only flip
    if (loaded.length < MAX_VIV_CHANNELS) return true // a free Viv slot exists
    // All ten slots are taken: enabling requires replacing a hidden slot.
    return loaded.some((channel) => !visible[channel])
  }, [])

  const toggleChannel = useCallback((index: number) => {
    const visible = visibleRef.current
    const loaded = loadedRef.current
    if (!visible[index]) requestChannelAnalysis(index)
    if (visible[index]) {
      setChannelsVisible((current) => {
        const next = [...current]
        next[index] = false
        return next
      })
      return
    }
    if (loaded.includes(index)) {
      setChannelsVisible((current) => {
        const next = [...current]
        next[index] = true
        return next
      })
      return
    }
    if (loaded.length < MAX_VIV_CHANNELS) {
      setLoadedChannels((current) => [...current, index])
      setChannelsVisible((current) => {
        const next = [...current]
        next[index] = true
        return next
      })
      return
    }
    const replace = loaded.find((channel) => !visible[channel])
    if (replace === undefined) return
    setLoadedChannels((current) =>
      current.map((channel) => (channel === replace ? index : channel)),
    )
    setChannelsVisible((current) => {
      const next = [...current]
      next[replace] = false
      next[index] = true
      return next
    })
  }, [requestChannelAnalysis])

  const setChannelColor = useCallback((index: number, hex: string) => {
    setColors((current) => {
      const next = [...current]
      next[index] = hexToRgb(hex)
      return next
    })
  }, [])

  const setChannelContrast = useCallback(
    (index: number, edge: 'low' | 'high', value: number) => {
      if (!Number.isFinite(value) || value < 0) return
      if (!displayConversionEnabled) {
        manuallyEditedContrastRef.current.add(index)
      }
      setContrastLimits((current) => {
        const next = [...current]
        next[index] = normalizedWindow(
          current[index] ?? [0, displayDomainMax],
          edge,
          value,
          displayMinimumStep,
        )
        return next
      })
    },
    [displayConversionEnabled, displayDomainMax, displayMinimumStep],
  )

  const setChannelContrastFullRange = useCallback(
    (index: number) => {
      // A manual choice, like typing the limits: automatic estimates that
      // arrive later must not overwrite it.
      if (!displayConversionEnabled) {
        manuallyEditedContrastRef.current.add(index)
      }
      const high = !displayConversionEnabled &&
        session && isRgbChannel(metadataFor(session), index)
        ? 255
        : displayDomainMax
      setContrastLimits((current) => {
        const next = [...current]
        next[index] = [0, high]
        return next
      })
    },
    [displayConversionEnabled, displayDomainMax, session],
  )

  const resetChannelContrast = useCallback(
    (index: number) => {
      // A reset opts the channel back into automatic initialization if its
      // estimate is still pending.
      requestChannelAnalysis(index)
      manuallyEditedContrastRef.current.delete(index)
      setContrastLimits((current) => {
        const next = [...current]
        if (displayConversionEnabled) {
          next[index] = [0, displayDomainMax]
          return next
        }
        const resetHigh =
          session && isRgbChannel(metadataFor(session), index)
            ? 255
            : domainMax
        next[index] = automaticLimits?.[index] ?? [
          0,
          resetHigh,
        ]
        return next
      })
    },
    [
      automaticLimits,
      displayConversionEnabled,
      displayDomainMax,
      domainMax,
      requestChannelAnalysis,
      session,
    ],
  )

  const setDisplayType = useCallback((type: DisplayType) => {
    if (!session) return
    if (type === 'source') {
      if (!displayConversionState) return
      displayConversionRef.current = false
      setContrastLimits(displayConversionState.sourceContrastLimits)
      setDisplayConversionState(null)
      return
    }

    const sourceContrastLimits = displayConversionState
      ? displayConversionState.sourceContrastLimits
      : contrastLimits.map(
          ([low, high]) => [low, high] as ContrastWindow,
        )
    const windows = displayConversionState
      ? displayConversionState.windows
      : sourceContrastLimits.map(([min, max]) => ({ min, max }))
    displayConversionRef.current = true
    setDisplayConversionState({
      sessionId: session.id,
      targetType: type,
      sourceContrastLimits,
      windows,
    })
    const targetDomainMax = displayPixelTypeDomainMax(type)
    setContrastLimits(
      sourceContrastLimits.map(() => [0, targetDomainMax] as ContrastWindow),
    )
  }, [
    contrastLimits,
    displayConversionState,
    session,
  ])

  const loadedSlots = useMemo(
    () => loadedChannels.filter((index) => index < selections.length),
    [loadedChannels, selections.length],
  )
  const activeSelections = useMemo(
    () => loadedSlots.map((index) => selections[index]),
    [loadedSlots, selections],
  )
  const activeColors = useMemo(
    () => loadedSlots.map((index) => colors[index]),
    [colors, loadedSlots],
  )
  const activeContrastLimits = useMemo(
    () => loadedSlots.map((index) => contrastLimits[index]),
    [contrastLimits, loadedSlots],
  )
  const activeVisible = useMemo(
    // Show real pixels with the current window while auto-contrast finishes.
    // ReadyColorPaletteExtension suppresses missing per-tile channel data.
    () => loadedSlots.map((index) => channelsVisible[index] ?? false),
    [channelsVisible, loadedSlots],
  )

  return {
    channels,
    channelsVisible,
    colors,
    contrastLimits,
    histograms,
    displayLoader,
    displayType,
    sourcePixelType,
    loadedCount: loadedSlots.length,
    activeSelections,
    activeColors,
    activeContrastLimits,
    activeVisible,
    canEnable,
    toggleChannel,
    setChannelColor,
    setChannelContrast,
    resetChannelContrast,
    setChannelContrastFullRange,
    requestChannelAnalysis,
    setDisplayType,
  }
}
