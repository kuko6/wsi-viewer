import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import { loadAnyTiff } from '../lib/loaders'
import { track } from '../lib/leakProbe'
import { releaseLoaderArray, releaseSegmentation } from '../lib/imageLifecycle'
import {
  DEFAULT_SEGMENTATION_COLOR,
  enumerateSegmentationClasses,
  loadGeoJsonSegmentation,
} from '../lib/geojson'
import { LowDprViewer } from './LowDprViewer'
import { ControlsPanel } from './ControlsPanel'
import { SegmentationInspector } from './SegmentationInspector'

const PANE_DRAG_MIME = 'application/x-pane-id'

export function Pane(props: {
  paneId: string
  image: LoadedImage | null
  setImage: (img: LoadedImage | null, opts?: { mirror?: boolean }) => void
  otherPanes: LoadedImage[]
  paneLabel: string | null
  viewState: any | null
  flex: number
  pendingFile?: File
  pendingSegmentationFile?: File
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

  // Initialize per-pane channel state whenever the image identity changes.
  useEffect(() => {
    if (!image) {
      loadGenerationRef.current++
      setSelections([])
      setColors([])
      setContrastLimits([])
      setChannelsVisible([])
      setRenderTime(null)
      setSegmentation(null)
      setSegmentationError(null)
      setPickedSegmentation(null)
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
        // Leave RGB-named channels at [0, 255]; only update the rest.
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

  const loadFile = async (file: File) => {
    const loadGeneration = ++loadGenerationRef.current
    setIsLoading(true)
    setError(null)
    setSegmentation(null)
    setSegmentationError(null)
    const start = performance.now()
    try {
      const result = await loadAnyTiff(file)
      const t = performance.now() - start
      const loaded = {
        loader: result.data,
        metadata: result.metadata,
        fileName: file.name,
        loadTime: t,
      }
      if (loadGeneration !== loadGenerationRef.current) {
        releaseLoaderArray(result.data)
        return
      }
      track(loaded, 'loadedImage')
      // Also track the pyramid level the contrast estimate pins, so we can
      // tell whether retention is "whole LoadedImage" vs "just the level".
      if (result.data.length > 0) track(result.data[result.data.length - 1], 'lowestPyramid')
      setImage(loaded)
    } catch (err) {
      if (loadGeneration !== loadGenerationRef.current) return
      console.error(err)
      setError(err instanceof Error ? err.message : 'Failed to load image')
    } finally {
      if (loadGeneration === loadGenerationRef.current) setIsLoading(false)
    }
  }

  const loadSegmentationFile = async (file: File) => {
    setSegmentationLoading(true)
    setSegmentationError(null)
    try {
      const loaded = await loadGeoJsonSegmentation(file)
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

  // These three are passed to the memoized ChannelsList — they must have
  // stable references across renders or the memo won't skip work during pan.
  const toggleChannel = useCallback((index: number) => {
    setChannelsVisible((prev) => {
      const next = [...prev]
      if (!prev[index]) {
        const activeCount = prev.filter(Boolean).length
        if (activeCount >= MAX_VIV_CHANNELS) return prev
      }
      next[index] = !next[index]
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

  // Viv caps at 10 channels per render; pass only the visible subset.
  const active = useMemo(() => {
    const sel: any[] = []
    const col: [number, number, number][] = []
    const cl: [number, number][] = []
    for (let i = 0; i < selections.length; i++) {
      if (channelsVisible[i]) {
        sel.push(selections[i])
        col.push(colors[i])
        cl.push(contrastLimits[i])
      }
    }
    return { selections: sel, colors: col, contrastLimits: cl, visible: sel.map(() => true) }
  }, [selections, colors, contrastLimits, channelsVisible])

  const activeCount = active.selections.length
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
      className={`pane${reorderTarget ? ' reorder-target' : ''}`}
      style={{ flex: `${flex} 1 0` }}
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

      {!hasImage && (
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
          loader={image?.loader ?? null}
          contrastLimits={active.contrastLimits}
          colors={active.colors}
          channelsVisible={active.visible}
          selections={active.selections}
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

      {hasImage && controlsOpen && image && (
        <ControlsPanel
          image={image}
          viewState={viewState}
          renderTime={renderTime}
          colors={colors}
          contrastLimits={contrastLimits}
          channelsVisible={channelsVisible}
          activeCount={activeCount}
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
          onLoadSegmentation={loadSegmentationFile}
          onClearSegmentation={() => {
            setSegmentation(null)
            setSegmentationError(null)
            setPickedSegmentation(null)
          }}
          onHide={() => setControlsOpen(false)}
          onClose={closeImage}
        />
      )}
    </div>
  )
}
