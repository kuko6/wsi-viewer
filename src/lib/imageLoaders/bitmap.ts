import type { ImageSource, PixelTile } from './types'
import { sourceName, stripImageExtension } from './utils'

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

  constructor(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
  ) {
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
    if (channel < 0 || channel > 2) {
      throw new Error(`Invalid RGB channel ${channel}`)
    }
    const out = new Uint8Array(width * height)
    let destination = 0
    for (let y = 0; y < height; y++) {
      let source =
        ((startY + y) * this.width + startX) * 4 + channel
      for (let x = 0; x < width; x++, source += 4) {
        out[destination++] = this.rgba[source]
      }
    }
    return { data: out, width, height }
  }

  async getTile(args: {
    x: number
    y: number
    selection: { c?: number }
    signal?: AbortSignal
  }): Promise<PixelTile> {
    if (args.signal?.aborted) {
      throw new DOMException('Bitmap tile read aborted', 'AbortError')
    }
    const startX = args.x * this.tileSize
    const startY = args.y * this.tileSize
    const width = Math.max(
      0,
      Math.min(this.tileSize, this.width - startX),
    )
    const height = Math.max(
      0,
      Math.min(this.tileSize, this.height - startY),
    )
    return this.readChannel(
      args.selection.c ?? 0,
      startX,
      startY,
      width,
      height,
    )
  }

  async getRaster(args: {
    selection: { c?: number }
    signal?: AbortSignal
  }): Promise<PixelTile> {
    if (args.signal?.aborted) {
      throw new DOMException('Bitmap raster read aborted', 'AbortError')
    }
    return this.readChannel(
      args.selection.c ?? 0,
      0,
      0,
      this.width,
      this.height,
    )
  }

  dispose() {
    this.disposed = true
    this.rgba = new Uint8ClampedArray(0)
  }
}

export async function loadBitmap(source: ImageSource) {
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
    const context = canvas.getContext('2d', {
      willReadFrequently: true,
    })
    if (!context) {
      throw new Error('Unable to create a PNG decoding canvas')
    }
    context.fillStyle = '#fff'
    context.fillRect(0, 0, bitmap.width, bitmap.height)
    context.drawImage(bitmap, 0, 0)
    const rgba = context.getImageData(
      0,
      0,
      bitmap.width,
      bitmap.height,
    ).data
    const level = new RgbPixelSource(
      rgba,
      bitmap.width,
      bitmap.height,
    )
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
  } finally {
    bitmap.close()
  }
}
