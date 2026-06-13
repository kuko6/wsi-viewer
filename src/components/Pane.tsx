import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { getDefaultInitialViewState } from '@hms-dbmi/viv'
import { MAX_VIV_CHANNELS } from '../constants'
import type {
  ActiveAnnotationTool,
  ImageAnnotation,
  LoadedImage,
  PaneDropZone,
} from '../types'
import { COLOR_PALETTE, NAMED_CHANNEL_COLORS, hexToRgb } from '../lib/color'
import { estimateContrastLimits, getDomainMax } from '../lib/contrast'
import { loadImage, type ImageSource } from '../lib/loaders'
import { releaseLoaderArray } from '../lib/imageLifecycle'
import type { SegmentationSource } from '../lib/geojson'
import {
  computeFullResHistogramForChannel,
  computeHistogramsForChannels,
  histogramToCsv,
  type ChannelHistogram,
} from '../lib/histogram'
import {
  exportViewSnapshot,
  type SnapshotExportRequest,
  type SnapshotLegend,
  type SnapshotScale,
} from '../lib/viewSnapshot'
import { calculateViewScaleBar } from '../lib/viewScale'
import type { AnnotationHistogramExporter } from '../lib/allAnnotationHistograms'
import { useImageProcessing } from '../hooks/useImageProcessing'
import { usePaneAnnotations } from '../hooks/usePaneAnnotations'
import { usePaneKeyboardShortcuts } from '../hooks/usePaneKeyboardShortcuts'
import { usePaneMenu } from '../hooks/usePaneMenu'
import { usePaneSegmentation } from '../hooks/usePaneSegmentation'
import { useAnnotationMeasurements } from '../hooks/useAnnotationMeasurements'
import {
  useSmartSegmentation,
  type SmartSegmentationCommit,
} from '../hooks/useSmartSegmentation'
import { LowDprViewer } from './LowDprViewer'
import { ControlsPanel } from './ControlsPanel'
import { SegmentationInspector } from './SegmentationInspector'
import { AnnotationInspector } from './AnnotationInspector'
import { HistogramModal } from './HistogramModal'
import { MorphologyModal } from './MorphologyModal'
import { ThresholdModal } from './ThresholdModal'
import { ExportViewDialog } from './ExportViewDialog'
import { CopyAnnotationChannelsDialog } from './CopyAnnotationChannelsDialog'
import type { PendingImageLoad } from '../lib/paneCommands'

const PANE_DRAG_MIME = 'application/x-pane-id'

