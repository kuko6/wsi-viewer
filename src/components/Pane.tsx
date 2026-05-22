import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getDefaultInitialViewState } from '@hms-dbmi/viv'
import { MAX_VIV_CHANNELS } from '../constants'
import type { LoadedImage, OtherPaneInfo } from '../types'
import { COLOR_PALETTE, hexToRgb } from '../lib/color'
import { estimateContrastLimits, getDomainMax } from '../lib/contrast'
import { loadAnyTiff } from '../lib/loaders'
import { LowDprViewer } from './LowDprViewer'
import { ControlsPanel } from './ControlsPanel'

export function Pane(props: {
  image: LoadedImage | null
  setImage: (img: LoadedImage | null) => void
  otherPanes: OtherPaneInfo[]
  paneLabel: string | null
  viewState: any | null
  onViewStateChange: (vs: any) => void
  onComputedViewState: (vs: any) => void
  onSplit?: () => void
  onClosePane?: () => void
}) {
  const {
    image,
    setImage,
    otherPanes,
    paneLabel,
    viewState,
    onViewStateChange,
    onComputedViewState,
    onSplit,
    onClosePane,
  } = props

  const [selections, setSelections] = useState<any[]>([])
  const [colors, setColors] = useState<[number, number, number][]>([])
  const [contrastLimits, setContrastLimits] = useState<[number, number][]>([])
  const [channelsVisible, setChannelsVisible] = useState<boolean[]>([])
  const [renderTime, setRenderTime] = useState<number | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [dims, setDims] = useState({ width: 0, height: 0 })
  const [controlsOpen, setControlsOpen] = useState(true)

  const containerRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const renderStartRef = useRef(0)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const obs = new ResizeObserver(([entry]) => {
      setDims({ width: entry.contentRect.width, height: entry.contentRect.height })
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      setSelections([])
      setColors([])
      setContrastLimits([])
      setChannelsVisible([])
      setRenderTime(null)
      return
    }
    const meta = image.metadata
    const sizeC = meta?.Pixels?.SizeC ?? 1
    const pixelType = meta?.Pixels?.Type ?? 'uint16'
    const domainMax = getDomainMax(pixelType)

    const newSelections: any[] = []
    const newColors: [number, number, number][] = []
    const newContrastLimits: [number, number][] = []

    for (let c = 0; c < sizeC; c++) {
      newSelections.push({ t: 0, c, z: 0 })
      const omeCh = meta?.Pixels?.Channels?.[c] as { Color?: [number, number, number, number?] } | undefined
      if (omeCh?.Color) {
        newColors.push([omeCh.Color[0], omeCh.Color[1], omeCh.Color[2]])
      } else {
        newColors.push(COLOR_PALETTE[c % COLOR_PALETTE.length] as [number, number, number])
      }
      newContrastLimits.push([0, domainMax])
    }

    setSelections(newSelections)
    setColors(newColors)
    setContrastLimits(newContrastLimits)
    setChannelsVisible(Array.from({ length: sizeC }, (_, i) => i === 0))
    setRenderTime(null)
    renderStartRef.current = performance.now()

    estimateContrastLimits(image.loader, sizeC, domainMax)
      .then((auto) => setContrastLimits(auto))
      .catch((e) => console.warn('auto-contrast failed:', e))
  }, [image])

  const onViewportLoad = useCallback(() => {
    if (renderTime === null && renderStartRef.current > 0) {
      const t = performance.now() - renderStartRef.current
      setRenderTime(t)
    }
  }, [renderTime])

  const loadFile = async (file: File) => {
    setIsLoading(true)
    setError(null)
    const start = performance.now()
    try {
      const result = await loadAnyTiff(file)
      const t = performance.now() - start
      setImage({
        loader: result.data,
        metadata: result.metadata,
        fileName: file.name,
        loadTime: t,
      })
    } catch (err) {
      console.error(err)
      setError(err instanceof Error ? err.message : 'Failed to load image')
    } finally {
      setIsLoading(false)
    }
  }

  const toggleChannel = (index: number) => {
    setChannelsVisible((prev) => {
      const next = [...prev]
      if (!prev[index]) {
        const activeCount = prev.filter(Boolean).length
        if (activeCount >= MAX_VIV_CHANNELS) return prev
      }
      next[index] = !next[index]
      return next
    })
  }

  const setChannelColor = (index: number, hex: string) => {
    setColors((prev) => {
      const next = [...prev]
      next[index] = hexToRgb(hex)
      return next
    })
  }

  const setChannelContrast = (index: number, min: number, max: number) => {
    setContrastLimits((prev) => {
      const next = [...prev]
      next[index] = [min, max]
      return next
    })
  }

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

  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(true)
  }
  const onDragLeave = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
  }
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    const files = e.dataTransfer?.files
    if (files && files.length === 1) {
      loadFile(files[0])
    } else if (files && files.length > 1) {
      setError('Please drop a single file.')
    }
  }

  return (
    <div
      ref={containerRef}
      className="pane"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {paneLabel && (
        <div className="pane-label">
          <span>{paneLabel}</span>
          <div style={{ flex: 1 }} />
          {onSplit && (
            <button className="btn-icon" onClick={onSplit} title="Split right">
              ⊞
            </button>
          )}
          {onClosePane && (
            <button className="btn-icon" onClick={onClosePane} title="Close pane">
              ✕
            </button>
          )}
        </div>
      )}

      {!hasImage && (
        <div className={`dropzone${dragOver ? ' dragover' : ''}`}>
          <h1>Viv Local Perf Test</h1>
          <p>Drag and drop an OME-TIFF or plain TIFF here</p>
          <button className="btn" onClick={() => fileInputRef.current?.click()}>
            Or choose a file
          </button>
          <input
            ref={fileInputRef}
            className="file-input"
            type="file"
            accept=".tif,.tiff,.ome.tif,.ome.tiff"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) loadFile(file)
            }}
          />
          {otherPanes.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center' }}>
              <p style={{ color: '#888', fontSize: '0.8rem', margin: 0 }}>Or mirror another pane:</p>
              {otherPanes.map((p, i) => (
                <button key={i} className="btn" onClick={() => setImage(p.image)}>
                  Mirror {p.label} ({p.image.fileName})
                </button>
              ))}
            </div>
          )}
          {isLoading && <div className="loading">Loading...</div>}
          {error && <div className="error">{error}</div>}
        </div>
      )}

      {hasImage && dims.width > 0 && dims.height > 0 && initialViewState && (
        <LowDprViewer
          loader={image!.loader}
          contrastLimits={active.contrastLimits}
          colors={active.colors}
          channelsVisible={active.visible}
          selections={active.selections}
          height={dims.height}
          width={dims.width}
          initialViewState={initialViewState}
          viewState={viewState}
          onViewportLoad={onViewportLoad}
          onViewStateChange={({ viewState: vs }) => onViewStateChange(vs)}
        />
      )}

      {hasImage && !controlsOpen && (
        <button
          className="controls-toggle"
          onClick={() => setControlsOpen(true)}
          title="Show controls"
        >
          ◀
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
          onToggleChannel={toggleChannel}
          onSetChannelColor={setChannelColor}
          onSetChannelContrast={setChannelContrast}
          onHide={() => setControlsOpen(false)}
          onClose={() => setImage(null)}
        />
      )}
    </div>
  )
}
