import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ColorPaletteExtension,
  DetailView,
  DETAIL_VIEW_ID,
  getDefaultInitialViewState,
  loadMultiTiff,
  loadOmeTiff,
  VivViewer,
} from '@hms-dbmi/viv'

// Viv 0.21 hardcodes MAX_CHANNELS=10 in its WebGL shaders and throws if you
// pass more. Files with >10 channels (e.g. 18-channel multiplex) must be
// down-selected before being passed to the viewer.
const MAX_VIV_CHANNELS = 10

// Equivalent of PictureInPictureViewer without the overview view, but with
// `useDevicePixels: false` so canvas textures stay at logical (1x) resolution
// instead of device-pixel (2x on Retina). Cuts texture VRAM ~4x on Retina —
// PictureInPictureViewer doesn't expose this knob.
function LowDprViewer(props: {
  loader: any[]
  contrastLimits: [number, number][]
  colors: [number, number, number][]
  channelsVisible: boolean[]
  selections: any[]
  height: number
  width: number
  initialViewState: any
  viewState: any | null
  onViewportLoad?: () => void
  onViewStateChange?: (args: { viewState: object }) => void
}) {
  const { height, width, initialViewState, viewState, onViewStateChange } = props
  const detailView = useMemo(
    () => new DetailView({ id: DETAIL_VIEW_ID, height, width }),
    [height, width],
  )
  const extensions = useMemo(() => [new ColorPaletteExtension()], [])
  const layerConfig = {
    loader: props.loader,
    contrastLimits: props.contrastLimits,
    colors: props.colors,
    channelsVisible: props.channelsVisible,
    selections: props.selections,
    onViewportLoad: props.onViewportLoad,
    extensions,
  }
  const effective = viewState ?? initialViewState
  return (
    <VivViewer
      layerProps={[layerConfig]}
      views={[detailView]}
      viewStates={[{ ...(effective as object), id: DETAIL_VIEW_ID }]}
      onViewStateChange={onViewStateChange}
      // @ts-expect-error VivViewer accepts useDevicePixels but isn't in its .d.ts
      useDevicePixels={false}
    />
  )
}

// Electron sets a non-standard `path` (absolute fs path) on dropped/picked
// File objects in this version. loadMultiTiff needs it.
type ElectronFile = File & { path: string }

// Viv 0.21's OME-XML→JSON converter keys child elements by `nodeName`, which
// keeps namespace prefixes (`ome:Image`) — its Zod schema then can't find
// `Image` and rejects the file. tifffile.py writes prefixed OME-XML;
// bioformats does not. Patch DOMParser locally for the duration of the load
// to drop namespace prefixes on element names, xmlns:* decls, and
// prefixed attributes (e.g. xsi:schemaLocation).
async function loadOmeTiffStripNs(file: File) {
  const proto = DOMParser.prototype
  const orig = proto.parseFromString
  proto.parseFromString = function (input: string, type: DOMParserSupportedType) {
    if (typeof input === 'string' && /<[a-zA-Z][\w-]*:[A-Z]/.test(input)) {
      input = input
        .replace(/<(\/?)[a-zA-Z][\w-]*:/g, '<$1')
        .replace(/\sxmlns:[\w-]+="[^"]*"/g, '')
        .replace(/\s[a-zA-Z][\w-]*:[a-zA-Z][\w-]*="[^"]*"/g, '')
    }
    return orig.call(this, input, type)
  }
  try {
    return await loadOmeTiff(file, { images: 'first' })
  } finally {
    proto.parseFromString = orig
  }
}

// Try OME-TIFF first; fall back to single-channel plain-TIFF via loadMultiTiff.
async function loadAnyTiff(file: File) {
  try {
    return await loadOmeTiffStripNs(file)
  } catch (omeErr) {
    console.log('[loadAnyTiff] not an OME-TIFF, falling back to loadMultiTiff:', omeErr)
    const ef = file as ElectronFile
    if (!ef.path) {
      throw new Error('Electron did not provide file.path; cannot load non-OME TIFF')
    }
    return await loadMultiTiff(
      [[{ c: 0, t: 0, z: 0 }, ef]],
      { name: file.name },
    )
  }
}