export function Pane(props: {
  paneId: string
  image: LoadedImage | null
  setImage: (img: LoadedImage | null) => void
  otherPanes: LoadedImage[]
  paneLabel: string | null
  viewState: any | null
  flex: number
  // Whether this pane is the active (last-clicked) one, and whether to show
  // the active highlight at all (suppressed when there's only one pane).
  isActive: boolean
  showActive: boolean
  onActivate: () => void
  pendingImageLoad?: PendingImageLoad
  pendingSegmentationFile?: SegmentationSource
  // One-shot list of annotations copied here from another pane (see App's
  // copyAnnotationsToOtherPanes); consumed and cleared via onPendingAnnotationsConsumed.
  pendingAnnotations?: ImageAnnotation[]
  // Whether at least one other pane has an image — gates the "copy to other
  // panes" affordance, which is meaningless with nowhere to copy to.
  canCopyAnnotations: boolean
  onLoadFiles: (files: File[], zone: PaneDropZone) => void
  onPendingImageLoadConsumed: () => void
  onPendingSegmentationFileConsumed: () => void
  onPendingAnnotationsConsumed: () => void
  onCopyAnnotationsToOtherPanes: (annotations: ImageAnnotation[]) => void
  onAnnotationHistogramExporterChange: (
    paneId: string,
    exporter: AnnotationHistogramExporter | null,
  ) => void
  onViewStateChange: (vs: any) => void
  onComputedViewState: (vs: any) => void
  onSplitRight: () => void
  onSplitBelow: () => void
  onPaneDrop: (sourceId: string, zone: PaneDropZone) => void
  onClosePane?: (prepareClose: () => void) => void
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
    pendingImageLoad,
    pendingSegmentationFile,
    pendingAnnotations,
    canCopyAnnotations,
    onLoadFiles,
    onPendingImageLoadConsumed,
    onPendingSegmentationFileConsumed,
    onPendingAnnotationsConsumed,
    onCopyAnnotationsToOtherPanes,
    onAnnotationHistogramExporterChange,
    onViewStateChange,
    onComputedViewState,
    onSplitRight,
    onSplitBelow,
    onPaneDrop,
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
  const [histograms, setHistograms] = useState<(ChannelHistogram | null)[]>([])
  const [histogramModalChannel, setHistogramModalChannel] = useState<number | null>(null)
  // The auto-estimated "optimized" contrast windows per channel. Held so the
  // Reset button in the histogram window can put a channel back to its first
  // good guess after the user has dragged the markers around.
  const [autoContrastLimits, setAutoContrastLimits] = useState<[number, number][] | null>(null)
  const [pendingSnapshot, setPendingSnapshot] =
    useState<SnapshotExportRequest | null>(null)
  const [exportDialogScale, setExportDialogScale] =
    useState<SnapshotScale | null>(null)

  useEffect(() => {
    setExportDialogScale(null)
  }, [image])

  const [isLoading, setIsLoading] = useState(false)
  // True only during the brief teardown gap of an image *replace* (see
  // loadFile): the image is momentarily null but we don't want the empty-pane
  // dropzone to flash — the gap should read as a normal load transition.
  const [replacing, setReplacing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [dropZone, setDropZone] = useState<PaneDropZone | null>(null)
  const [isDragSource, setIsDragSource] = useState(false)
  const [dims, setDims] = useState({ width: 0, height: 0 })
  const [controlsOpen, setControlsOpen] = useState(true)

  const visibleChannelIndices = useMemo(
    () =>
      channelsVisible
        .map((visible, index) => (visible ? index : -1))
        .filter((index) => index >= 0),
    [channelsVisible],
  )
  const {
    tool: annotationTool,
    setTool: setAnnotationTool,
    annotations,
    setAnnotations,
    selectedAnnotationId,
    setSelectedAnnotationId,
    fillMode: annotationFillMode,
    setFillMode: setAnnotationFillMode,
    canUndo: canUndoAnnotationAction,
    annotationHistogramModal,
    setAnnotationHistogramModal,
    copySelectedChannels: copyAnnotationChannels,
    setCopySelectedChannels: setCopyAnnotationChannels,
    copyPaneChannels: copyPaneAnnotationChannels,
    setCopyPaneChannels: setCopyPaneAnnotationChannels,
    addAnnotation,
    renameAnnotation,
    deleteAnnotation,
    undo: undoLastAnnotationAction,
    updateAnnotationPoints,
    commitAnnotationPointsEdit,
    importAnnotations,
    copyToOtherPanes: copyAnnotationsToOtherPanes,
    exportAnnotations,
    openCopySelectedChannels: openCopyAnnotationChannelsDialog,
    openCopyPaneChannels: openCopyPaneAnnotationChannelsDialog,
  } = usePaneAnnotations({
    paneId,
    image,
    visibleChannelIndices,
    channelCount: colors.length,
    pendingAnnotations,
    onPendingAnnotationsConsumed,
    onCopyAnnotationsToOtherPanes,
  })
  const annotationMode = annotationTool !== null

  const {
    segmentation,
    visible: segmentationVisible,
    mode: segmentationMode,
    colorMode: segmentationColorMode,
    singleColor: segmentationSingleColor,
    classOverrides: segmentationClassOverrides,
    classes: segmentationClasses,
    fillMode: segmentationFillMode,
    opacity: segmentationOpacity,
    picked: pickedSegmentation,
    loading: segmentationLoading,
    error: segmentationError,
    clear: clearSegmentation,
    invalidate: invalidateSegmentation,
    load: loadGeoJsonFile,
    prepareForImageLoad: prepareSegmentationForImageLoad,
    queueForImage: queueSegmentationForImage,
    setClassOverride: setSegmentationClassOverride,
    setColorMode: setSegmentationColorMode,
    setFillMode: setSegmentationFillMode,
    setMode: setSegmentationMode,
    setOpacity: setSegmentationOpacity,
    setPicked: setPickedSegmentation,
    setSingleColor: setSegmentationSingleColor,
    toggleVisible: toggleSegmentationVisible,
  } = usePaneSegmentation({
    image,
    pendingSource: pendingSegmentationFile,
    isImageLoading: isLoading,
    replacingImage: replacing,
    onPendingSourceConsumed: onPendingSegmentationFileConsumed,
    onImportAnnotations: importAnnotations,
  })

  const containerRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const renderStartRef = useRef(0)
  const loadGenerationRef = useRef(0)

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
  const {
    activeLoader,
    canDowncast,
    changeMorphology: handleMorphologyChange,
    changeThreshold: handleThresholdChange,
    closeMorphology,
    closeThresholding,
    downcastEnabled,
    effectiveDomainMax,
    grayscaleEnabled,
    invertEnabled,
    isDowncastEnabled,
    isGrayscaleEnabled,
    morphologyAppliedCount,
    morphologyOpen,
    morphologyPreviewEnabled,
    openMorphology,
    openThresholding,
    preDowncastLimits,
    processingInputLoader,
    resetMorphology: handleMorphologyReset,
    saveMorphology: handleMorphologySave,
    saveThreshold: handleThresholdSave,
    setMorphologyPreviewEnabled,
    setThresholdPreviewEnabled,
    sourcePixelType,
    thresholdingOpen,
    thresholdPreviewEnabled,
    toggleDowncast,
    toggleGrayscale,
    toggleInvert,
  } = useImageProcessing({
    image,
    contrastLimits,
    setContrastLimits,
    channelsVisible,
    setChannelsVisible,
    loadedChannels,
  })

  const snapshotCapturingRef = useRef(false)

  useEffect(() => {
    const loadGeneration = loadGenerationRef
    return () => {
      loadGeneration.current++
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
      setHistograms([])
      setHistogramModalChannel(null)
      setAutoContrastLimits(null)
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
    const isRgb =
      sizeC === 3 &&
      ['Red', 'Green', 'Blue'].every(
        (name, index) => meta?.Pixels?.Channels?.[index]?.Name === name,
      )
    setChannelsVisible(Array.from({ length: sizeC }, (_, i) => isRgb || i === 0))
    // RGB inputs are represented as three Viv intensity channels. Loading and
    // showing all slots reproduces the source image on first render.
    setLoadedChannels(isRgb ? [0, 1, 2] : [0])
    setRenderTime(null)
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
        if (isDowncastEnabled()) return
        setContrastLimits((prev) => prev.map((cl, c) => (namedRgb[c] ? cl : auto[c])))
      })
      .catch((e) => {
        if (!controller.signal.aborted) console.warn('auto-contrast failed:', e)
      })
    return () => {
      controller.abort()
    }
  }, [image, isDowncastEnabled])

  const onViewportLoad = useCallback(() => {
    if (renderTime === null && renderStartRef.current > 0) {
      const t = performance.now() - renderStartRef.current
      setRenderTime(t)
    }
  }, [renderTime])

  const closeImage = useCallback(() => {
    loadGenerationRef.current++
    invalidateSegmentation()
    setIsLoading(false)
    setReplacing(false)
    // Mirror App.closePane's pattern: force the image=null commit synchronously
    // so deck.gl receives loader=null and segmentationLayers=[] in the same
    // render and processes the diff (MultiscaleImageLayer → BLANK_LOADER,
    // GeoJsonLayer removed) without racing the user's next interaction.
    flushSync(() => setImage(null))
  }, [invalidateSegmentation, setImage])

  const requestClosePane = useCallback(() => {
    onClosePane?.(closeImage)
  }, [closeImage, onClosePane])

  const loadFile = async (
    source: ImageSource,
    matchingSegmentation?: SegmentationSource,
  ) => {
    const loadGeneration = ++loadGenerationRef.current
    prepareSegmentationForImageLoad()
    setIsLoading(true)
    setError(null)
    const start = performance.now()
    const displayName = source instanceof File ? source.name : source.name
    try {
      const result = await loadImage(source)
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
            if (matchingSegmentation) {
              queueSegmentationForImage(
                matchingSegmentation,
                loaded.loader,
              )
            }
            setReplacing(false)
          })
        })
      } else {
        setImage(loaded)
        if (matchingSegmentation) {
          queueSegmentationForImage(matchingSegmentation, loaded.loader)
        }
      }
    } catch (err) {
      if (loadGeneration !== loadGenerationRef.current) return
      console.error(err)
      setError(err instanceof Error ? err.message : 'Failed to load image')
    } finally {
      if (loadGeneration === loadGenerationRef.current) setIsLoading(false)
    }
  }

  // A matching segmentation remains attached to the image command until the
  // intended loader is committed. This prevents GeoJSON from loading against
  // the outgoing image during replacement.
  useEffect(() => {
    if (pendingImageLoad) {
      void loadFile(
        pendingImageLoad.source,
        pendingImageLoad.segmentation,
      )
      onPendingImageLoadConsumed()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingImageLoad])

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

    if (isGrayscaleEnabled()) {
      if (visible[index]) return

      if (!loaded.includes(index)) {
        if (loaded.length < MAX_VIV_CHANNELS) {
          setLoadedChannels((prev) => [...prev, index])
        } else {
          const evict = loaded.find((c) => !visible[c])
          if (evict === undefined) return
          setLoadedChannels((prev) => prev.map((c) => (c === evict ? index : c)))
        }
      }
      setChannelsVisible((prev) => prev.map((_, i) => i === index))
      return
    }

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
  }, [isGrayscaleEnabled])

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

  const {
    clearAnnotationModalHistogram,
    copyPaneAnnotationHistograms,
    copyAnnotationHistogramCsv,
    copySelectedAnnotationHistogramCsv,
    measurementDomainMax: annotationMeasurementDomainMax,
    measurementIntegerValues: annotationMeasurementIntegerValues,
    annotationModalHistogram,
  } = useAnnotationMeasurements({
    paneId,
    image,
    annotations,
    setAnnotations,
    visibleChannelIndices,
    channelCount: colors.length,
    selectionCount: selections.length,
    annotationHistogramModal,
    onAnnotationHistogramExporterChange,
  })

  // Recompute per-channel histograms from the stable processing input. Walks the lowest
  // pyramid level once per channel — same cost as the auto-contrast pass and
  // small enough (~512x512 for Orion) that we don't bother fusing the two.
  useEffect(() => {
    if (!image || !processingInputLoader || selections.length === 0) {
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
      processingInputLoader[processingInputLoader.length - 1],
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
  }, [image, processingInputLoader, selections.length])

  const setAnnotationToolActive = useCallback((tool: ActiveAnnotationTool | null) => {
    setAnnotationTool(tool)
    if (tool) setPickedSegmentation(null)
  }, [setAnnotationTool, setPickedSegmentation])

  const prepareSmartSegmentation = useCallback(() => {
    setPickedSegmentation(null)
    setSelectedAnnotationId(null)
  }, [setPickedSegmentation, setSelectedAnnotationId])

  const commitSmartSegmentation = useCallback(({
    points,
    namePrefix,
    provenance,
  }: SmartSegmentationCommit) => {
    addAnnotation(points, 'polygon', {
      namePrefix,
      smartSegmentation: provenance,
    })
  }, [addAnnotation])

  const {
    addModel: addSmartSegmentationModel,
    channel: smartSegmentationChannel,
    globallyBusy: smartSegmentationGlobalBusy,
    modelBusy: smartSegmentationModelBusy,
    modelId: smartSegmentationModelId,
    models: smartSegmentationModels,
    mode: smartSegmentationMode,
    removeSelectedModel: removeSelectedSmartSegmentationModel,
    retry: retrySmartSegmentation,
    run: runSmartSegmentation,
    selectModel: selectSmartSegmentationModel,
    setChannel: setSmartSegmentationChannel,
    setMode: setSmartSegmentationMode,
    ui: smartSegmentationUi,
  } = useSmartSegmentation({
    image,
    visibleChannelIndices,
    channelCount: colors.length,
    onStart: prepareSmartSegmentation,
    onCommit: commitSmartSegmentation,
  })

  // Selecting an annotation from the sidebar list pops the floating AnnotationInspector;
  // clear any picked cell so its inspector (same bottom-left slot) doesn't
  // stack on top. The viewer's click path already clears the other way around.
  const selectAnnotationFromList = useCallback((id: string | null) => {
    setSelectedAnnotationId(id)
    if (id) setPickedSegmentation(null)
  }, [setPickedSegmentation, setSelectedAnnotationId])

  usePaneKeyboardShortcuts({
    isActive,
    hasImage: image !== null,
    hasOpenCopyDialog:
      copyAnnotationChannels !== null || copyPaneAnnotationChannels !== null,
    annotationTool,
    selectedAnnotationId,
    hasPickedSegmentation: pickedSegmentation !== null,
    hasAnnotations: annotations.length > 0,
    hasChannels: colors.length > 0,
    hasVisibleChannels: visibleChannelIndices.length > 0,
    canCopyAnnotationsToPanes: canCopyAnnotations,
    actions: {
      clearAnnotationSelection: () => setSelectedAnnotationId(null),
      copyAnnotationsToPanes: copyAnnotationsToOtherPanes,
      deleteAnnotation,
      openCopyPaneAnnotations: openCopyPaneAnnotationChannelsDialog,
      openCopySelectedAnnotation: openCopyAnnotationChannelsDialog,
      setAnnotationTool: setAnnotationToolActive,
      undoAnnotationAction: undoLastAnnotationAction,
    },
  })

  const snapshotLegend = useMemo<SnapshotLegend>(() => {
    const sourceChannels = image?.metadata?.Pixels?.Channels ?? []
    return {
      imageName: image?.fileName ?? 'Image',
      channels: visibleChannelIndices.map((channelIndex) => ({
        name: sourceChannels[channelIndex]?.Name ?? `Channel ${channelIndex}`,
        color: grayscaleEnabled
          ? [255, 255, 255]
          : colors[channelIndex] ?? [255, 255, 255],
      })),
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
    colors,
    grayscaleEnabled,
    image,
    annotations,
    selectedAnnotationId,
    visibleChannelIndices,
  ])
  const snapshotScaleBar = useMemo(
    () => calculateViewScaleBar(
      (viewState ?? initialViewState)?.zoom ?? 0,
      image?.metadata,
    ),
    [image, initialViewState, viewState],
  )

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
    setAnnotationHistogramModal(null)
    setHistogramModalChannel(index)
  }, [setAnnotationHistogramModal])

  const openAnnotationHistogramModal = useCallback((annotationId: string, channelIndex: number) => {
    setHistogramModalChannel(null)
    clearAnnotationModalHistogram()
    setAnnotationHistogramModal({ annotationId, channelIndex })
  }, [clearAnnotationModalHistogram, setAnnotationHistogramModal])

  usePaneMenu({
    paneId,
    isActive,
    image,
    hasSegmentation: segmentation !== null,
    downcastEnabled,
    canDowncast,
    canClosePane: onClosePane !== undefined,
    annotationTool,
    annotations,
    selectedAnnotationId,
    pickedSegmentation,
    canCopyAnnotationsToPanes: canCopyAnnotations,
    canUndoAnnotationAction,
    visibleChannelIndices,
    channelCount: colors.length,
    actions: {
      closeImage,
      closePane: requestClosePane,
      closeSegmentation: clearSegmentation,
      copyAnnotationsToPanes: copyAnnotationsToOtherPanes,
      deleteAnnotation,
      exportAnnotations,
      openCopyImageHistograms: openCopyPaneAnnotationChannelsDialog,
      openCopySelectedHistogram: openCopyAnnotationChannelsDialog,
      openImageHistogram: openHistogramModal,
      openMorphology,
      openAnnotationHistogram: openAnnotationHistogramModal,
      openThresholding,
      openViewExport: setExportDialogScale,
      setAnnotationTool: setAnnotationToolActive,
      clearAnnotationSelection: () => setSelectedAnnotationId(null),
      toggleDowncast,
      undoAnnotationAction: undoLastAnnotationAction,
    },
  })

  const beginSnapshotExport = useCallback(
    (request: SnapshotExportRequest) => {
      if (!image) return
      setExportDialogScale(null)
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
        snapshotLegend,
        snapshotScaleBar,
      ).catch((error) => {
        console.error('view snapshot export failed:', error)
        window.alert(
          error instanceof Error
            ? error.message
            : 'The image view could not be exported.',
        )
      })
    },
    [image, snapshotLegend, snapshotScaleBar],
  )

  const capturePendingSnapshot = useCallback(
    (canvas: HTMLCanvasElement) => {
      if (!pendingSnapshot || !image || snapshotCapturingRef.current) return
      snapshotCapturingRef.current = true
      // exportViewSnapshot copies the WebGL canvas into a separate 2D canvas
      // before its first await. Restore overlays immediately after that copy
      // instead of leaving the live viewer bare while the save dialog is open.
      const exportPromise = exportViewSnapshot(
        canvas,
        image.fileName,
        pendingSnapshot,
        snapshotLegend,
        snapshotScaleBar,
      )
      setPendingSnapshot(null)
      void exportPromise
        .catch((error) => {
          console.error('view snapshot export failed:', error)
          window.alert(
            error instanceof Error
              ? error.message
              : 'The image view could not be exported.',
          )
        })
        .finally(() => {
          snapshotCapturingRef.current = false
        })
    },
    [image, pendingSnapshot, snapshotLegend, snapshotScaleBar],
  )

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
      const channelName =
        image?.metadata?.Pixels?.Channels?.[channelIndex]?.Name ??
        `Channel ${channelIndex}`
      await navigator.clipboard.writeText(histogramToCsv(h, channelName))
    },
    [activeLoader, downcastEnabled, image, sourcePixelType],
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
    () =>
      grayscaleEnabled
        ? loadedSlots.map(() => [255, 255, 255] as [number, number, number])
        : loadedSlots.map((i) => colors[i]),
    [loadedSlots, colors, grayscaleEnabled],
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

  const dropZoneAt = (e: React.DragEvent): PaneDropZone => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - rect.left) / rect.width
    const y = (e.clientY - rect.top) / rect.height
    if (x >= 0.25 && x <= 0.75 && y >= 0.25 && y <= 0.75) return 'center'

    const distances: [PaneDropZone, number][] = [
      ['left', x],
      ['right', 1 - x],
      ['top', y],
      ['bottom', 1 - y],
    ]
    distances.sort((a, b) => a[1] - b[1])
    return distances[0][0]
  }

  const clearDropState = useCallback(() => {
    setDragOver(false)
    setDropZone(null)
  }, [])

  useEffect(() => {
    window.addEventListener('dragend', clearDropState)
    window.addEventListener('drop', clearDropState)
    return () => {
      window.removeEventListener('dragend', clearDropState)
      window.removeEventListener('drop', clearDropState)
    }
  }, [clearDropState])

  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    const paneDrag = isPaneDrag(e)
    e.dataTransfer.dropEffect = paneDrag ? 'move' : 'copy'
    if (paneDrag && isDragSource) {
      clearDropState()
      return
    }
    setDragOver(!paneDrag)
    setDropZone(dropZoneAt(e))
  }
  const onDragLeave = (e: React.DragEvent) => {
    // Ignore spurious leave events when transitioning to a child element.
    if (e.currentTarget.contains(e.relatedTarget as Node)) return
    clearDropState()
  }
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    const zone = dropZoneAt(e)
    clearDropState()
    const srcId = e.dataTransfer.getData(PANE_DRAG_MIME)
    if (srcId) {
      if (srcId !== paneId) onPaneDrop(srcId, zone)
      return
    }
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length > 0) onLoadFiles(files, zone)
  }

  const onLabelDragStart = (e: React.DragEvent) => {
    e.dataTransfer.setData(PANE_DRAG_MIME, paneId)
    e.dataTransfer.effectAllowed = 'move'
    setIsDragSource(true)
  }
  const onLabelDragEnd = () => {
    setIsDragSource(false)
    clearDropState()
  }

  const selectedAnnotation = selectedAnnotationId
    ? annotations.find((annotation) => annotation.id === selectedAnnotationId) ?? null
    : null
  const annotationHistogramAnnotation = annotationHistogramModal
    ? annotations.find((annotation) => annotation.id === annotationHistogramModal.annotationId) ?? null
    : null
  const copySelectedAnnotation = copyAnnotationChannels
    ? annotations.find((annotation) => annotation.id === copyAnnotationChannels.annotationId) ?? null
    : null
  const annotationHistogramDomainMax = annotationMeasurementDomainMax
  const annotationHistogramContrast =
    annotationHistogramModal === null
      ? [0, annotationHistogramDomainMax] as [number, number]
      : downcastEnabled
      ? preDowncastLimits?.[annotationHistogramModal.channelIndex] ??
        autoContrastLimits?.[annotationHistogramModal.channelIndex] ??
        [0, annotationHistogramDomainMax] as [number, number]
      : contrastLimits[annotationHistogramModal.channelIndex] ??
        [0, annotationHistogramDomainMax] as [number, number]

  return (
    <div
      ref={containerRef}
      className={`pane${showActive && isActive ? ' active' : ''}${
        annotationMode ? ' annotating' : ''
      }${
        annotationTool === 'smart' && smartSegmentationGlobalBusy
          ? ' smart-segmentation-busy'
          : ''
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
      {dropZone && (
        <div className="pane-drop-overlay" aria-hidden="true">
          <div className={`pane-drop-preview ${dropZone}`} />
        </div>
      )}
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
        <button className="btn-icon" onClick={onSplitRight} title="Split right">
          |
        </button>
        <button className="btn-icon" onClick={onSplitBelow} title="Split below">
          -
        </button>
        {onClosePane && (
          <button
            className="btn-icon"
            onClick={requestClosePane}
            title="Close pane"
          >
            x
          </button>
        )}
      </div>

      {!hasImage && !replacing && (
        <div className={`dropzone${dragOver ? ' dragover' : ''}`}>
          <h1>WSI viewer</h1>
          <p>Drag and drop TIFF, JPEG, PNG, OpenSlide, or OME-Zarr images, optionally with GeoJSON segmentation</p>
          <button className="btn" onClick={() => fileInputRef.current?.click()}>
            Or choose files
          </button>
          <button
            className="btn"
            onClick={() => window.ipcRenderer.send('image:pick-zarr')}
          >
            Choose OME-Zarr folder
          </button>
          <input
            ref={fileInputRef}
            className="file-input"
            type="file"
            accept=".tif,.tiff,.ome.tif,.ome.tiff,.png,.jpg,.jpeg,.avs,.bif,.czi,.dcm,.mrxs,.ndpi,.scn,.svs,.svslide,.vms,.vmu,.geojson,.json"
            multiple
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              if (files.length > 0) onLoadFiles(files, 'center')
              // Reset so picking the same file(s) again still fires change.
              e.target.value = ''
            }}
          />
          {otherPanes.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center' }}>
              <p style={{ color: '#888', fontSize: '0.8rem', margin: 0 }}>Or mirror another pane:</p>
              {otherPanes.map((img, i) => (
                <button key={i} className="btn" onClick={() => setImage(img)}>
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
          imageMetadata={image?.metadata}
          contrastLimits={activeContrastLimits}
          colors={activeColors}
          channelsVisible={activeVisible}
          selections={activeSelections}
          invertBackground={invertEnabled}
          exportOverlaysVisible={
            pendingSnapshot === null || pendingSnapshot.includeOverlays
          }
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
          annotations={annotations}
          selectedAnnotationId={selectedAnnotationId}
          annotationFillMode={annotationFillMode}
          annotationTool={annotationTool}
          smartSegmentationBusy={smartSegmentationGlobalBusy}
          onViewportLoad={onViewportLoad}
          onViewStateChange={({ viewState: vs }) => onViewStateChange(vs)}
          onAfterRender={capturePendingSnapshot}
          onPickFeature={setPickedSegmentation}
          onCreateAnnotation={addAnnotation}
          onSmartSegment={(point) => {
            void runSmartSegmentation(point)
          }}
          onUpdateAnnotationPoints={updateAnnotationPoints}
          onCommitAnnotationEdit={commitAnnotationPointsEdit}
          onSelectAnnotation={setSelectedAnnotationId}
        />
      )}

      {hasImage && segmentation && pickedSegmentation && (
        <SegmentationInspector
          picked={pickedSegmentation}
          onClose={() => setPickedSegmentation(null)}
        />
      )}

      {hasImage && selectedAnnotation && (
        <AnnotationInspector
          annotation={selectedAnnotation}
          onClose={() => setSelectedAnnotationId(null)}
          onRename={renameAnnotation}
          onCopyAnnotationHistogram={copyAnnotationHistogramCsv}
          onExpandAnnotationHistogram={openAnnotationHistogramModal}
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
          integerValues={
            downcastEnabled ||
            (sourcePixelType !== 'float' && sourcePixelType !== 'double')
          }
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
          appliedCount={morphologyAppliedCount}
          preview={morphologyPreviewEnabled}
          onPreviewChange={setMorphologyPreviewEnabled}
          onChange={handleMorphologyChange}
          onSave={handleMorphologySave}
          onReset={handleMorphologyReset}
          onClose={closeMorphology}
        />
      )}

      {hasImage && thresholdingOpen && image && (
        <ThresholdModal
          channelNames={colors.map(
            (_, i) =>
              image.metadata?.Pixels?.Channels?.[i]?.Name ?? `Channel ${i}`,
          )}
          visibleChannels={channelsVisible}
          histograms={histograms}
          channelColors={colors}
          domainMax={effectiveDomainMax}
          integerValues={
            sourcePixelType !== 'float' && sourcePixelType !== 'double'
          }
          appliedCount={morphologyAppliedCount}
          preview={thresholdPreviewEnabled}
          onPreviewChange={setThresholdPreviewEnabled}
          onChange={handleThresholdChange}
          onSave={handleThresholdSave}
          onReset={handleMorphologyReset}
          onClose={closeThresholding}
        />
      )}

      {hasImage && annotationHistogramModal && annotationHistogramAnnotation && image && (
        <HistogramModal
          channelIndex={annotationHistogramModal.channelIndex}
          channelName={`${annotationHistogramAnnotation.name} · ${
            image.metadata?.Pixels?.Channels?.[annotationHistogramModal.channelIndex]?.Name ??
            `Channel ${annotationHistogramModal.channelIndex}`
          }`}
          histogram={annotationModalHistogram}
          color={colors[annotationHistogramModal.channelIndex] ?? [255, 255, 255]}
          contrastMin={annotationHistogramContrast[0]}
          contrastMax={annotationHistogramContrast[1]}
          domainMax={annotationHistogramDomainMax}
          integerValues={annotationMeasurementIntegerValues}
          showContrastWindow={false}
          onCopyCsv={(onProgress, signal) =>
            copyAnnotationHistogramCsv(
              annotationHistogramModal.annotationId,
              annotationHistogramModal.channelIndex,
              onProgress,
              signal,
            )
          }
          onClose={() => {
            setAnnotationHistogramModal(null)
            clearAnnotationModalHistogram()
          }}
        />
      )}

      {hasImage && exportDialogScale !== null && (
        <ExportViewDialog
          scale={exportDialogScale}
          onExport={beginSnapshotExport}
          onClose={() => setExportDialogScale(null)}
        />
      )}

      {hasImage && copyAnnotationChannels && copySelectedAnnotation && image && (
        <CopyAnnotationChannelsDialog
          title="Copy Annotation Histogram"
          subtitle={copySelectedAnnotation.name}
          channelNames={colors.map(
            (_, index) =>
              image.metadata?.Pixels?.Channels?.[index]?.Name ??
              `Channel ${index}`,
          )}
          initialChannels={copyAnnotationChannels.initialChannels}
          onCopy={(channelIndices) => {
            setCopyAnnotationChannels(null)
            void copySelectedAnnotationHistogramCsv(
              copySelectedAnnotation.id,
              channelIndices,
            ).catch((error) => {
              console.warn('Annotation histogram copy failed:', error)
            })
          }}
          onClose={() => setCopyAnnotationChannels(null)}
        />
      )}

      {hasImage && copyPaneAnnotationChannels && image && (
        <CopyAnnotationChannelsDialog
          title="Copy Image Annotation Histograms"
          subtitle={`${image.fileName} · ${annotations.length} ${
            annotations.length === 1 ? 'annotation' : 'annotations'
          }`}
          channelNames={colors.map(
            (_, index) =>
              image.metadata?.Pixels?.Channels?.[index]?.Name ??
              `Channel ${index}`,
          )}
          initialChannels={copyPaneAnnotationChannels}
          onCopy={(channelIndices) => {
            setCopyPaneAnnotationChannels(null)
            void copyPaneAnnotationHistograms(channelIndices).catch((error) => {
              console.warn('Image annotation histogram copy failed:', error)
            })
          }}
          onClose={() => setCopyPaneAnnotationChannels(null)}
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
          grayscaleEnabled={grayscaleEnabled}
          invertEnabled={invertEnabled}
          onToggleGrayscale={toggleGrayscale}
          onToggleInvert={toggleInvert}
          castType={(activeLoader?.[0] as { dtype?: string })?.dtype ?? 'Uint8'}
          onExpandHistogram={openHistogramModal}
          onResetHistogram={resetChannelContrast}
          annotationTool={annotationTool}
          smartSegmentationMode={smartSegmentationMode}
          smartSegmentationChannel={smartSegmentationChannel}
          smartSegmentationBusy={smartSegmentationGlobalBusy}
          smartSegmentationMessage={smartSegmentationUi.message}
          smartSegmentationProgress={smartSegmentationUi.progress}
          smartSegmentationError={smartSegmentationUi.error}
          annotations={annotations}
          selectedAnnotationId={selectedAnnotationId}
          annotationFillMode={annotationFillMode}
          canCopyAnnotationsToPanes={canCopyAnnotations}
          onCopyAnnotationsToPanes={copyAnnotationsToOtherPanes}
          onSetAnnotationFillMode={setAnnotationFillMode}
          onImportAnnotations={(file) => {
            void loadGeoJsonFile(file)
          }}
          onExportAnnotations={exportAnnotations}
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
          onSetAnnotationTool={setAnnotationToolActive}
          onSetSmartSegmentationMode={setSmartSegmentationMode}
          onSetSmartSegmentationChannel={setSmartSegmentationChannel}
          smartSegmentationModels={smartSegmentationModels}
          smartSegmentationModelId={smartSegmentationModelId}
          smartSegmentationModelBusy={smartSegmentationModelBusy}
          onSetSmartSegmentationModel={selectSmartSegmentationModel}
          onAddSmartSegmentationModel={() => {
            void addSmartSegmentationModel()
          }}
          onRemoveSmartSegmentationModel={() => {
            void removeSelectedSmartSegmentationModel()
          }}
          onRetrySmartSegmentation={retrySmartSegmentation}
          onSelectAnnotation={selectAnnotationFromList}
          onDeleteAnnotation={deleteAnnotation}
          onToggleSegmentation={toggleSegmentationVisible}
          onSetSegmentationMode={setSegmentationMode}
          onSetSegmentationColorMode={setSegmentationColorMode}
          onSetSegmentationSingleColor={setSegmentationSingleColor}
          onSetSegmentationClassOverride={setSegmentationClassOverride}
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
