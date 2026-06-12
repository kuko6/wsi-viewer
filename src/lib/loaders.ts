import { loadMultiTiff, loadOmeTiff, loadOmeZarr } from '@hms-dbmi/viv'
import { Pool } from 'geotiff'
import {
  registerDroppedResource,
  releaseLocalResource,
  type LocalFileRegistration,
  type LocalResourceRegistration,
  type LocalZarrRegistration,
} from './localResources'

// One app-wide worker pool keeps TIFF decompression off the renderer thread.
// It is intentionally never torn down: recreating workers per image adds
// latency, while an idle pool has negligible cost.
let tilePool: Pool | null = null
function getTilePool(): Pool {
  if (!tilePool) {
    const cores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4
    tilePool = new Pool(Math.max(1, Math.min(cores - 1, 8)))
  }
  return tilePool
}

type OmeChannel = {
  Name?: string
  Color?: [number, number, number, number?]
}

type OmePixels = {
  Channels?: OmeChannel[]
  SizeC?: number
  Type?: string
  [key: string]: unknown
}

type OmeLikeMetadata = {
  Pixels?: OmePixels
  [key: string]: unknown
}

type LegacyElectronFile = File & { path?: string }

export type ImageSource = File | LocalResourceRegistration

type PixelTile = {
  data: Uint8Array
  width: number
  height: number
}

// Keep this list aligned with electron/openSlide.ts. TIFF stays on Viv's
// metadata-preserving reader; these distinct OpenSlide extensions always use
// the native sidecar.
const OPENSLIDE_EXTENSIONS = [
  'avs',
  'bif',
  'czi',
  'dcm',
  'mrxs',
  'ndpi',
  'scn',
  'svs',
  'svslide',
  'vms',
  'vmu',
] as const

export function isOpenSlideImageName(name: string): boolean {
  const lower = name.toLowerCase()
  return OPENSLIDE_EXTENSIONS.some((extension) =>
    lower.endsWith(`.${extension}`),
  )
}

function sourceName(source: ImageSource): string {
  return source instanceof File ? source.name : source.name
}

function extensionKind(name: string): 'bitmap' | 'zarr' | 'openslide' | 'tiff' {
  const lower = name.toLowerCase()
  if (
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg')
  ) {
    return 'bitmap'
  }
  if (lower.endsWith('.ome.zarr') || lower.endsWith('.zarr')) return 'zarr'
  if (isOpenSlideImageName(lower)) return 'openslide'
  return 'tiff'
}

function decodeMaybeUriComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function basenameFromPathish(value: string): string {
  const decoded = decodeMaybeUriComponent(value)
  return decoded.split(/[\\/]/).pop() || decoded || 'unknown'
}

function stripImageExtension(fileName: string): string {
  return fileName
    .replace(/\.(?:ome\.)?(?:tiff?|zarr)$/i, '')
    .replace(/\.(?:png|jpe?g|avs|bif|czi|dcm|mrxs|ndpi|scn|svs|svslide|vms|vmu)$/i, '')
}

function withPlainTiffChannelName(metadata: unknown, displayName: string): unknown {
  if (!metadata || typeof metadata !== 'object') return metadata
  const normalizedName = stripImageExtension(displayName)
  const next = { ...(metadata as OmeLikeMetadata) }
  const pixels = { ...(next.Pixels ?? {}) }
  const channels = [...(pixels.Channels ?? [])]
  channels[0] = { ...(channels[0] ?? {}), Name: normalizedName }
  pixels.Channels = channels
  next.Pixels = pixels
  return next
}

// Viv 0.21 keys OME-XML elements by nodeName and therefore misses prefixed
// names such as `ome:Image`. Keep the existing reference-counted DOMParser
// workaround so concurrent OME-TIFF loads cannot restore the parser early.
let stripActive = 0
let savedParseFromString: typeof DOMParser.prototype.parseFromString | null = null

async function loadOmeTiffStripNs(source: File | string) {
  if (stripActive === 0) {
    const proto = DOMParser.prototype
    const orig = proto.parseFromString
    savedParseFromString = orig
    proto.parseFromString = function (input: string, type: DOMParserSupportedType) {
      if (typeof input === 'string' && /<[a-zA-Z][\w-]*:[A-Z]/.test(input)) {
        input = input
          .replace(/<(\/?)[a-zA-Z][\w-]*:/g, '<$1')
          .replace(/\sxmlns:[\w-]+="[^"]*"/g, '')
          .replace(/\s[a-zA-Z][\w-]*:[a-zA-Z][\w-]*="[^"]*"/g, '')
      }
      return orig.call(this, input, type)
    }
  }
  stripActive++
  try {
    return await loadOmeTiff(source, { images: 'first', pool: getTilePool() })
  } finally {
    stripActive--
    if (stripActive === 0 && savedParseFromString) {
      DOMParser.prototype.parseFromString = savedParseFromString
      savedParseFromString = null
    }
  }
}