const COLOR_PALETTE = [
  [0, 0, 255],
  [0, 255, 0],
  [255, 0, 255],
  [255, 255, 0],
  [255, 128, 0],
  [0, 255, 255],
  [255, 255, 255],
  [255, 0, 0],
]

function hexToRgb(hex: string): [number, number, number] {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex)
  if (!result) return [255, 255, 255]
  return [
    Number.parseInt(result[1], 16),
    Number.parseInt(result[2], 16),
    Number.parseInt(result[3], 16),
  ]
}

function rgbToHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

function percentileRange(
  data: ArrayLike<number>,
  loPct: number,
  hiPct: number,
): [number, number] {
  const N = data.length
  if (N === 0) return [0, 1]
  const TARGET = 50000
  const stride = Math.max(1, Math.floor(N / TARGET))
  const samples: number[] = []
  for (let i = 0; i < N; i += stride) samples.push(data[i])
  samples.sort((a, b) => a - b)
  const lo = samples[Math.max(0, Math.floor(samples.length * loPct))]
  const hi = samples[Math.min(samples.length - 1, Math.floor(samples.length * hiPct))]
  return [lo, Math.max(hi, lo + 1)]
}

async function estimateContrastLimits(
  loader: any[],
  sizeC: number,
  domainMax: number,
): Promise<[number, number][]> {
  const lowest = loader[loader.length - 1]
  const out: [number, number][] = []
  for (let c = 0; c < sizeC; c++) {
    try {
      const raster = await lowest.getRaster({ selection: { t: 0, c, z: 0 } })
      out.push(percentileRange(raster.data, 0.01, 0.999))
    } catch (e) {
      console.warn(`auto-contrast failed for channel ${c}:`, e)
      out.push([0, domainMax])
    }
  }
  return out
}

function getDomainMax(pixelType: string): number {
  if (pixelType === 'uint8') return 255
  if (pixelType === 'uint16') return 65535
  if (pixelType === 'float' || pixelType === 'double') return 1
  return 65535
}

// A loaded image, shareable between panes (mirror = same loader reference).
type ImageData = {
  loader: any[]
  metadata: any
  fileName: string
  loadTime: number
}

