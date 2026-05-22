import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ColorPaletteExtension,
  DetailView,
  DETAIL_VIEW_ID,
  getDefaultInitialViewState,
  loadMultiTiff,
  loadOmeTiff,
  loadOmeZarr,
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
  onViewportLoad?: () => void
  onViewStateChange?: (args: { viewState: object }) => void
}) {
  const { loader, height, width, onViewStateChange } = props
  const initialViewState = useMemo(
    () => getDefaultInitialViewState(loader, { height, width }, 0.5),
    // recompute only on a new loader; resizing should not recenter
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loader],
  )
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
  return (
    <VivViewer
      layerProps={[layerConfig]}
      views={[detailView]}
      viewStates={[{ ...(initialViewState as object), id: DETAIL_VIEW_ID }]}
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
// Returns the Viv loader+metadata shape, same as loadOmeTiff.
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

// Sample a typed array and return [low, high] percentile values.
// Sub-samples for speed on large rasters.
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

// Pull a low-res raster for each channel and derive a usable contrast window.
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

export default function App() {
  const [loader, setLoader] = useState<any[] | null>(null)
  const [metadata, setMetadata] = useState<any | null>(null)
  const [selections, setSelections] = useState<any[]>([])
  const [colors, setColors] = useState<[number, number, number][]>([])
  const [contrastLimits, setContrastLimits] = useState<[number, number][]>([])
  const [channelsVisible, setChannelsVisible] = useState<boolean[]>([])
  const [loadTime, setLoadTime] = useState<number | null>(null)
  const [renderTime, setRenderTime] = useState<number | null>(null)
  const [viewState, setViewState] = useState<{ zoom: number; target: [number, number] } | null>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [dims, setDims] = useState({ width: window.innerWidth, height: window.innerHeight })
  const loadStartRef = useRef(0)

  useEffect(() => {
    const onResize = () => setDims({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      e.preventDefault()
      setDragOver(true)
    }
    const onDragLeave = (e: DragEvent) => {
      e.preventDefault()
      setDragOver(false)
    }
    const onDrop = (e: DragEvent) => {
      e.preventDefault()
      setDragOver(false)
      const files = e.dataTransfer?.files
      if (files && files.length === 1) {
        loadFile(files[0])
      } else if (files && files.length > 1) {
        setError('Please drop a single file. For OME-Zarr directories, use the URL input below.')
      }
    }
    document.addEventListener('dragover', onDragOver)
    document.addEventListener('dragleave', onDragLeave)
    document.addEventListener('drop', onDrop)
    return () => {
      document.removeEventListener('dragover', onDragOver)
      document.removeEventListener('dragleave', onDragLeave)
      document.removeEventListener('drop', onDrop)
    }
  }, [])

  const onViewportLoad = useCallback(() => {
    if (renderTime === null && loadStartRef.current > 0) {
      const t = performance.now() - loadStartRef.current
      setRenderTime(t)
      console.log(`Time to first render: ${t.toFixed(0)} ms`)
    }
  }, [renderTime])

  const loadFile = async (file: File) => {
    setIsLoading(true)
    setError(null)
    setLoadTime(null)
    setRenderTime(null)
    setFileName(file.name)
    loadStartRef.current = performance.now()

    try {
      const result = await loadAnyTiff(file)
      const t1 = performance.now()
      setLoadTime(t1 - loadStartRef.current)
      console.log(`loadOmeTiff completed in ${(t1 - loadStartRef.current).toFixed(0)} ms`)

      const { data, metadata: meta } = result
      setLoader(data)
      setMetadata(meta)

      const sizeC = meta.Pixels.SizeC
      const pixelType = meta.Pixels.Type
      const domainMax = getDomainMax(pixelType)

      const newSelections = []
      const newColors: [number, number, number][] = []
      const newContrastLimits: [number, number][] = []

      for (let c = 0; c < sizeC; c++) {
        newSelections.push({ t: 0, c, z: 0 })
        const ch = meta.Pixels.Channels[c] as { Color?: [number, number, number, number?] }
        if (ch?.Color) {
          newColors.push([ch.Color[0], ch.Color[1], ch.Color[2]])
        } else {
          newColors.push(COLOR_PALETTE[c % COLOR_PALETTE.length] as [number, number, number])
        }
        newContrastLimits.push([0, domainMax])
      }

      setSelections(newSelections)
      setColors(newColors)
      setContrastLimits(newContrastLimits)
      setChannelsVisible(Array.from({ length: sizeC }, (_, i) => i === 0))

      estimateContrastLimits(data, sizeC, domainMax)
        .then((auto) => setContrastLimits(auto))
        .catch((e) => console.warn('auto-contrast failed:', e))
    } catch (err) {
      console.error(err)
      setError(err instanceof Error ? err.message : 'Failed to load image')
    } finally {
      setIsLoading(false)
    }
  }

  const loadZarr = async (url: string) => {
    setIsLoading(true)
    setError(null)
    setLoadTime(null)
    setRenderTime(null)
    setFileName(url.split('/').pop() || url)
    loadStartRef.current = performance.now()

    try {
      const result = await loadOmeZarr(url, { type: 'multiscales' })
      const t1 = performance.now()
      setLoadTime(t1 - loadStartRef.current)
      console.log(`loadOmeZarr completed in ${(t1 - loadStartRef.current).toFixed(0)} ms`)

      const { data, metadata: meta } = result
      setLoader(data)
      setMetadata(meta)

      const channels = meta.omero?.channels ?? [{ label: 'image' }]
      const sizeC = channels.length
      const newSelections = []
      const newColors: [number, number, number][] = []
      const newContrastLimits: [number, number][] = []

      for (let c = 0; c < sizeC; c++) {
        newSelections.push({ t: 0, c, z: 0 })
        const color = channels[c]?.color
        if (color) {
          const hex = color as string
          newColors.push(hexToRgb(hex))
        } else {
          newColors.push(COLOR_PALETTE[c % COLOR_PALETTE.length] as [number, number, number])
        }
        const win = channels[c]?.window
        if (win) {
          newContrastLimits.push([win.start ?? 0, win.end ?? 65535])
        } else {
          newContrastLimits.push([0, 65535])
        }
      }

      setSelections(newSelections)
      setColors(newColors)
      setContrastLimits(newContrastLimits)
      setChannelsVisible(Array.from({ length: sizeC }, (_, i) => i === 0))

      const hasWindowMeta = channels.some((ch: any) => ch?.window)
      if (!hasWindowMeta) {
        estimateContrastLimits(data, sizeC, 65535)
          .then((auto) => setContrastLimits(auto))
          .catch((e) => console.warn('auto-contrast failed:', e))
      }
    } catch (err) {
      console.error(err)
      setError(err instanceof Error ? err.message : 'Failed to load OME-Zarr')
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

  const hasImage = loader !== null
  const fileInputRef = useRef<HTMLInputElement>(null)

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

  return (
    <>
      {!hasImage && (
        <div className={`dropzone${dragOver ? ' dragover' : ''}`}>
          <h1>Viv Local Perf Test</h1>
          <p>Drag and drop an OME-TIFF or plain TIFF here</p>
          <button
            className="btn"
            onClick={() => fileInputRef.current?.click()}
          >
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
          <div style={{ marginTop: 12, textAlign: 'center' }}>
            <p style={{ color: '#888', fontSize: '0.8rem' }}>Or enter an OME-Zarr URL:</p>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const form = e.currentTarget
                const input = form.elements.namedItem('zarrUrl') as HTMLInputElement
                if (input.value) loadZarr(input.value)
              }}
              style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 6 }}
            >
              <input
                name="zarrUrl"
                type="text"
                placeholder="https://.../data.zarr"
                style={{
                  padding: '6px 10px',
                  borderRadius: 6,
                  border: '1px solid #444',
                  background: '#222',
                  color: '#eee',
                  width: 280,
                  fontSize: '0.85rem',
                }}
              />
              <button className="btn" type="submit">Load Zarr</button>
            </form>
          </div>
          {isLoading && <div className="loading">Loading...</div>}
          {error && <div className="error">{error}</div>}
        </div>
      )}

      {hasImage && (
        <LowDprViewer
          loader={loader!}
          contrastLimits={active.contrastLimits}
          colors={active.colors}
          channelsVisible={active.visible}
          selections={active.selections}
          height={dims.height}
          width={dims.width}
          onViewportLoad={onViewportLoad}
          onViewStateChange={({ viewState: vs }) => {
            const v = vs as { zoom: number; target: number[] }
            setViewState({ zoom: v.zoom, target: [v.target[0], v.target[1]] })
          }}
        />
      )}

      {hasImage && (
        <div className="controls">
          {fileName && (
            <div
              title={fileName}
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
              {fileName}
            </div>
          )}
          <h3>Channels <span style={{ fontWeight: 400, color: '#888', fontSize: '0.8rem' }}>({activeCount}/{MAX_VIV_CHANNELS} active)</span></h3>
          <div className="timing">
            {loadTime !== null && (
              <div>
                Load: <span>{loadTime.toFixed(0)} ms</span>
              </div>
            )}
            {renderTime !== null && (
              <div>
                First render: <span>{renderTime.toFixed(0)} ms</span>
              </div>
            )}
          </div>
          {metadata && (
            <div style={{ marginBottom: 10, color: '#aaa', fontSize: '0.75rem' }}>
              {metadata.Pixels?.SizeX} x {metadata.Pixels?.SizeY} | {metadata.Pixels?.SizeC} channels | {metadata.Pixels?.Type}
            </div>
          )}
          {loader && (
            <div style={{ marginBottom: 12, paddingBottom: 10, borderBottom: '1px solid #333', color: '#aaa', fontSize: '0.75rem', fontVariantNumeric: 'tabular-nums' }}>
              {(() => {
                const levels = loader.length
                const zoom = viewState?.zoom ?? 0
                const scale = Math.pow(2, zoom)
                const level = Math.min(levels - 1, Math.max(0, Math.round(-zoom)))
                const baseW = (loader[0] as any)?.shape?.[(loader[0] as any).labels?.indexOf('x')] ?? metadata?.Pixels?.SizeX
                const lvlW = (loader[level] as any)?.shape?.[(loader[level] as any).labels?.indexOf('x')] ?? baseW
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
            const name = metadata?.Pixels?.Channels?.[i]?.Name ?? `Channel ${i}`
            const domainMax = getDomainMax(metadata?.Pixels?.Type ?? 'uint16')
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
            onClick={() => {
              setLoader(null)
              setMetadata(null)
              setLoadTime(null)
              setRenderTime(null)
              setViewState(null)
              setFileName(null)
            }}
          >
            Close image
          </button>
        </div>
      )}
    </>
  )
}