async function loadAnyTiff(source: ImageSource) {
  const sourceArg: File | string =
    source instanceof File ? source : source.url
  const displayName = basenameFromPathish(sourceName(source))
  try {
    return await loadOmeTiffStripNs(sourceArg)
  } catch (omeError) {
    try {
      if (typeof sourceArg === 'string') {
        const result = await loadMultiTiff(
          [[{ c: 0, t: 0, z: 0 }, sourceArg]],
          { name: displayName, pool: getTilePool() },
        )
        return {
          ...result,
          metadata: withPlainTiffChannelName(result.metadata, displayName),
        }
      }
      const ef = sourceArg as LegacyElectronFile
      if (!ef.path) {
        throw new Error('Electron did not provide file.path; cannot load non-OME TIFF')
      }
      const result = await loadMultiTiff(
        [[{ c: 0, t: 0, z: 0 }, ef]],
        { name: displayName, pool: getTilePool() },
      )
      return {
        ...result,
        metadata: withPlainTiffChannelName(result.metadata, displayName),
      }
    } catch (plainError) {
      const detail = plainError instanceof Error ? plainError.message : String(plainError)
      const omeDetail = omeError instanceof Error ? omeError.message : String(omeError)
      throw new Error(`Unable to load TIFF (${detail}; OME reader: ${omeDetail})`)
    }
  }
}

class RgbPixelSource {
  readonly labels = ['t', 'c', 'z', 'y', 'x']
  readonly dtype = 'Uint8'
  readonly tileSize = 256
  readonly meta = { photometricInterpretation: 1 }
  readonly shape: number[]
  private rgba: Uint8ClampedArray
  private readonly width: number
  private readonly height: number
  private disposed = false

  constructor(rgba: Uint8ClampedArray, width: number, height: number) {
    this.rgba = rgba
    this.width = width
    this.height = height
    this.shape = [1, 3, 1, height, width]
  }

  private readChannel(
    channel: number,
    startX: number,
    startY: number,
    width: number,
    height: number,
  ): PixelTile {
    if (this.disposed) throw new Error('Bitmap image has been released')
    if (channel < 0 || channel > 2) throw new Error(`Invalid RGB channel ${channel}`)
    const out = new Uint8Array(width * height)
    let dst = 0
    for (let y = 0; y < height; y++) {
      let src = ((startY + y) * this.width + startX) * 4 + channel
      for (let x = 0; x < width; x++, src += 4) out[dst++] = this.rgba[src]
    }
    return { data: out, width, height }
  }

  async getTile(args: {
    x: number
    y: number
    selection: { c?: number }
    signal?: AbortSignal
  }): Promise<PixelTile> {
    if (args.signal?.aborted) throw new DOMException('Bitmap tile read aborted', 'AbortError')
    const startX = args.x * this.tileSize
    const startY = args.y * this.tileSize
    const width = Math.max(0, Math.min(this.tileSize, this.width - startX))
    const height = Math.max(0, Math.min(this.tileSize, this.height - startY))
    return this.readChannel(args.selection.c ?? 0, startX, startY, width, height)
  }

  async getRaster(args: {
    selection: { c?: number }
    signal?: AbortSignal
  }): Promise<PixelTile> {
    if (args.signal?.aborted) throw new DOMException('Bitmap raster read aborted', 'AbortError')
    return this.readChannel(args.selection.c ?? 0, 0, 0, this.width, this.height)
  }

  dispose() {
    this.disposed = true
    this.rgba = new Uint8ClampedArray(0)
  }
}