function Pane(props: {
  image: ImageData | null
  setImage: (img: ImageData | null) => void
  otherPanes: { label: string; image: ImageData }[]
  paneLabel: string | null
  viewState: any | null
  onViewStateChange: (vs: any) => void
  onComputedViewState: (vs: any) => void
  onSplit?: () => void
  onClosePane?: () => void
}) {
  const { image, setImage, otherPanes, paneLabel, viewState, onViewStateChange, onComputedViewState, onSplit, onClosePane } = props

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
                <button
                  key={i}
                  className="btn"
                  onClick={() => setImage(p.image)}
                >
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

      {hasImage && controlsOpen && (
        <div className="controls">
          <button
            className="controls-toggle controls-toggle-inside"
            onClick={() => setControlsOpen(false)}
            title="Hide controls"
          >
            ▶
          </button>
          {image && (
            <div
              title={image.fileName}
              style={{
                marginBottom: 10,
                paddingBottom: 8,
                borderBottom: '1px solid #333',
                color: '#eee',
                fontSize: '0.8rem',
                fontWeight: 500,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {image.fileName}
            </div>
          )}
          <h3>
            Channels{' '}
            <span style={{ fontWeight: 400, color: '#888', fontSize: '0.8rem' }}>
              ({activeCount}/{MAX_VIV_CHANNELS} active)
            </span>
          </h3>
          <div className="timing">
            {image && (
              <div>
                Load: <span>{image.loadTime.toFixed(0)} ms</span>
              </div>
            )}
            {renderTime !== null && (
              <div>
                First render: <span>{renderTime.toFixed(0)} ms</span>
              </div>
            )}
          </div>
          {image?.metadata && (
            <div style={{ marginBottom: 10, color: '#aaa', fontSize: '0.75rem' }}>
              {image.metadata.Pixels?.SizeX} x {image.metadata.Pixels?.SizeY} | {image.metadata.Pixels?.SizeC} channels | {image.metadata.Pixels?.Type}
            </div>
          )}
          {image && (
            <div style={{ marginBottom: 12, paddingBottom: 10, borderBottom: '1px solid #333', color: '#aaa', fontSize: '0.75rem', fontVariantNumeric: 'tabular-nums' }}>
              {(() => {
                const levels = image.loader.length
                const zoom = viewState?.zoom ?? 0
                const scale = Math.pow(2, zoom)
                const level = Math.min(levels - 1, Math.max(0, Math.round(-zoom)))
                const baseW = (image.loader[0] as any)?.shape?.[(image.loader[0] as any).labels?.indexOf('x')] ?? image.metadata?.Pixels?.SizeX
                const lvlW = (image.loader[level] as any)?.shape?.[(image.loader[level] as any).labels?.indexOf('x')] ?? baseW
                return (
                  <>
                    <div>Zoom: <span style={{ color: '#eee' }}>{zoom.toFixed(2)}</span> ({scale >= 1 ? `${scale.toFixed(2)}x` : `1/${(1 / scale).toFixed(1)}x`})</div>
                    <div>Pyramid level: <span style={{ color: '#eee' }}>{level} / {levels - 1}</span> ({lvlW} px wide)</div>
                    {viewState && (
                      <div>Center: <span style={{ color: '#eee' }}>{viewState.target[0].toFixed(0)}, {viewState.target[1].toFixed(0)}</span></div>
                    )}
                  </>
                )
              })()}
            </div>
          )}
          {colors.map((color, i) => {
            const [min, max] = contrastLimits[i] ?? [0, 65535]
            const name = image?.metadata?.Pixels?.Channels?.[i]?.Name ?? `Channel ${i}`
            const domainMax = getDomainMax(image?.metadata?.Pixels?.Type ?? 'uint16')
            const visible = channelsVisible[i] ?? false
            const atCap = !visible && activeCount >= MAX_VIV_CHANNELS
            return (
              <div key={i} className="channel" style={{ opacity: atCap ? 0.45 : 1 }}>
                <div className="channel-header">
                  <label>
                    <input
                      type="checkbox"
                      checked={visible}
                      disabled={atCap}
                      onChange={() => toggleChannel(i)}
                    />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {name}
                    </span>
                  </label>
                  <input
                    type="color"
                    value={rgbToHex(color)}
                    onChange={(e) => setChannelColor(i, e.target.value)}
                  />
                </div>
                <div className="contrast-row">
                  <input
                    className="contrast-input"
                    type="number"
                    value={min}
                    step={1}
                    onChange={(e) => setChannelContrast(i, Number(e.target.value), max)}
                  />
                  <input
                    type="range"
                    min={0}
                    max={domainMax}
                    step={1}
                    value={Math.max(0, Math.min(domainMax, min))}
                    onChange={(e) => setChannelContrast(i, Number(e.target.value), max)}
                  />
                </div>
                <div className="contrast-row">
                  <input
                    className="contrast-input"
                    type="number"
                    value={max}
                    step={1}
                    onChange={(e) => setChannelContrast(i, min, Number(e.target.value))}
                  />
                  <input
                    type="range"
                    min={0}
                    max={domainMax}
                    step={1}
                    value={Math.max(0, Math.min(domainMax, max))}
                    onChange={(e) => setChannelContrast(i, min, Number(e.target.value))}
                  />
                </div>
              </div>
            )
          })}
          <button
            className="btn"
            style={{ width: '100%', marginTop: 8 }}
            onClick={() => setImage(null)}
          >
            Close image
          </button>
        </div>
      )}
    </div>
  )
}

export default function App() {
  const [paneImages, setPaneImages] = useState<(ImageData | null)[]>([null])
  const [paneViewStates, setPaneViewStates] = useState<(any | null)[]>([null])
  const [synchronized, setSynchronized] = useState(false)

  const setPaneImage = (i: number, img: ImageData | null) => {
    setPaneImages((prev) => {
      const next = [...prev]
      next[i] = img
      return next
    })
    setPaneViewStates((prev) => {
      const next = [...prev]
      next[i] = null
      return next
    })
  }

  const splitRight = () => {
    setPaneImages((prev) => (prev.length === 1 ? [...prev, null] : prev))
    setPaneViewStates((prev) => (prev.length === 1 ? [...prev, null] : prev))
  }

  const closePane = (i: number) => {
    setPaneImages((prev) => prev.filter((_, j) => j !== i))
    setPaneViewStates((prev) => prev.filter((_, j) => j !== i))
    if (paneImages.length <= 2) setSynchronized(false)
  }

  const handleViewStateChange = (i: number, vs: any) => {
    setPaneViewStates((prev) => {
      const next = [...prev]
      const prevForThis = prev[i]
      next[i] = vs
      if (synchronized && prevForThis) {
        const t0 = prevForThis.target ?? [0, 0, 0]
        const t1 = vs.target ?? [0, 0, 0]
        const dx = (t1[0] ?? 0) - (t0[0] ?? 0)
        const dy = (t1[1] ?? 0) - (t0[1] ?? 0)
        const dz = (vs.zoom ?? 0) - (prevForThis.zoom ?? 0)
        for (let j = 0; j < next.length; j++) {
          if (j === i) continue
          const cur = next[j]
          if (!cur) continue
          const t = cur.target ?? [0, 0, 0]
          next[j] = {
            ...cur,
            target: [t[0] + dx, t[1] + dy, t[2] ?? 0],
            zoom: (cur.zoom ?? 0) + dz,
          }
        }
      }
      return next
    })
  }

  const handleComputedViewState = (i: number, vs: any) => {
    setPaneViewStates((prev) => {
      if (prev[i] !== null) return prev
      const next = [...prev]
      next[i] = vs
      return next
    })
  }

  const matchToPane1 = () => {
    setPaneViewStates((prev) => {
      const source = prev[0]
      if (!source) return prev
      return prev.map(() => source)
    })
  }

  const showLabels = paneImages.length > 1
  const canLink = paneImages.length > 1 && paneImages.every((p) => p !== null)

  return (
    <div style={{ width: '100vw', height: '100vh', display: 'flex', flexDirection: 'row' }}>
      {paneImages.map((img, i) => {
        const others = paneImages
          .map((other, j) => ({ image: other, idx: j }))
          .filter((o) => o.idx !== i && o.image !== null)
          .map((o) => ({ label: `Pane ${o.idx + 1}`, image: o.image as ImageData }))
        return (
          <Pane
            key={i}
            paneLabel={showLabels ? `Pane ${i + 1}` : null}
            image={img}
            setImage={(next) => setPaneImage(i, next)}
            otherPanes={others}
            viewState={paneViewStates[i]}
            onViewStateChange={(vs) => handleViewStateChange(i, vs)}
            onComputedViewState={(vs) => handleComputedViewState(i, vs)}
            onSplit={!showLabels && i === paneImages.length - 1 ? splitRight : undefined}
            onClosePane={showLabels ? () => closePane(i) : undefined}
          />
        )
      })}
      {!showLabels && paneImages[0] !== null && (
        <button className="split-fab" onClick={splitRight} title="Split right">
          Split
        </button>
      )}
      {canLink && (
        <>
          <button
            className="split-fab match-fab"
            onClick={matchToPane1}
            title="Snap all panes to Pane 1's current view"
          >
            Match to Pane 1
          </button>
          <button
            className={`split-fab link-fab${synchronized ? ' active' : ''}`}
            onClick={() => setSynchronized((p) => !p)}
            title={synchronized ? 'Unlink pane movement' : 'Mirror pan/zoom across panes (deltas)'}
          >
            {synchronized ? 'Synchronized' : 'Synchronize movement'}
          </button>
        </>
      )}
    </div>
  )
}
