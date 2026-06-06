import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { getDefaultInitialViewState } from '@hms-dbmi/viv'
import { MAX_VIV_CHANNELS } from '../constants'
import type {
  LoadedImage,
  LoadedSegmentation,
  PickedSegmentation,
  SegmentationColorMode,
  SegmentationFillMode,
  SegmentationMode,
} from '../types'
import { COLOR_PALETTE, NAMED_CHANNEL_COLORS, hexToRgb } from '../lib/color'
import { estimateContrastLimits, getDomainMax } from '../lib/contrast'
import { loadAnyTiff, type TiffSource } from '../lib/loaders'
import { releaseLoaderArray, releaseSegmentation } from '../lib/imageLifecycle'
import {
  DEFAULT_SEGMENTATION_COLOR,
  enumerateSegmentationClasses,
  loadGeoJsonSegmentation,
  type SegmentationSource,
} from '../lib/geojson'
import { buildDowncastLoader, type DowncastWindow } from '../lib/downcast'
import { buildMorphologyLoader, type MorphologyConfig } from '../lib/morphology'
import {
  computeFullResHistogramForChannel,
  computeHistogramsForChannels,
  histogramToCsv,
  type ChannelHistogram,
} from '../lib/histogram'
import {
  onMenuEvent,
  removePaneMenuState,
  reportPaneMenuState,
} from '../lib/menuBridge'
import { LowDprViewer } from './LowDprViewer'
import { ControlsPanel } from './ControlsPanel'
import { SegmentationInspector } from './SegmentationInspector'
import { HistogramModal } from './HistogramModal'
import { MorphologyModal } from './MorphologyModal'

const PANE_DRAG_MIME = 'application/x-pane-id'

