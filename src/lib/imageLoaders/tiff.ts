import { loadMultiTiff, loadOmeTiff } from '@hms-dbmi/viv'
import { Pool } from 'geotiff'
import type { ImageSource, OmeLikeMetadata } from './types'
import {
  basenameFromPathish,
  sourceName,
  stripImageExtension,
} from './utils'

type LegacyElectronFile = File & { path?: string }

type PixelData = {
  data: ArrayLike<number>
  width: number
  height: number
}

type PixelReadArgs = {
  selection?: {
    c?: number
    [key: string]: unknown
  }
  [key: string]: unknown
}

type LoaderLevel = {
  labels: string[]
  shape: number[]
  meta?: {
    photometricInterpretation?: number
    [key: string]: unknown
  }
  getTile: (args: PixelReadArgs) => Promise<PixelData>
  getRaster: (args: PixelReadArgs) => Promise<PixelData>
  [key: string]: unknown
}

type TiffLoadResult = {
  data: unknown[]
  metadata: unknown
}

const RGB_CHANNEL_NAMES = ['Red', 'Green', 'Blue'] as const

// One app-wide worker pool keeps TIFF decompression off the renderer thread.
// It is intentionally never torn down: recreating workers per image adds
// latency, while an idle pool has negligible cost.
let tilePool: Pool | null = null

function getTilePool(): Pool {
  if (!tilePool) {
    const cores =
      (typeof navigator !== 'undefined' &&
        navigator.hardwareConcurrency) ||
      4
    const workerCount = Math.max(1, Math.min(cores - 1, 8))
    tilePool = new Pool(
      workerCount,
      () =>
        new Worker(
          new URL(
            '../../workers/geotiffDecoder.worker.ts',
            import.meta.url,
          ),
          { type: 'module' },
        ),
    )
  }
  return tilePool
}

function withPlainTiffChannelName(
  metadata: unknown,
  displayName: string,
): unknown {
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

function normalizePackedRgbPixels(document: Document) {
  for (const pixels of Array.from(document.getElementsByTagName('Pixels'))) {
    const channels = Array.from(pixels.children).filter(
      (element) => element.localName === 'Channel',
    )
    const samplesPerPixel = Number(
      channels[0]?.getAttribute('SamplesPerPixel') ?? 1,
    )
    const isPackedRgb =
      channels.length === 1 &&
      samplesPerPixel === 3 &&
      Number(pixels.getAttribute('SizeC')) === 3
    if (isPackedRgb) {
      // OME SizeC counts RGB samples, but Viv also appends an interleaved
      // sample axis and then uses SizeC to calculate IFD offsets. Collapsing
      // only Viv's parsed channel axis keeps all three samples in the raster
      // while making every pyramid level address the single packed-RGB IFD.
      //
      // Some writers omit the OME Interleaved attribute when TIFF stores RGB
      // samples in separate planes (PlanarConfiguration=2). GeoTIFF.js still
      // interleaves those samples when Viv requests an interleaved raster, so
      // explicitly add the sample axis for both TIFF planar configurations.
      pixels.setAttribute('SizeC', '1')
      pixels.setAttribute('Interleaved', 'true')
    }
  }
}

// Viv 0.21 keys OME-XML elements by nodeName and therefore misses prefixed
// names such as `ome:Image`. This reference count prevents parallel OME-TIFF
// loads from restoring the global parser while another parse is still active.
let stripActive = 0
let savedParseFromString:
  | typeof DOMParser.prototype.parseFromString
  | null = null

async function loadOmeTiffStripNs(source: File | string) {
  if (stripActive === 0) {
    const proto = DOMParser.prototype
    const original = proto.parseFromString
    savedParseFromString = original
    proto.parseFromString = function (
      input: string,
      type: DOMParserSupportedType,
    ) {
      if (
        typeof input === 'string' &&
        /<[a-zA-Z][\w-]*:[A-Z]/.test(input)
      ) {
        input = input
          .replace(/<(\/?)[a-zA-Z][\w-]*:/g, '<$1')
          .replace(/\sxmlns:[\w-]+="[^"]*"/g, '')
          .replace(
            /\s[a-zA-Z][\w-]*:[a-zA-Z][\w-]*="[^"]*"/g,
            '',
          )
      }
      const document = original.call(this, input, type)
      normalizePackedRgbPixels(document)
      return document
    }
  }
  stripActive++
  try {
    return await loadOmeTiff(source, {
      images: 'first',
      pool: getTilePool(),
    })
  } finally {
    stripActive--
    if (stripActive === 0 && savedParseFromString) {
      DOMParser.prototype.parseFromString = savedParseFromString
      savedParseFromString = null
    }
  }
}

