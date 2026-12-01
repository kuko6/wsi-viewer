import type { LocalFileRegistration } from '../localResources'
import type { PixelTile } from './types'
import { stripImageExtension } from './utils'

// Keep this list aligned with electron/openSlide.ts. TIFF stays on Viv's
// metadata-preserving reader; these distinct OpenSlide extensions always use
// the native sidecar.
export const OPENSLIDE_EXTENSIONS = [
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
  private readonly cache = new Map<
    string,
    Promise<OpenSlideRgbTile>
  >()

  constructor(
    info: OpenSlideInfo,
    levelShapes: [number, number][],
  ) {
    this.baseUrl = `viv-openslide://${info.handleId}`
    this.levelShapes = levelShapes
  }

  getTile(
    level: number,
    x: number,
    y: number,
  ): Promise<OpenSlideRgbTile> {
    const key = `${level}/${x}/${y}`
    const cached = this.cache.get(key)
    if (cached) return cached
    const promise = this.fetchTile(level, x, y)
    this.cache.set(key, promise)
    // This cache mainly coalesces the three simultaneous RGB channel reads.
    // Bound it so long navigation sessions do not retain decoded JS buffers;
    // deck.gl owns the longer-lived visual tile cache.
    if (this.cache.size > 128) {
      const oldest = this.cache.keys().next().value as
        | string
        | undefined
      if (oldest) this.cache.delete(oldest)
    }
    void promise.catch(() => this.cache.delete(key))
    return promise
  }

  private async fetchTile(
    level: number,
    x: number,
    y: number,
  ): Promise<OpenSlideRgbTile> {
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
    physicalSizes?: {
      x?: { size: number; unit: string }
      y?: { size: number; unit: string }
    }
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
        ...(info.mppX
          ? { x: { size: info.mppX, unit: 'µm' } }
          : {}),
        ...(info.mppY
          ? { y: { size: info.mppY, unit: 'µm' } }
          : {}),
      },
    }
  }

  async getTile(args: {
    x: number
    y: number
    selection: { c?: number }
    signal?: AbortSignal
  }): Promise<PixelTile> {
    if (args.signal?.aborted) {
      throw new DOMException(
        'OpenSlide tile read aborted',
        'AbortError',
      )
    }
    const tile = await this.client.getTile(
      this.level,
      args.x,
      args.y,
    )
    if (args.signal?.aborted) {
      throw new DOMException(
        'OpenSlide tile read aborted',
        'AbortError',
      )
    }
    const channel = args.selection.c ?? 0
    if (channel < 0 || channel > 2) {
      throw new Error(`Invalid RGB channel ${channel}`)
    }
    return {
      data: tile.channels[channel],
      width: tile.width,
      height: tile.height,
    }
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
          throw new DOMException(
            'OpenSlide raster read aborted',
            'AbortError',
          )
        }
        const tile = await this.getTile({
          x,
          y,
          selection: args.selection,
          signal: args.signal,
        })
        for (let row = 0; row < tile.height; row++) {
          data.set(
            tile.data.subarray(
              row * tile.width,
              (row + 1) * tile.width,
            ),
            (y * this.tileSize + row) * this.width +
              x * this.tileSize,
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

export async function loadOpenSlide(
  source: LocalFileRegistration,
) {
  const info = await window.ipcRenderer.invoke<OpenSlideInfo>(
    'image:open-slide',
    source.id,
  )
  let released = false
  const release = () => {
    if (released) return
    released = true
    void window.ipcRenderer.invoke(
      'image:close-slide',
      info.handleId,
    )
  }
  const [baseWidth, baseHeight] = info.levelDimensions[0]
  const lastNativeDownsample = info.levelDownsamples.at(-1) ?? 1
  const overviewDownsample = Math.max(
    1,
    Math.max(baseWidth, baseHeight) / 1024,
  )
  const maxVirtualLevel = Math.max(
    0,
    Math.ceil(
      Math.log2(
        Math.max(lastNativeDownsample, overviewDownsample),
      ),
    ),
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
    (_, level) =>
      new OpenSlidePixelSource(
        info,
        levelShapes,
        client,
        level,
        release,
      ),
  )
  return {
    data,
    metadata: {
      ID: info.handleId,
      Name: stripImageExtension(source.name),
      Description: info.vendor
        ? `OpenSlide vendor: ${info.vendor}`
        : undefined,
      Pixels: {
        DimensionOrder: 'XYZCT',
        SizeT: 1,
        SizeC: 3,
        SizeZ: 1,
        SizeY: info.levelDimensions[0][1],
        SizeX: info.levelDimensions[0][0],
        Type: 'uint8',
        ...(info.mppX
          ? {
              PhysicalSizeX: info.mppX,
              PhysicalSizeXUnit: 'µm',
            }
          : {}),
        ...(info.mppY
          ? {
              PhysicalSizeY: info.mppY,
              PhysicalSizeYUnit: 'µm',
            }
          : {}),
        Channels: [
          {
            ID: 'Channel:0',
            Name: 'Red',
            Color: [255, 0, 0, 255],
          },
          {
            ID: 'Channel:1',
            Name: 'Green',
            Color: [0, 255, 0, 255],
          },
          {
            ID: 'Channel:2',
            Name: 'Blue',
            Color: [0, 0, 255, 255],
          },
        ],
      },
    },
  }
}
