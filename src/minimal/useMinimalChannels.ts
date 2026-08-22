import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MAX_VIV_CHANNELS } from '../constants'
import { COLOR_PALETTE, NAMED_CHANNEL_COLORS, hexToRgb } from '../lib/color'
import { estimateContrastLimits, getDomainMax } from '../lib/contrast'
import type { OmeLikeMetadata } from '../lib/imageLoaders/types'
import type { ImageSession } from './model/imageSession'

type VivSelection = { t: number; c: number; z: number }
type Rgb = [number, number, number]
type ContrastWindow = [number, number]

const automaticLimitsBySession = new WeakMap<
  ImageSession,
  Promise<ContrastWindow[]>
>()

export type MinimalChannel = {
  index: number
  name: string
}

export type MinimalChannelControls = {
  channels: MinimalChannel[]
  channelsVisible: boolean[]
  colors: Rgb[]
  contrastLimits: ContrastWindow[]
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
): ContrastWindow {
  const integer = Math.max(0, Math.trunc(value))
  if (edge === 'low') {
    return [integer, Math.max(window[1], integer + 1)]
  }
  const high = Math.max(1, integer)
  return [Math.min(window[0], high - 1), high]
}

function integerWindow(window: ContrastWindow): ContrastWindow {
  const low = Math.max(0, Math.floor(window[0]))
  const high = Math.max(low + 1, Math.ceil(window[1]))
  return [low, high]
}

function automaticLimitsForSession(
  session: ImageSession,
  sizeC: number,
  domainMax: number,
): Promise<ContrastWindow[]> {
  const existing = automaticLimitsBySession.get(session)
  if (existing) return existing
  const pending = estimateContrastLimits(
    session.loader[session.loader.length - 1],
    sizeC,
    domainMax,
    session.analysis.signal,
  )
  automaticLimitsBySession.set(session, pending)
  return pending
}

export function useMinimalChannels(
  session: ImageSession | null,
): MinimalChannelControls {
  const [selections, setSelections] = useState<VivSelection[]>([])
  const [colors, setColors] = useState<Rgb[]>([])
  const [contrastLimits, setContrastLimits] = useState<ContrastWindow[]>([])
  const [automaticLimits, setAutomaticLimits] = useState<
    ContrastWindow[] | null
  >(null)
  const [channelsVisible, setChannelsVisible] = useState<boolean[]>([])
  const [loadedChannels, setLoadedChannels] = useState<number[]>([])
  const manuallyEditedContrastRef = useRef<Set<number>>(new Set())
  const visibleRef = useRef(channelsVisible)
  const loadedRef = useRef(loadedChannels)
  visibleRef.current = channelsVisible
  loadedRef.current = loadedChannels

  const metadata = session ? metadataFor(session) : null
  const pixelType = metadata?.Pixels?.Type ?? 'uint16'
  const domainMax = getDomainMax(pixelType)

  useEffect(() => {
    manuallyEditedContrastRef.current.clear()
    if (!session) {
      setSelections([])
      setColors([])
      setContrastLimits([])
      setAutomaticLimits(null)
      setChannelsVisible([])
      setLoadedChannels([])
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
    setAutomaticLimits(null)
    setChannelsVisible(
      Array.from({ length: sizeC }, (_, index) => isRgb || index === 0),
    )
    setLoadedChannels(initiallyLoaded)

    if (isRgb) {
      // There is nothing useful to estimate for a display-ready RGB image:
      // every component uses the full byte range by definition.
      setAutomaticLimits(fallbackLimits)
      return
    }

    let cancelled = false
    automaticLimitsForSession(session, sizeC, domainMax)
      .then((automatic) => {
        if (cancelled) return
        // RGB display channels are byte-valued even when their container
        // metadata reports a wider source type. Auto-contrast must not turn
        // their canonical 0-255 window into an arbitrary percentile range.
        const applied = automatic.map((limit, index) =>
          isRgbChannel(nextMetadata, index)
            ? fallbackLimits[index]
            : integerWindow(limit),
        )
        setAutomaticLimits(applied)
        setContrastLimits((current) =>
          applied.map((limit, index) =>
            // Contrast estimation can finish after the user has already
            // adjusted a channel. Initialize only untouched channels while
            // retaining every estimate above so Reset can still restore it.
            manuallyEditedContrastRef.current.has(index)
              ? current[index] ?? fallbackLimits[index]
              : limit,
          ),
        )
      })
      .catch((error) => {
        if (!cancelled && !session.analysis.signal.aborted) {
          console.warn('Unable to estimate channel contrast:', error)
        }
      })

    return () => {
      cancelled = true
    }
  }, [domainMax, session])

  const channels = useMemo<MinimalChannel[]>(() => {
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
  }, [])

  const setChannelColor = useCallback((index: number, hex: string) => {
    setColors((current) => {
      const next = [...current]
      next[index] = hexToRgb(hex)
      return next
    })
  }, [])

  const setChannelContrast = useCallback(
    (index: number, edge: 'low' | 'high', value: number) => {
      if (!Number.isSafeInteger(value) || value < 0) return
      manuallyEditedContrastRef.current.add(index)
      setContrastLimits((current) => {
        const next = [...current]
        next[index] = normalizedWindow(
          current[index] ?? [0, domainMax],
          edge,
          value,
        )
        return next
      })
    },
    [domainMax],
  )

  const resetChannelContrast = useCallback(
    (index: number) => {
      // A reset opts the channel back into automatic initialization if its
      // estimate is still pending.
      manuallyEditedContrastRef.current.delete(index)
      setContrastLimits((current) => {
        const next = [...current]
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
    [automaticLimits, domainMax, session],
  )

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
    () => loadedSlots.map((index) => channelsVisible[index] ?? false),
    [channelsVisible, loadedSlots],
  )

  return {
    channels,
    channelsVisible,
    colors,
    contrastLimits,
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
  }
}