export function Pane(props: {
  paneId: string
  image: LoadedImage | null
  setImage: (img: LoadedImage | null, opts?: { mirror?: boolean }) => void
  otherPanes: LoadedImage[]
  paneLabel: string | null
  viewState: any | null
  flex: number
  // Whether this pane is the active (last-clicked) one, and whether to show
  // the active highlight at all (suppressed when there's only one pane).
  isActive: boolean
  showActive: boolean
  onActivate: () => void
  pendingFile?: TiffSource
  pendingSegmentationFile?: SegmentationSource
  onLoadFiles: (files: File[]) => void
  onPendingFileConsumed: () => void
  onPendingSegmentationFileConsumed: () => void
  onViewStateChange: (vs: any) => void
  onComputedViewState: (vs: any) => void
  onSplit: () => void
  onSwap: (otherId: string) => void
  onClosePane?: () => void
}) {
  const {
    paneId,
    image,
    setImage,
    otherPanes,
    paneLabel,
    viewState,
    flex,
    isActive,
    showActive,
    onActivate,
    pendingFile,
    pendingSegmentationFile,
    onLoadFiles,
    onPendingFileConsumed,
    onPendingSegmentationFileConsumed,
    onViewStateChange,
    onComputedViewState,
    onSplit,
    onSwap,
    onClosePane,
  } = props

  const [selections, setSelections] = useState<any[]>([])
  const [colors, setColors] = useState<[number, number, number][]>([])
  const [contrastLimits, setContrastLimits] = useState<[number, number][]>([])
  const [channelsVisible, setChannelsVisible] = useState<boolean[]>([])
  // The channels actually handed to Viv (its "loaded slots"). Held stable
  // across visibility toggles: hiding a channel leaves its slot in place and
  // only flips `channelsVisible`, which is a shader uniform — so Viv does an
  // in-place update instead of a tile reload. A slot is added the first time a
  // channel is shown and only evicted when a brand-new channel needs room past
  // MAX_VIV_CHANNELS. This is what stops the blank-tile refill on toggle: see
  // toggleChannel and the active* memos below.
  const [loadedChannels, setLoadedChannels] = useState<number[]>([])
  const [renderTime, setRenderTime] = useState<number | null>(null)
  const [segmentation, setSegmentation] = useState<LoadedSegmentation | null>(null)
  const [segmentationVisible, setSegmentationVisible] = useState(true)
  const [segmentationMode, setSegmentationMode] = useState<SegmentationMode>('cell')
  const [segmentationColorMode, setSegmentationColorMode] = useState<SegmentationColorMode>('class')
  const [segmentationSingleColor, setSegmentationSingleColor] =
    useState<[number, number, number]>(DEFAULT_SEGMENTATION_COLOR)
  const [segmentationClassOverrides, setSegmentationClassOverrides] =
    useState<Record<string, [number, number, number]>>({})
  const [segmentationFillMode, setSegmentationFillMode] = useState<SegmentationFillMode>('outline')
  const [segmentationOpacity, setSegmentationOpacity] = useState(1)
  const [pickedSegmentation, setPickedSegmentation] = useState<PickedSegmentation | null>(null)
  const [histograms, setHistograms] = useState<(ChannelHistogram | null)[]>([])
  const [histogramModalChannel, setHistogramModalChannel] = useState<number | null>(null)
  // When downcast is on we render an in-memory uint8 loader that bakes the
  // snapshotted contrast windows into the pixel data. preDowncastLimits is
  // restored when the user toggles back off so the original uint16 view picks
  // up exactly where it left off.
  const [downcastEnabled, setDowncastEnabled] = useState(false)
  const [downcastWindows, setDowncastWindows] = useState<DowncastWindow[] | null>(null)
  const [preDowncastLimits, setPreDowncastLimits] = useState<[number, number][] | null>(null)
  // The auto-estimated "optimized" contrast windows per channel. Held so the
  // Reset button in the histogram window can put a channel back to its first
  // good guess after the user has dragged the markers around.
  const [autoContrastLimits, setAutoContrastLimits] = useState<[number, number][] | null>(null)
  // Morphology view filter, opened from the native menu (Image ▸ Morphology…).
  // `morphologyStack` is the in-memory list of *saved* ops, baked one on top of
  // the next so you can stack (e.g. close then threshold). `morphologyPreview`
  // is the unsaved op currently being tuned, drawn on top of the stack. Both are
  // applied as loader wrappers after downcast; see activeLoader. Reset clears
  // the stack back to the original.
  const [morphologyStack, setMorphologyStack] = useState<MorphologyConfig[]>([])
  const [morphologyPreview, setMorphologyPreview] = useState<MorphologyConfig | null>(null)
  const [morphologyOpen, setMorphologyOpen] = useState(false)

  // Recomputed only when the segmentation changes; passed to the controls so
  // the user can override individual classes. The list is sorted by count so
  // the most common phenotypes show up first.
  const segmentationClasses = useMemo(
    () => (segmentation ? enumerateSegmentationClasses(segmentation.data.features) : []),
    [segmentation],
  )
  const [segmentationError, setSegmentationError] = useState<string | null>(null)
  const [segmentationLoading, setSegmentationLoading] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  // True only during the brief teardown gap of an image *replace* (see
  // loadFile): the image is momentarily null but we don't want the empty-pane
  // dropzone to flash — the gap should read as a normal load transition.
  const [replacing, setReplacing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [reorderTarget, setReorderTarget] = useState(false)
  const [isDragSource, setIsDragSource] = useState(false)
  const [dims, setDims] = useState({ width: 0, height: 0 })
  const [controlsOpen, setControlsOpen] = useState(true)

  const containerRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const renderStartRef = useRef(0)
  const loadGenerationRef = useRef(0)
  // Consulted inside the async auto-contrast resolution to discard a stale
  // estimate if the user toggled downcast on while it was in flight — we want
  // [0, 255] from the toggle, not the original-range estimate.
  const downcastEnabledRef = useRef(false)
  useEffect(() => {
    downcastEnabledRef.current = downcastEnabled
  }, [downcastEnabled])

  // toggleChannel reads the current visibility + loaded-slot sets through refs
  // so its identity stays stable for the memoized controls (no resubscribe per
  // toggle), while still deciding based on up-to-date values.
  const channelsVisibleRef = useRef(channelsVisible)
  const loadedChannelsRef = useRef(loadedChannels)
  useEffect(() => {
    channelsVisibleRef.current = channelsVisible
  }, [channelsVisible])
  useEffect(() => {
    loadedChannelsRef.current = loadedChannels
  }, [loadedChannels])

  // When `segmentation` is swapped to a different one (or to null, including on
  // pane unmount), release the *previous* one's binary buffers. deck.gl's
  // diff finalizes the GeoJsonLayer's surface state, but its internal
  // SolidPolygonLayer/PathLayer tesselator output can survive and pin the
  // Float32Array positions. Zeroing those out makes the survivors point at
  // empty buffers instead of MB of polygon data.
  useEffect(() => {
    return () => {
      if (segmentation) releaseSegmentation(segmentation)
    }
  }, [segmentation])

  useEffect(() => {
    return () => {
      loadGenerationRef.current++
    }
  }, [])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    // ResizeObserver fires between layout and paint. Deck.gl's own RO resizes
    // the WebGL canvas to fit the container in the same window, but our
    // DetailView's pixel width/height come from React state. Without
    // flushSync, React batches the dims update for the next frame, so for one
    // paint deck.gl renders the view at the *old* pixel size inside the
    // *new* canvas — visible as a black-bar / cropped-image blink during a
    // divider drag. Committing synchronously aligns the two.
    const obs = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      flushSync(() => {
        setDims((prev) => (prev.width === width && prev.height === height ? prev : { width, height }))
      })
    })
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  // Compute initial view state (used by viewer and reported to App so
  // delta-sync has a baseline before the user has interacted).
  const initialViewState = useMemo(() => {
    if (!image || dims.width === 0 || dims.height === 0) return null
    return getDefaultInitialViewState(
      image.loader,
      { height: dims.height, width: dims.width },
      0.5,
    )
  }, [image, dims.width, dims.height])

  useEffect(() => {
    if (initialViewState && viewState === null) {
      onComputedViewState(initialViewState)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialViewState])

  // Force the image tiles to clear for one frame when the image identity
  // changes. Our viewer is a persistent mount (see LowDprViewer mount comment),
  // so replacing the image is a deck.gl layer *diff*, not a remount. Viv's image
  // layer uses refinementStrategy 'best-available' (opacity 1), which keeps
  // painting the previous loader's cached tiles until the new ones arrive — and
  // when the replacement image is the same size, the viewport never changes, so
  // deck.gl can skip the repaint and leave the old image on screen until a zoom
  // nudge. Emptying `selections` makes MultiscaleImageLayer.getTileData
  // short-circuit to null, dropping the stale tiles; the reinit effect below
  // then repopulates selections, forcing a fresh fetch against the new loader.
  //
  // This must be a *layout* effect: its setSelections([]) commits as its own
  // paint before the passive reinit effect repopulates. If both were passive
  // effects React would batch them and `selections` would never actually reach
  // [] in a committed frame, so nothing would clear.
  useLayoutEffect(() => {
    if (!image) return
    setSelections([])
  }, [image])

  // Initialize per-pane channel state whenever the image identity changes.
  useEffect(() => {
    if (!image) {
      setSelections([])
      setColors([])
      setContrastLimits([])
      setChannelsVisible([])
      setLoadedChannels([])
      setRenderTime(null)
      setSegmentation(null)
      setSegmentationError(null)
      setPickedSegmentation(null)
      setHistograms([])
      setHistogramModalChannel(null)
      setDowncastEnabled(false)
      setDowncastWindows(null)
      setPreDowncastLimits(null)
      setAutoContrastLimits(null)
      setMorphologyStack([])
      setMorphologyPreview(null)
      setMorphologyOpen(false)
      return
    }
    const meta = image.metadata
    const sizeC = meta?.Pixels?.SizeC ?? 1
    const pixelType = meta?.Pixels?.Type ?? 'uint16'
    const domainMax = getDomainMax(pixelType)

    const newSelections: any[] = []
    const newColors: [number, number, number][] = []
    const newContrastLimits: [number, number][] = []
    const namedRgb: boolean[] = []

    for (let c = 0; c < sizeC; c++) {
      newSelections.push({ t: 0, c, z: 0 })
      const omeCh = meta?.Pixels?.Channels?.[c] as { Color?: [number, number, number, number?]; Name?: string } | undefined
      const namedColor = omeCh?.Name ? NAMED_CHANNEL_COLORS[omeCh.Name] : undefined
      if (namedColor) {
        newColors.push(namedColor)
        newContrastLimits.push([0, 255])
        namedRgb.push(true)
        continue
      }
      if (omeCh?.Color) {
        newColors.push([omeCh.Color[0], omeCh.Color[1], omeCh.Color[2]])
      } else {
        newColors.push(COLOR_PALETTE[c % COLOR_PALETTE.length] as [number, number, number])
      }
      newContrastLimits.push([0, domainMax])
      namedRgb.push(false)
    }

    // Single-channel images render as grayscale (white) so the value reads as
    // intensity directly, regardless of whatever Color/Name the OME metadata
    // happens to carry.
    if (sizeC === 1) {
      newColors[0] = [255, 255, 255]
      newContrastLimits[0] = [0, domainMax]
      namedRgb[0] = false
    }

    setSelections(newSelections)
    setColors(newColors)
    setContrastLimits(newContrastLimits)
    setChannelsVisible(Array.from({ length: sizeC }, (_, i) => i === 0))
    // Start with just channel 0 in a slot — the only one initially visible.
    setLoadedChannels([0])
    setRenderTime(null)
    setMorphologyStack([])
    setMorphologyPreview(null)
    setMorphologyOpen(false)
    renderStartRef.current = performance.now()

    // Pass only the lowest pyramid level — keeping the whole `loader` array as
    // an async-function parameter would pin it (and the GeoTIFF backing it) for
    // the entire 18-channel loop, defeating release-on-close.
    const controller = new AbortController()
    estimateContrastLimits(
      image.loader[image.loader.length - 1],
      sizeC,
      domainMax,
      controller.signal,
    )
      .then((auto) => {
        if (controller.signal.aborted) return
        // Stash the optimized windows so the Reset button can restore them
        // even if downcast was on at the time the estimate landed. Named
        // (RGB) channels are kept at their [0, 255] starting limits since
        // they shouldn't be auto-windowed.
        const applied = newContrastLimits.map((cl, c) => (namedRgb[c] ? cl : auto[c]))
        setAutoContrastLimits(applied)
        // If the user toggled downcast on while this was in flight, the
        // contrast UI is already locked to [0, 255] and applying the original
        // uint16 estimate would clobber it.
        if (downcastEnabledRef.current) return
        setContrastLimits((prev) => prev.map((cl, c) => (namedRgb[c] ? cl : auto[c])))
      })
      .catch((e) => {
        if (!controller.signal.aborted) console.warn('auto-contrast failed:', e)
      })
    return () => {
      controller.abort()
    }
  }, [image])

  const onViewportLoad = useCallback(() => {
    if (renderTime === null && renderStartRef.current > 0) {
      const t = performance.now() - renderStartRef.current
      setRenderTime(t)
    }
  }, [renderTime])

  const closeImage = useCallback(() => {
    loadGenerationRef.current++
    // Mirror App.closePane's pattern: force the image=null commit synchronously
    // so deck.gl receives loader=null and segmentationLayers=[] in the same
    // render and processes the diff (MultiscaleImageLayer → BLANK_LOADER,
    // GeoJsonLayer removed) without racing the user's next interaction.
    flushSync(() => setImage(null))
  }, [setImage])

  const loadFile = async (source: TiffSource) => {
    const loadGeneration = ++loadGenerationRef.current
    setIsLoading(true)
    setError(null)
    setSegmentation(null)
    setSegmentationError(null)
    const start = performance.now()
    const displayName = source instanceof File ? source.name : source.name
    try {
      const result = await loadAnyTiff(source)
      const t = performance.now() - start
      const loaded = {
        loader: result.data,
        metadata: result.metadata,
        fileName: displayName,
        loadTime: t,
      }
      if (loadGeneration !== loadGenerationRef.current) {
        releaseLoaderArray(result.data)
        return
      }
      if (image) {
        // Replacing an existing image (vs. first load into an empty pane).
        //
        // deck.gl matches layers by id and only diffs them once per animation
        // frame, against the *latest* layers prop. Viv derives the image
        // layer's id from loader[0].constructor.name — "TiffPixelSource" for
        // every TIFF — so the outgoing and incoming images share an id.
        // Swapping the loader in a single commit therefore updates that layer
        // in place, keeping the old image's Tileset2D: its cached overview tile
        // (the same 0,0,0 index the reset-to-overview view re-requests) then
        // flashes under the new image until the new tiles load. A plain
        // flushSync(null) before the swap doesn't help — both commits land
        // before deck's next frame, so it never sees the BLANK_LOADER layer and
        // still diffs old→new directly.
        //
        // So we tear down to BLANK_LOADER and let deck.gl actually finalize the
        // old layer across two frames (the same two-rAF teardown closePane
        // relies on) *before* building the new one. The replacement then gets a
        // fresh, empty tileset and can never show a tile from the previous
        // image. `replacing` suppresses the dropzone so the gap reads as black
        // (a normal load), not the empty-pane prompt.
        flushSync(() => {
          setReplacing(true)
          setImage(null)
        })
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (loadGeneration !== loadGenerationRef.current) {
              releaseLoaderArray(loaded.loader)
              setReplacing(false)
              return
            }
            setImage(loaded)
            setReplacing(false)
          })
        })
      } else {
        setImage(loaded)
      }
    } catch (err) {
      if (loadGeneration !== loadGenerationRef.current) return
      console.error(err)
      setError(err instanceof Error ? err.message : 'Failed to load image')
    } finally {
      if (loadGeneration === loadGenerationRef.current) setIsLoading(false)
    }
  }

  const loadSegmentationFile = async (source: SegmentationSource) => {
    setSegmentationLoading(true)
    setSegmentationError(null)
    try {
      const loaded = await loadGeoJsonSegmentation(source)
      setSegmentation(loaded)
      setSegmentationVisible(true)
      setSegmentationMode('cell')
      setSegmentationColorMode('class')
      setSegmentationSingleColor(DEFAULT_SEGMENTATION_COLOR)
      setSegmentationClassOverrides({})
      setSegmentationFillMode('outline')
      setSegmentationOpacity(1)
      setPickedSegmentation(null)
    } catch (err) {
      console.error(err)
      setSegmentationError(
        err instanceof Error ? err.message : 'Failed to load GeoJSON segmentation',
      )
    } finally {
      setSegmentationLoading(false)
    }
  }

  // App hands the pane a `pendingFile` when a multi-file selection routes one
  // of the picked files here. Consume + clear in one shot.
  useEffect(() => {
    if (pendingFile) {
      loadFile(pendingFile)
      onPendingFileConsumed()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingFile])

  useEffect(() => {
    if (pendingSegmentationFile) {
      loadSegmentationFile(pendingSegmentationFile)
      onPendingSegmentationFileConsumed()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSegmentationFile])

  // These are passed to the memoized ChannelsList — they must have stable
  // references across renders or the memo won't skip work during pan.
  //
  // Toggling visibility is decoupled from the loaded-slot set so the common
  // cases (hide a channel, re-show a channel) are pure shader-uniform updates
  // with no tile reload. Only loading a *new* channel into a slot changes
  // `selections` and refetches tiles — that's unavoidable, the pixels have to
  // be read. (Reads `*Ref` so the callback identity stays stable.)
  const toggleChannel = useCallback((index: number) => {
    const visible = channelsVisibleRef.current
    const loaded = loadedChannelsRef.current
    const showVisible = (i: number, on: boolean) =>
      setChannelsVisible((prev) => {
        const next = [...prev]
        next[i] = on
        return next
      })

    if (visible[index]) {
      // Hide: keep the slot loaded, just flip the uniform. Re-showing is instant.
      showVisible(index, false)
      return
    }
    if (loaded.includes(index)) {
      // Already in a slot (previously shown, then hidden) — shader-only show.
      showVisible(index, true)
      return
    }
    if (loaded.length < MAX_VIV_CHANNELS) {
      // New channel, room to spare: add a slot. This is the one toggle that
      // changes `selections` and therefore refetches tiles.
      setLoadedChannels((prev) => [...prev, index])
      showVisible(index, true)
      return
    }
    // Slots full: reuse a hidden one if any exist; otherwise every slot is on
    // screen (MAX visible) and we no-op, matching the controls' cap.
    const evict = loaded.find((c) => !visible[c])
    if (evict === undefined) return
    setLoadedChannels((prev) => prev.map((c) => (c === evict ? index : c)))
    setChannelsVisible((prev) => {
      const next = [...prev]
      next[evict] = false
      next[index] = true
      return next
    })
  }, [])

  const setChannelColor = useCallback((index: number, hex: string) => {
    setColors((prev) => {
      const next = [...prev]
      next[index] = hexToRgb(hex)
      return next
    })
  }, [])

  const setChannelContrast = useCallback((index: number, min: number, max: number) => {
    setContrastLimits((prev) => {
      const next = [...prev]
      next[index] = [min, max]
      return next
    })
  }, [])

  // Wrapped loader for the uint8 downcast path. Shape/labels/meta are
  // forwarded from the source loader; only dtype and getTile/getRaster are
  // overridden. Recomputed only when downcast flips or the user reloads.
  const activeLoader = useMemo(() => {
    if (!image) return null
    let base = image.loader
    if (downcastEnabled && downcastWindows) {
      base = buildDowncastLoader(image.loader, downcastWindows)
    }
    // Morphology wraps outermost so it filters the displayed (post-downcast)
    // pixels. Saved ops chain in order (stack[0] applied first), then the
    // unsaved preview on top. Re-wrapping changes the loader identity, so Viv
    // refetches tiles via its [loader, selections] cache trigger — the same
    // refresh path downcast relies on.
    for (const op of morphologyStack) {
      base = buildMorphologyLoader(base, op)
    }
    if (morphologyPreview) {
      base = buildMorphologyLoader(base, morphologyPreview)
    }
    return base
  }, [image, downcastEnabled, downcastWindows, morphologyStack, morphologyPreview])

  // The displayed domain shrinks to [0, 255] when downcast is on so the
  // contrast UI's number inputs and sliders snap to the new range.
  const sourcePixelType: string = image?.metadata?.Pixels?.Type ?? 'uint16'
  const effectiveDomainMax = downcastEnabled ? 255 : getDomainMax(sourcePixelType)
  const canDowncast = !!image && sourcePixelType !== 'uint8'

  // Recompute per-channel histograms from the active loader. Walks the lowest
  // pyramid level once per channel — same cost as the auto-contrast pass and
  // small enough (~512x512 for Orion) that we don't bother fusing the two.
  useEffect(() => {
    if (!image || !activeLoader || selections.length === 0) {
      setHistograms([])
      return
    }
    const sizeC = selections.length
    const controller = new AbortController()
    const domainForHist = downcastEnabled ? 255 : getDomainMax(sourcePixelType)
    const integerDomain =
      downcastEnabled ||
      (sourcePixelType !== 'float' && sourcePixelType !== 'double')
    computeHistogramsForChannels(
      activeLoader[activeLoader.length - 1],
      sizeC,
      domainForHist,
      256,
      integerDomain,
      controller.signal,
    )
      .then((hs) => {
        if (controller.signal.aborted) return
        setHistograms(hs)
      })
      .catch((e) => {
        if (!controller.signal.aborted) console.warn('histogram failed:', e)
      })
    return () => {
      controller.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, activeLoader, selections.length])

  const toggleDowncast = useCallback(() => {
    if (!image) return
    setDowncastEnabled((prev) => {
      if (prev) {
        // Toggling OFF — restore the pre-downcast contrast limits if we have
        // them, otherwise leave the current values in place.
        if (preDowncastLimits) {
          setContrastLimits(preDowncastLimits)
        }
        setDowncastWindows(null)
        setPreDowncastLimits(null)
        return false
      }
      // Toggling ON — snapshot current limits as the conversion windows and
      // clamp the displayed contrast to [0, 255] for the uint8 view.
      setPreDowncastLimits(contrastLimits)
      setDowncastWindows(
        contrastLimits.map((cl) => ({ min: cl[0], max: cl[1] })),
      )
      setContrastLimits(contrastLimits.map(() => [0, 255] as [number, number]))
      return true
    })
  }, [image, contrastLimits, preDowncastLimits])

  const clearSegmentation = useCallback(() => {
    setSegmentation(null)
    setSegmentationError(null)
    setPickedSegmentation(null)
  }, [])

  // Native menu actions are broadcast to every pane; only the active one
  // should act. isActiveRef lets the handlers read the current active flag
  // without resubscribing each time activation changes.
  const isActiveRef = useRef(isActive)
  useEffect(() => {
    isActiveRef.current = isActive
  }, [isActive])

  const segmentationLoaded = segmentation !== null
  useEffect(() => {
    const offClose = onMenuEvent('close-segmentation', () => {
      if (isActiveRef.current && segmentationLoaded) clearSegmentation()
    })
    return () => offClose()
  }, [segmentationLoaded, clearSegmentation])

  useEffect(() => {
    const offType = onMenuEvent('set-type', (type) => {
      if (!isActiveRef.current || !image) return
      const wantsDowncast = type === 'uint8'
      if (wantsDowncast === downcastEnabled) return
      if (wantsDowncast && !canDowncast) return
      toggleDowncast()
    })
    return () => offType()
  }, [image, downcastEnabled, canDowncast, toggleDowncast])

  useEffect(() => {
    const offMorph = onMenuEvent('morphology', () => {
      if (isActiveRef.current && image) setMorphologyOpen(true)
    })
    return () => offMorph()
  }, [image])

  // Stable identities so the modal's debounced live-preview effect doesn't
  // re-fire on every Pane render (Pane re-renders on every pan via viewState).
  const handleMorphologyChange = useCallback((cfg: MorphologyConfig | null) => {
    setMorphologyPreview(cfg)
  }, [])
  const handleMorphologySave = useCallback((cfg: MorphologyConfig) => {
    // Bake the op into the stack; clear the preview so it isn't double-counted
    // on top of the copy we just committed.
    setMorphologyStack((prev) => [...prev, cfg])
    setMorphologyPreview(null)
  }, [])
  const handleMorphologyReset = useCallback(() => {
    setMorphologyStack([])
    setMorphologyPreview(null)
  }, [])

  // Push this pane's slice of menu state up whenever any of the relevant
  // values change. The bridge aggregates across panes and ships to main so
  // the native menu's checkmarks and enabled states stay current.
  useEffect(() => {
    reportPaneMenuState(paneId, {
      hasImage: image !== null,
      hasSegmentation: segmentation !== null,
      downcastEnabled,
      canDowncast,
    })
    return () => {
      removePaneMenuState(paneId)
    }
  }, [paneId, image, segmentation, downcastEnabled, canDowncast])

  // Restore a channel to its first-good-guess contrast window. In downcast
  // mode there's no "optimized" pre-image — the conversion baked the original
  // estimate at the moment of toggle — so we snap back to the full uint8
  // range, which is the equivalent neutral starting point.
  const resetChannelContrast = useCallback(
    (i: number) => {
      if (downcastEnabled) {
        setChannelContrast(i, 0, 255)
        return
      }
      const orig = autoContrastLimits?.[i]
      if (orig) {
        setChannelContrast(i, orig[0], orig[1])
      } else {
        setChannelContrast(i, 0, getDomainMax(sourcePixelType))
      }
    },
    [downcastEnabled, autoContrastLimits, setChannelContrast, sourcePixelType],
  )

  // Stable callbacks for the histogram strip — passed through the memoized
  // ChannelsList, so they must not change identity per render.
  const openHistogramModal = useCallback((index: number) => {
    setHistogramModalChannel(index)
  }, [])

  // Cache for full-res histograms: keyed by channel index, scoped to the
  // current activeLoader. Cleared whenever the loader identity changes
  // (image swap or downcast toggle) so we don't serve stale counts.
  const fullResCacheRef = useRef<Map<number, ChannelHistogram>>(new Map())
  useEffect(() => {
    fullResCacheRef.current = new Map()
  }, [activeLoader])

  // Walk the level-0 tiles to build a histogram over every pixel, then push
  // CSV to the clipboard. `onProgress` lets the modal show a tile-completion
  // percentage during the (potentially long) read. Cached so a second copy
  // for the same channel is instant.
  const copyFullResHistogramCsv = useCallback(
    async (
      channelIndex: number,
      onProgress?: (frac: number) => void,
      signal?: AbortSignal,
    ) => {
      if (!activeLoader) return
      let h = fullResCacheRef.current.get(channelIndex)
      if (!h) {
        const domain = downcastEnabled ? 255 : getDomainMax(sourcePixelType)
        const integer =
          downcastEnabled ||
          (sourcePixelType !== 'float' && sourcePixelType !== 'double')
        h = await computeFullResHistogramForChannel(
          activeLoader,
          channelIndex,
          domain,
          256,
          integer,
          signal,
          (done, total) => onProgress?.(total > 0 ? done / total : 0),
        )
        if (signal?.aborted) return
        fullResCacheRef.current.set(channelIndex, h)
      } else {
        onProgress?.(1)
      }
      await navigator.clipboard.writeText(histogramToCsv(h))
    },
    [activeLoader, downcastEnabled, sourcePixelType],
  )

  // What we hand to Viv: the *loaded slot set* (not just the visible channels),
  // with Viv's `channelsVisible` shader uniform hiding the off ones. Because
  // `selections` keys Viv's tile cache (updateTriggers.getTileData =
  // [loader, selections]), keeping it stable across visibility toggles makes a
  // toggle a shader-only update — no reloadAll(), no blank tiles refilling.
  // `selections` (and the tile refetch) only changes when a new channel is
  // loaded into a slot.
  //
  // `loadedSlots` also guards the one-frame window right after an image swap,
  // where the layout effect has cleared `selections` but `loadedChannels` hasn't
  // repopulated yet — it drops any slot index that's out of range so all four
  // arrays stay the same length (Viv requires that).
  //
  // Split into independent memos so a contrast/color tweak doesn't rebuild the
  // `selections` array: a fresh reference there (even with identical contents)
  // would trip the cache trigger and force a full grid refetch.
  const loadedSlots = useMemo(
    () => loadedChannels.filter((i) => i < selections.length),
    [loadedChannels, selections],
  )
  const activeSelections = useMemo(
    () => loadedSlots.map((i) => selections[i]),
    [loadedSlots, selections],
  )
  const activeColors = useMemo(
    () => loadedSlots.map((i) => colors[i]),
    [loadedSlots, colors],
  )
  const activeContrastLimits = useMemo(
    () => loadedSlots.map((i) => contrastLimits[i]),
    [loadedSlots, contrastLimits],
  )
  const activeVisible = useMemo(
    () => loadedSlots.map((i) => channelsVisible[i] ?? false),
    [loadedSlots, channelsVisible],
  )

  // What the user sees as "on" — drives the N/MAX cap label and toggle gating
  // in the controls. Counts visible channels, not loaded slots.
  const activeCount = channelsVisible.reduce((n, v) => (v ? n + 1 : n), 0)
  const hasImage = image !== null

  const isPaneDrag = (e: React.DragEvent) =>
    Array.from(e.dataTransfer.types).includes(PANE_DRAG_MIME)

  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    if (isPaneDrag(e)) {
      e.dataTransfer.dropEffect = 'move'
      if (!isDragSource) setReorderTarget(true)
      return
    }
    setDragOver(true)
  }
  const onDragLeave = (e: React.DragEvent) => {
    // Ignore spurious leave events when transitioning to a child element.
    if (e.currentTarget.contains(e.relatedTarget as Node)) return
    setDragOver(false)
    setReorderTarget(false)
  }
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    setReorderTarget(false)
    const srcId = e.dataTransfer.getData(PANE_DRAG_MIME)
    if (srcId) {
      if (srcId !== paneId) onSwap(srcId)
      return
    }
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length > 0) onLoadFiles(files)
  }

  const onLabelDragStart = (e: React.DragEvent) => {
    e.dataTransfer.setData(PANE_DRAG_MIME, paneId)
    e.dataTransfer.effectAllowed = 'move'
    setIsDragSource(true)
  }
  const onLabelDragEnd = () => {
    setIsDragSource(false)
  }

  return (
    <div
      ref={containerRef}
      className={`pane${reorderTarget ? ' reorder-target' : ''}${
        showActive && isActive ? ' active' : ''
      }`}
      style={{ flex: `${flex} 1 0` }}
      // Capture phase so a click anywhere in the pane (including the deck.gl
      // canvas) marks it active before the interaction it triggers. Skipped
      // when already active to avoid a redundant state update per pointerdown.
      onPointerDownCapture={isActive ? undefined : onActivate}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div
        className={`pane-label${isDragSource ? ' dragging' : ''}`}
        draggable
        onDragStart={onLabelDragStart}
        onDragEnd={onLabelDragEnd}
        title="Drag to reorder"
      >
        {paneLabel && (
          <>
            <span>{paneLabel}</span>
            <div style={{ flex: 1 }} />
          </>
        )}
        <button className="btn-icon" onClick={onSplit} title="Split right">
          |
        </button>
        {onClosePane && (
          <button className="btn-icon" onClick={onClosePane} title="Close pane">
            x
          </button>
        )}
      </div>

      {!hasImage && !replacing && (
        <div className={`dropzone${dragOver ? ' dragover' : ''}`}>
          <h1>WSI viewer</h1>
          <p>Drag and drop OME-TIFF / plain TIFF images, optionally with GeoJSON segmentation</p>
          <button className="btn" onClick={() => fileInputRef.current?.click()}>
            Or choose files
          </button>
          <input
            ref={fileInputRef}
            className="file-input"
            type="file"
            accept=".tif,.tiff,.ome.tif,.ome.tiff,.geojson,.json"
            multiple
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              if (files.length > 0) onLoadFiles(files)
              // Reset so picking the same file(s) again still fires change.
              e.target.value = ''
            }}
          />
          {otherPanes.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center' }}>
              <p style={{ color: '#888', fontSize: '0.8rem', margin: 0 }}>Or mirror another pane:</p>
              {otherPanes.map((img, i) => (
                <button key={i} className="btn" onClick={() => setImage(img, { mirror: true })}>
                  Mirror {img.fileName}
                </button>
              ))}
            </div>
          )}
          {isLoading && <div className="loading">Loading...</div>}
          {error && <div className="error">{error}</div>}
          {segmentationLoading && <div className="loading">Loading segmentation...</div>}
          {segmentationError && <div className="error">{segmentationError}</div>}
        </div>
      )}

      {dims.width > 0 && dims.height > 0 && (
        <LowDprViewer
          // Persistent mount: deck.gl/luma 9.x leaks the WebGLDevice's
          // window resize listener on finalize, which keeps the entire Deck
          // graph alive across image close. Mounting once per pane and
          // letting deck.gl diff layers between images uses the working
          // path (layer diff finalizes individual layers cleanly), avoiding
          // the broken full-teardown path.
          loader={activeLoader}
          contrastLimits={activeContrastLimits}
          colors={activeColors}
          channelsVisible={activeVisible}
          selections={activeSelections}
          height={dims.height}
          width={dims.width}
          initialViewState={initialViewState}
          viewState={viewState}
          segmentation={segmentation}
          segmentationVisible={segmentationVisible}
          segmentationMode={segmentationMode}
          segmentationColorMode={segmentationColorMode}
          segmentationSingleColor={segmentationSingleColor}
          segmentationClassOverrides={segmentationClassOverrides}
          segmentationFillMode={segmentationFillMode}
          segmentationOpacity={segmentationOpacity}
          pickedSegmentation={pickedSegmentation}
          onViewportLoad={onViewportLoad}
          onViewStateChange={({ viewState: vs }) => onViewStateChange(vs)}
          onPickFeature={setPickedSegmentation}
        />
      )}

      {hasImage && segmentation && pickedSegmentation && (
        <SegmentationInspector
          picked={pickedSegmentation}
          onClose={() => setPickedSegmentation(null)}
        />
      )}

      {hasImage && !controlsOpen && (
        <button
          className="controls-toggle"
          onClick={() => setControlsOpen(true)}
          title="Show controls"
        >
          {"<"}
        </button>
      )}

      {hasImage && histogramModalChannel !== null && image && (
        <HistogramModal
          channelIndex={histogramModalChannel}
          channelName={
            image.metadata?.Pixels?.Channels?.[histogramModalChannel]?.Name ??
            `Channel ${histogramModalChannel}`
          }
          histogram={histograms[histogramModalChannel] ?? null}
          color={colors[histogramModalChannel] ?? [255, 255, 255]}
          contrastMin={contrastLimits[histogramModalChannel]?.[0] ?? 0}
          contrastMax={contrastLimits[histogramModalChannel]?.[1] ?? effectiveDomainMax}
          domainMax={effectiveDomainMax}
          // Float images use fractional contrast values; integer images round
          // drags to whole numbers so the contrast inputs stay in step.
          integerValues={sourcePixelType !== 'float' && sourcePixelType !== 'double'}
          onChangeContrast={(min, max) =>
            setChannelContrast(histogramModalChannel, min, max)
          }
          onReset={() => resetChannelContrast(histogramModalChannel)}
          onCopyCsv={(onProgress, signal) =>
            copyFullResHistogramCsv(histogramModalChannel, onProgress, signal)
          }
          onClose={() => setHistogramModalChannel(null)}
        />
      )}

      {hasImage && morphologyOpen && image && (
        <MorphologyModal
          channelNames={colors.map(
            (_, i) =>
              image.metadata?.Pixels?.Channels?.[i]?.Name ?? `Channel ${i}`,
          )}
          visibleChannels={channelsVisible}
          domainMax={effectiveDomainMax}
          integerValues={
            sourcePixelType !== 'float' && sourcePixelType !== 'double'
          }
          appliedCount={morphologyStack.length}
          onChange={handleMorphologyChange}
          onSave={handleMorphologySave}
          onReset={handleMorphologyReset}
          onClose={() => {
            // Closing discards the unsaved preview; saved ops stay baked.
            setMorphologyPreview(null)
            setMorphologyOpen(false)
          }}
        />
      )}

      {hasImage && controlsOpen && image && (
        <ControlsPanel
          image={image}
          viewState={viewState}
          renderTime={renderTime}
          colors={colors}
          contrastLimits={contrastLimits}
          channelsVisible={channelsVisible}
          activeCount={activeCount}
          histograms={histograms}
          domainMaxOverride={effectiveDomainMax}
          downcastEnabled={downcastEnabled}
          castType={(activeLoader?.[0] as { dtype?: string })?.dtype ?? 'Uint8'}
          onExpandHistogram={openHistogramModal}
          onResetHistogram={resetChannelContrast}
          segmentation={segmentation}
          segmentationVisible={segmentationVisible}
          segmentationMode={segmentationMode}
          segmentationColorMode={segmentationColorMode}
          segmentationSingleColor={segmentationSingleColor}
          segmentationClassOverrides={segmentationClassOverrides}
          segmentationClasses={segmentationClasses}
          segmentationFillMode={segmentationFillMode}
          segmentationOpacity={segmentationOpacity}
          segmentationLoading={segmentationLoading}
          segmentationError={segmentationError}
          onToggleChannel={toggleChannel}
          onSetChannelColor={setChannelColor}
          onSetChannelContrast={setChannelContrast}
          onToggleSegmentation={() => setSegmentationVisible((prev) => !prev)}
          onSetSegmentationMode={setSegmentationMode}
          onSetSegmentationColorMode={setSegmentationColorMode}
          onSetSegmentationSingleColor={setSegmentationSingleColor}
          onSetSegmentationClassOverride={(key, color) =>
            setSegmentationClassOverrides((prev) =>
              color === null
                ? Object.fromEntries(Object.entries(prev).filter(([k]) => k !== key))
                : { ...prev, [key]: color },
            )
          }
          onSetSegmentationFillMode={setSegmentationFillMode}
          onSetSegmentationOpacity={setSegmentationOpacity}
          onClearSegmentation={clearSegmentation}
          onHide={() => setControlsOpen(false)}
          onClose={closeImage}
        />
      )}
    </div>
  )
}