async function loadBitmap(source: ImageSource) {
  const blob =
    source instanceof File
      ? source
      : await (await fetch(source.url)).blob()
  const bitmap = await createImageBitmap(blob)
  try {
    if (bitmap.width > 4096 || bitmap.height > 4096) {
      throw new Error(
        `${sourceName(source)} is ${bitmap.width}×${bitmap.height}; non-pyramidal images are limited to 4096×4096`,
      )
    }
    // Canvas compositing is deliberate: transparent bitmap pixels otherwise
    // become black, which is surprising for brightfield imagery.
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Unable to create a PNG decoding canvas')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, bitmap.width, bitmap.height)
    context.drawImage(bitmap, 0, 0)
    const rgba = context.getImageData(0, 0, bitmap.width, bitmap.height).data
    const level = new RgbPixelSource(rgba, bitmap.width, bitmap.height)
    return {
      data: [level],
      metadata: {
        ID: sourceName(source),
        Name: stripImageExtension(sourceName(source)),
        Pixels: {
          DimensionOrder: 'XYZCT',
          SizeT: 1,
          SizeC: 3,
          SizeZ: 1,
          SizeY: bitmap.height,
          SizeX: bitmap.width,
          Type: 'uint8',
          Channels: [
            { ID: 'Channel:0', Name: 'Red', Color: [255, 0, 0, 255] },
            { ID: 'Channel:1', Name: 'Green', Color: [0, 255, 0, 255] },
            { ID: 'Channel:2', Name: 'Blue', Color: [0, 0, 255, 255] },
          ],
        },
      },
    }
  } finally {
    bitmap.close()
  }
}

function dtypeToOme(dtype: string | undefined): string {
  const normalized = (dtype ?? 'Uint8').toLowerCase()
  if (normalized === 'float32') return 'float'
  if (normalized === 'float64') return 'double'
  return normalized
}

function hexColor(value: unknown): [number, number, number, number] | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.replace(/^#/, '')
  if (!/^[\da-f]{6}$/i.test(normalized)) return undefined
  return [
    Number.parseInt(normalized.slice(0, 2), 16),
    Number.parseInt(normalized.slice(2, 4), 16),
    Number.parseInt(normalized.slice(4, 6), 16),
    255,
  ]
}

type NgffLevel = {
  labels?: string[]
  shape?: number[]
  dtype?: string
}

function normalizeNgffMetadata(
  raw: unknown,
  data: NgffLevel[],
  name: string,
): OmeLikeMetadata {
  const root = (raw && typeof raw === 'object' ? raw : {}) as {
    omero?: {
      name?: string
      channels?: { label?: string; color?: string }[]
    }
    multiscales?: {
      axes?: (string | { name?: string; unit?: string })[]
      datasets?: {
        coordinateTransformations?: { type?: string; scale?: number[] }[]
      }[]
    }[]
  }
  const level = data[0]
  const labels = level.labels ?? []
  const shape = level.shape ?? []
  const axisSize = (axis: string, fallback = 1) => {
    const index = labels.indexOf(axis)
    return index >= 0 ? shape[index] ?? fallback : fallback
  }
  const channels = root.omero?.channels ?? []
  const sizeC = axisSize('c', Math.max(1, channels.length))
  const axes = root.multiscales?.[0]?.axes ?? labels
  const scale = root.multiscales?.[0]?.datasets?.[0]?.coordinateTransformations
    ?.find((transform) => transform.type === 'scale')?.scale
  const physical: Record<string, unknown> = {}
  for (const axisName of ['x', 'y', 'z'] as const) {
    const index = axes.findIndex((axis) =>
      typeof axis === 'string' ? axis === axisName : axis.name === axisName,
    )
    if (index < 0 || !scale || !Number.isFinite(scale[index])) continue
    const axis = axes[index]
    const unit = typeof axis === 'string' ? undefined : axis.unit
    physical[`PhysicalSize${axisName.toUpperCase()}`] = scale[index]
    if (unit) physical[`PhysicalSize${axisName.toUpperCase()}Unit`] = unit
  }
  return {
    ...root,
    ID: name,
    Name: root.omero?.name ?? stripImageExtension(name),
    Pixels: {
      DimensionOrder: 'XYZCT',
      SizeT: axisSize('t'),
      SizeC: sizeC,
      SizeZ: axisSize('z'),
      SizeY: axisSize('y'),
      SizeX: axisSize('x'),
      Type: dtypeToOme(level.dtype),
      Channels: Array.from({ length: sizeC }, (_, index) => ({
        ID: `Channel:${index}`,
        Name: channels[index]?.label ?? `Channel ${index}`,
        Color: hexColor(channels[index]?.color),
      })),
      ...physical,
    },
  }
}

async function loadLocalOmeZarr(source: LocalZarrRegistration) {
  // The renderer receives only an opaque protocol root. Electron resolves
  // every requested Zarr key beneath the selected directory and rejects path
  // traversal and symlink escapes.
  const result = await loadOmeZarr(source.url, { type: 'multiscales' })
  return {
    data: result.data,
    metadata: normalizeNgffMetadata(result.metadata, result.data, source.name),
  }
}