function deinterleaveRgbChannel(
  raw: PixelData,
  channel: number,
  samplesPerPixel: number,
): PixelData {
  const pixelCount = raw.width * raw.height
  if (
    channel < 0 ||
    channel >= samplesPerPixel ||
    raw.data.length !== pixelCount * samplesPerPixel
  ) {
    throw new Error(
      `Invalid packed RGB raster (${raw.data.length} values for ` +
        `${raw.width}×${raw.height}, channel ${channel})`,
    )
  }
  const ArrayType = (
    raw.data as unknown as {
      constructor: new (length: number) => {
        length: number
        [index: number]: number
      }
    }
  ).constructor
  const data = new ArrayType(pixelCount)
  for (let pixel = 0; pixel < pixelCount; pixel++) {
    data[pixel] = raw.data[pixel * samplesPerPixel + channel]
  }
  return { ...raw, data }
}

function wrapPackedRgbLevel(
  level: LoaderLevel,
  sampleAxis: number,
  samplesPerPixel: number,
): LoaderLevel {
  const labels = level.labels.filter((_, index) => index !== sampleAxis)
  const shape = level.shape.filter((_, index) => index !== sampleAxis)
  const channelAxis = labels.indexOf('c')
  if (channelAxis >= 0) shape[channelAxis] = samplesPerPixel

  const readChannel = async (
    reader: (args: PixelReadArgs) => Promise<PixelData>,
    args: PixelReadArgs,
  ) => {
    const channel = args?.selection?.c ?? 0
    const sourceArgs = {
      ...args,
      selection: { ...args?.selection, c: 0 },
    }
    const raw = await reader(sourceArgs)
    return deinterleaveRgbChannel(raw, channel, samplesPerPixel)
  }

  // Viv renders a loader whose final shape axis is 3 as one packed bitmap.
  // Remove that axis after splitting samples so the normal multi-channel
  // shader, histograms, measurements, and Smart Segment all see scalar data.
  const wrapper = Object.create(level) as LoaderLevel
  Object.defineProperties(wrapper, {
    labels: { value: labels, enumerable: true },
    shape: { value: shape, enumerable: true },
    getTile: {
      value: (args: PixelReadArgs) =>
        readChannel(level.getTile.bind(level), args),
      enumerable: true,
    },
    getRaster: {
      value: (args: PixelReadArgs) =>
        readChannel(level.getRaster.bind(level), args),
      enumerable: true,
    },
  })
  return wrapper
}

function normalizePackedRgbResult(
  result: TiffLoadResult,
): TiffLoadResult {
  const firstLevel = result.data[0] as LoaderLevel | undefined
  const sampleAxis = firstLevel?.labels?.indexOf('_c') ?? -1
  const samplesPerPixel =
    sampleAxis >= 0 ? firstLevel?.shape?.[sampleAxis] : undefined
  if (
    !firstLevel ||
    firstLevel.meta?.photometricInterpretation !== 2 ||
    sampleAxis < 0 ||
    samplesPerPixel !== 3
  ) {
    return result
  }

  const metadata = result.metadata as OmeLikeMetadata
  const pixels = { ...(metadata?.Pixels ?? {}) }
  const existingChannels = pixels.Channels ?? []
  pixels.SizeC = samplesPerPixel
  pixels.Interleaved = false
  pixels.Channels = RGB_CHANNEL_NAMES.map((Name, index) => ({
    ...(existingChannels.length === samplesPerPixel
      ? existingChannels[index]
      : {}),
    Name,
    SamplesPerPixel: 1,
  }))

  return {
    ...result,
    data: result.data.map((level) =>
      wrapPackedRgbLevel(
        level as LoaderLevel,
        sampleAxis,
        samplesPerPixel,
      ),
    ),
    metadata: {
      ...metadata,
      Pixels: pixels,
    },
  }
}

export async function loadTiff(source: ImageSource) {
  const sourceArg: File | string =
    source instanceof File ? source : source.url
  const displayName = basenameFromPathish(sourceName(source))
  try {
    return normalizePackedRgbResult(await loadOmeTiffStripNs(sourceArg))
  } catch (omeError) {
    try {
      if (typeof sourceArg === 'string') {
        const result = await loadMultiTiff(
          [[{ c: 0, t: 0, z: 0 }, sourceArg]],
          { name: displayName, pool: getTilePool() },
        )
        return {
          ...result,
          metadata: withPlainTiffChannelName(
            result.metadata,
            displayName,
          ),
        }
      }
      const electronFile = sourceArg as LegacyElectronFile
      if (!electronFile.path) {
        throw new Error(
          'Electron did not provide file.path; cannot load non-OME TIFF',
        )
      }
      const result = await loadMultiTiff(
        [[{ c: 0, t: 0, z: 0 }, electronFile]],
        { name: displayName, pool: getTilePool() },
      )
      return {
        ...result,
        metadata: withPlainTiffChannelName(result.metadata, displayName),
      }
    } catch (plainError) {
      const detail =
        plainError instanceof Error
          ? plainError.message
          : String(plainError)
      const omeDetail =
        omeError instanceof Error ? omeError.message : String(omeError)
      throw new Error(
        `Unable to load TIFF (${detail}; OME reader: ${omeDetail})`,
      )
    }
  }
}