type OpenSlideInfo = {
  handleId: string
  levelDimensions: [number, number][]
  levelDownsamples: number[]
  mppX?: number
  mppY?: number
  vendor?: string
}

type OpenSlideRgbTile = {
  channels: [Uint8Array, Uint8Array, Uint8Array]
  width: number
  height: number
}

class OpenSlideTileClient {
  private readonly baseUrl: string
  private readonly levelShapes: [number, number][]
  private readonly cache = new Map<string, Promise<OpenSlideRgbTile>>()

  constructor(info: OpenSlideInfo, levelShapes: [number, number][]) {
    this.baseUrl = `viv-openslide://${info.handleId}`
    this.levelShapes = levelShapes
  }

  getTile(level: number, x: number, y: number): Promise<OpenSlideRgbTile> {
    const key = `${level}/${x}/${y}`
    const cached = this.cache.get(key)
    if (cached) return cached
    const promise = this.fetchTile(level, x, y)
    this.cache.set(key, promise)
    // This cache mainly coalesces the three simultaneous RGB channel reads.
    // Bound it so long navigation sessions do not retain decoded JS buffers;
    // deck.gl owns the longer-lived visual tile cache.
    if (this.cache.size > 128) {
      const oldest = this.cache.keys().next().value as string | undefined
      if (oldest) this.cache.delete(oldest)
    }
    void promise.catch(() => this.cache.delete(key))
    return promise
  }

  private async fetchTile(level: number, x: number, y: number): Promise<OpenSlideRgbTile> {
    const [imageWidth, imageHeight] = this.levelShapes[level]
    const width = Math.max(0, Math.min(256, imageWidth - x * 256))
    const height = Math.max(0, Math.min(256, imageHeight - y * 256))
    const response = await fetch(`${this.baseUrl}/${level}/${x}/${y}`)
    if (!response.ok) throw new Error(await response.text())
    const data = new Uint8Array(await response.arrayBuffer())
    const planeLength = width * height
    if (data.length !== planeLength * 3) {
      throw new Error(
        `OpenSlide returned ${data.length} bytes for a ${width}×${height} RGB tile`,
      )
    }
    return {
      channels: [
        data.subarray(0, planeLength),
        data.subarray(planeLength, planeLength * 2),
        data.subarray(planeLength * 2),
      ],
      width,
      height,
    }
  }
}

class OpenSlidePixelSource {
  readonly labels = ['t', 'c', 'z', 'y', 'x']
  readonly dtype = 'Uint8'
  readonly tileSize = 256
  readonly meta: {
    photometricInterpretation: number
    physicalSizes?: { x?: { size: number; unit: string }; y?: { size: number; unit: string } }
  }
  readonly shape: number[]
  private readonly client: OpenSlideTileClient
  private readonly level: number
  private readonly width: number
  private readonly height: number
  private readonly release: () => void

  constructor(
    info: OpenSlideInfo,
    levelShapes: [number, number][],
    client: OpenSlideTileClient,
    level: number,
    release: () => void,
  ) {
    this.level = level
    this.width = levelShapes[level][0]
    this.height = levelShapes[level][1]
    this.shape = [1, 3, 1, this.height, this.width]
    this.client = client
    this.release = release
    this.meta = {
      photometricInterpretation: 1,
      physicalSizes: {
        ...(info.mppX ? { x: { size: info.mppX, unit: 'µm' } } : {}),
        ...(info.mppY ? { y: { size: info.mppY, unit: 'µm' } } : {}),
      },
    }
  }

  async getTile(args: {
    x: number
    y: number
    selection: { c?: number }
    signal?: AbortSignal
  }): Promise<PixelTile> {
    if (args.signal?.aborted) throw new DOMException('OpenSlide tile read aborted', 'AbortError')
    const tile = await this.client.getTile(this.level, args.x, args.y)
    if (args.signal?.aborted) throw new DOMException('OpenSlide tile read aborted', 'AbortError')
    const channel = args.selection.c ?? 0
    if (channel < 0 || channel > 2) throw new Error(`Invalid RGB channel ${channel}`)
    return { data: tile.channels[channel], width: tile.width, height: tile.height }
  }

  async getRaster(args: {
    selection: { c?: number }
    signal?: AbortSignal
  }): Promise<PixelTile> {
    // Histogram/contrast code asks the smallest pyramid level for a raster.
    // Assemble it through the same bounded tile path instead of introducing a
    // second full-image IPC operation.
    const tilesX = Math.ceil(this.width / this.tileSize)
    const tilesY = Math.ceil(this.height / this.tileSize)
    const data = new Uint8Array(this.width * this.height)
    for (let y = 0; y < tilesY; y++) {
      for (let x = 0; x < tilesX; x++) {
        if (args.signal?.aborted) {
          throw new DOMException('OpenSlide raster read aborted', 'AbortError')
        }
        const tile = await this.getTile({ x, y, selection: args.selection, signal: args.signal })
        for (let row = 0; row < tile.height; row++) {
          data.set(
            tile.data.subarray(row * tile.width, (row + 1) * tile.width),
            (y * this.tileSize + row) * this.width + x * this.tileSize,
          )
        }
      }
    }
    return { data, width: this.width, height: this.height }
  }

  dispose() {
    this.release()
  }
}

async function loadOpenSlide(source: LocalFileRegistration) {
  const info = await window.ipcRenderer.invoke<OpenSlideInfo>(
    'image:open-slide',
    source.id,
  )
  let released = false
  const release = () => {
    if (released) return
    released = true
    void window.ipcRenderer.invoke('image:close-slide', info.handleId)
  }
  const [baseWidth, baseHeight] = info.levelDimensions[0]
  const lastNativeDownsample = info.levelDownsamples.at(-1) ?? 1
  const overviewDownsample = Math.max(1, Math.max(baseWidth, baseHeight) / 1024)
  const maxVirtualLevel = Math.max(
    0,
    Math.ceil(Math.log2(Math.max(lastNativeDownsample, overviewDownsample))),
  )
  const levelShapes: [number, number][] = Array.from(
    { length: maxVirtualLevel + 1 },
    (_, level) => [
      Math.max(1, baseWidth >> level),
      Math.max(1, baseHeight >> level),
    ],
  )
  const client = new OpenSlideTileClient(info, levelShapes)
  const data = levelShapes.map(
    (_, level) => new OpenSlidePixelSource(info, levelShapes, client, level, release),
  )
  return {
    data,
    metadata: {
      ID: info.handleId,
      Name: stripImageExtension(source.name),
      Description: info.vendor ? `OpenSlide vendor: ${info.vendor}` : undefined,
      Pixels: {
        DimensionOrder: 'XYZCT',
        SizeT: 1,
        SizeC: 3,
        SizeZ: 1,
        SizeY: info.levelDimensions[0][1],
        SizeX: info.levelDimensions[0][0],
        Type: 'uint8',
        ...(info.mppX ? { PhysicalSizeX: info.mppX, PhysicalSizeXUnit: 'µm' } : {}),
        ...(info.mppY ? { PhysicalSizeY: info.mppY, PhysicalSizeYUnit: 'µm' } : {}),
        Channels: [
          { ID: 'Channel:0', Name: 'Red', Color: [255, 0, 0, 255] },
          { ID: 'Channel:1', Name: 'Green', Color: [0, 255, 0, 255] },
          { ID: 'Channel:2', Name: 'Blue', Color: [0, 0, 255, 255] },
        ],
      },
    },
  }
}

function attachRegistrationRelease(loader: unknown[], registrationId: string) {
  const disposableLoader = loader as typeof loader & {
    dispose?: () => void | Promise<void>
  }
  const previousDispose = disposableLoader.dispose
  let released = false
  Object.defineProperty(disposableLoader, 'dispose', {
    configurable: true,
    value() {
      previousDispose?.call(disposableLoader)
      if (released) return
      released = true
      releaseLocalResource(registrationId)
    },
  })
}

async function loadResolvedImage(source: ImageSource) {
  const kind = extensionKind(sourceName(source))
  if (kind === 'bitmap') return loadBitmap(source)
  if (kind === 'zarr') {
    if (source instanceof File || source.kind !== 'zarr') {
      throw new Error('OME-Zarr must be opened as a local dataset directory')
    }
    return loadLocalOmeZarr(source)
  }
  if (kind === 'openslide') {
    if (source instanceof File || source.kind !== 'file') {
      throw new Error('OpenSlide images must be opened from local disk')
    }
    return loadOpenSlide(source)
  }
  return loadAnyTiff(source)
}

export async function loadImage(source: ImageSource) {
  const registered =
    source instanceof File ? await registerDroppedResource(source) : source
  const resolvedSource = registered ?? source
  try {
    const result = await loadResolvedImage(resolvedSource)
    if (registered) attachRegistrationRelease(result.data, registered.id)
    return result
  } catch (error) {
    if (registered) releaseLocalResource(registered.id)
    throw error
  }
}
