import {
  loadMultiTiff,
  loadOmeTiff,
  TiffPixelSource,
} from '@hms-dbmi/viv'
import { GeoTIFF, GeoTIFFImage, Pool } from 'geotiff'
import { createTiffSource } from './tiffSource'
import {
  attachLocalResourceReleases,
  registerOmeCompanion,
  releaseLocalResource,
  type LocalFileRegistration,
} from '../localResources'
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

type OmeTiffData = {
  FirstC?: number
  UUID?: {
    FileName?: string
  }
  [key: string]: unknown
}

const RGB_CHANNEL_NAMES = ['Red', 'Green', 'Blue'] as const

type TiffSampleFormatDirectory = {
  SamplesPerPixel?: number
  SampleFormat?: ArrayLike<number>
}

const SAMPLE_FORMAT_PATCH_FLAG =
  '__electronVivNormalizesShortSampleFormat' as const

type PatchedGeoTiffPrototype = typeof GeoTIFFImage.prototype & {
  [SAMPLE_FORMAT_PATCH_FLAG]?: true
}

function installSampleFormatCompatibility() {
  const prototype =
    GeoTIFFImage.prototype as PatchedGeoTiffPrototype
  if (prototype[SAMPLE_FORMAT_PATCH_FLAG]) return

  const readRasters = prototype.readRasters
  prototype.readRasters = function (
    this: GeoTIFFImage,
    options?: Parameters<GeoTIFFImage['readRasters']>[0],
  ) {
    const directory =
      this.fileDirectory as TiffSampleFormatDirectory
    const samplesPerPixel = directory.SamplesPerPixel ?? 1
    const sampleFormat = directory.SampleFormat
    if (sampleFormat && sampleFormat.length < samplesPerPixel) {
      const fallback = sampleFormat[0] ?? 1
      // Some OME writers store one SampleFormat value for an RGB IFD and
      // expect readers to apply it to every sample. GeoTIFF.js indexes the
      // short array directly, so samples 1/2 otherwise fail as "unsupported"
      // even though all samples are ordinary uint8/uint16 data.
      directory.SampleFormat = Array.from(
        { length: samplesPerPixel },
        (_, index) => sampleFormat[index] ?? fallback,
      )
    }
    return readRasters.call(this, options)
  }
  Object.defineProperty(prototype, SAMPLE_FORMAT_PATCH_FLAG, {
    value: true,
  })
}

installSampleFormatCompatibility()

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

async function loadOmeTiffStripNs(
  source: File | string,
  boundedSource?: GeoTIFF,
) {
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
      source: boundedSource,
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

  // Viv requests every visible channel of one tile concurrently. Packed TIFF
  // stores all RGB samples together, so decoding separately per channel does
  // the same work three times. Share only in-flight reads (including signal
  // identity), then drop them immediately so this wrapper adds no tile cache.
  const signalIds = new WeakMap<object, number>()
  let nextSignalId = 1
  const signalId = (signal: unknown) => {
    if (!signal || typeof signal !== 'object') return 0
    const existing = signalIds.get(signal)
    if (existing) return existing
    const id = nextSignalId++
    signalIds.set(signal, id)
    return id
  }
  const pendingTiles = new Map<string, Promise<PixelData>>()
  const pendingRasters = new Map<string, Promise<PixelData>>()
  const readChannel = async (
    reader: (args: PixelReadArgs) => Promise<PixelData>,
    pending: Map<string, Promise<PixelData>>,
    args: PixelReadArgs,
    includeTile: boolean,
  ) => {
    const channel = args?.selection?.c ?? 0
    const selection = Object.entries(args?.selection ?? {})
      .filter(([key]) => key !== 'c')
      .sort(([left], [right]) => left.localeCompare(right))
    const key = JSON.stringify([
      includeTile ? args.x : null,
      includeTile ? args.y : null,
      signalId(args.signal),
      selection,
    ])
    let shared = pending.get(key)
    if (!shared) {
      const sourceArgs = {
        ...args,
        selection: { ...args?.selection, c: 0 },
      }
      shared = reader(sourceArgs).finally(() => pending.delete(key))
      pending.set(key, shared)
    }
    const raw = await shared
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
        readChannel(
          level.getTile.bind(level),
          pendingTiles,
          args,
          true,
        ),
      enumerable: true,
    },
    getRaster: {
      value: (args: PixelReadArgs) =>
        readChannel(
          level.getRaster.bind(level),
          pendingRasters,
          args,
          false,
        ),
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

function wrapSingleCompanionChannelLevel(
  level: LoaderLevel,
): LoaderLevel {
  const shape = [...level.shape]
  const channelAxis = level.labels.indexOf('c')
  if (channelAxis >= 0) shape[channelAxis] = 1

  const readCurrentFile = (
    reader: (args: PixelReadArgs) => Promise<PixelData>,
    args: PixelReadArgs,
  ) =>
    reader({
      ...args,
      selection: { ...args?.selection, c: 0 },
    })

  const wrapper = Object.create(level) as LoaderLevel
  Object.defineProperties(wrapper, {
    shape: { value: shape, enumerable: true },
    getTile: {
      value: (args: PixelReadArgs) =>
        readCurrentFile(level.getTile.bind(level), args),
      enumerable: true,
    },
    getRaster: {
      value: (args: PixelReadArgs) =>
        readCurrentFile(level.getRaster.bind(level), args),
      enumerable: true,
    },
  })
  return wrapper
}

function normalizeSingleCompanionFileResult(
  result: TiffLoadResult,
  displayName: string,
): TiffLoadResult {
  const metadata = result.metadata as OmeLikeMetadata
  const pixels = metadata?.Pixels
  const channels = pixels?.Channels ?? []
  const tiffData = (pixels?.TiffData ?? []) as OmeTiffData[]
  const referencedFiles = new Set(
    tiffData
      .map((entry) => entry.UUID?.FileName)
      .filter((fileName): fileName is string => !!fileName),
  )
  if (
    !pixels ||
    (pixels.SizeC ?? 1) <= 1 ||
    channels.length !== pixels.SizeC ||
    referencedFiles.size <= 1
  ) {
    return result
  }

  const openedName = basenameFromPathish(displayName).toLowerCase()
  const currentEntry = tiffData.find(
    (entry) =>
      basenameFromPathish(entry.UUID?.FileName ?? '').toLowerCase() ===
      openedName,
  )
  const channelIndex = currentEntry?.FirstC
  if (
    channelIndex === undefined ||
    channelIndex < 0 ||
    channelIndex >= channels.length
  ) {
    return result
  }

  // Some OME companion sets repeat metadata for every channel file. Viv's
  // single-file path treats SizeC as an IFD count and therefore looks for the
  // other companion channels inside the opened file. Expose the current file
  // as its one real channel, either as the missing-sibling fallback or as one
  // file opened independently of its companion set.
  const normalizedTiffData = {
    ...currentEntry,
    FirstC: 0,
  }
  return {
    ...result,
    data: result.data.map((level) =>
      wrapSingleCompanionChannelLevel(level as LoaderLevel),
    ),
    metadata: {
      ...metadata,
      Pixels: {
        ...pixels,
        SizeC: 1,
        Channels: [{ ...channels[channelIndex] }],
        TiffData: [normalizedTiffData],
      },
    },
  }
}

function hasOmeCompanionSet(
  result: TiffLoadResult,
  displayName: string,
): boolean {
  const metadata = result.metadata as OmeLikeMetadata
  const pixels = metadata?.Pixels
  const channels = pixels?.Channels ?? []
  const sizeC = pixels?.SizeC ?? 1
  const tiffData = (pixels?.TiffData ?? []) as OmeTiffData[]
  const openedName = basenameFromPathish(displayName).toLowerCase()
  const referencedFiles = new Set(
    tiffData
      .map((entry) => entry.UUID?.FileName)
      .filter((fileName): fileName is string => !!fileName),
  )
  return (
    sizeC > 1 &&
    channels.length === sizeC &&
    referencedFiles.size === sizeC &&
    Array.from(referencedFiles).some(
      (fileName) =>
        basenameFromPathish(fileName).toLowerCase() === openedName,
    )
  )
}

async function loadCompanionSet(
  source: LocalFileRegistration,
  initialResult: TiffLoadResult,
  displayName: string,
): Promise<TiffLoadResult> {
  if (!hasOmeCompanionSet(initialResult, displayName)) {
    return normalizeSingleCompanionFileResult(
      initialResult,
      displayName,
    )
  }

  let registrationId: string | null = null
  try {
    const registration = await registerOmeCompanion(source.id)
    if (!registration) {
      throw new Error('OME companion registration is unavailable')
    }
    registrationId = registration.id
    const result = normalizePackedRgbResult(
      await loadOmeTiffStripNs(registration.url),
    )
    attachLocalResourceReleases(result.data, [registration.id])
    return result
  } catch (error) {
    if (registrationId) releaseLocalResource(registrationId)
    console.warn(
      'Unable to load complete OME companion set; opening the selected channel only:',
      error,
    )
    return normalizeSingleCompanionFileResult(
      initialResult,
      displayName,
    )
  }
}

function tiffDataType(image: GeoTIFFImage): {
  loader: 'Uint8' | 'Uint16' | 'Uint32' | 'Int8' | 'Int16' | 'Int32' | 'Float32' | 'Float64'
  metadata: string
} {
  const format = Number(image.getSampleFormat(0) ?? 1)
  const bits = Number(image.getBitsPerSample(0))
  const prefix = format === 1 ? 'Uint' : format === 2 ? 'Int' : null
  if (prefix && (bits === 8 || bits === 16 || bits === 32)) {
    const loader = `${prefix}${bits}` as
      | 'Uint8'
      | 'Uint16'
      | 'Uint32'
      | 'Int8'
      | 'Int16'
      | 'Int32'
    return { loader, metadata: loader.toLowerCase() }
  }
  if (format === 3 && (bits === 16 || bits === 32)) {
    return { loader: 'Float32', metadata: 'float' }
  }
  if (format === 3 && bits === 64) {
    return { loader: 'Float64', metadata: 'double' }
  }
  throw new Error(`Unsupported TIFF sample format ${format}/${bits}-bit`)
}

async function loadPlainTiffFromSource(
  source: GeoTIFF,
  displayName: string,
): Promise<TiffLoadResult> {
  const image = await source.getImage(0)
  const dtype = tiffDataType(image)
  const tileSize = 2 ** Math.floor(
    Math.log2(Math.max(1, Math.min(
      image.getTileWidth(),
      image.getTileHeight(),
    ))),
  )
  const labels: ['t', 'c', 'z', 'y', 'x'] = [
    't', 'c', 'z', 'y', 'x',
  ]
  const loader = new TiffPixelSource<['t', 'c', 'z']>(
    async () => image,
    dtype.loader,
    tileSize,
    [1, 1, 1, image.getHeight(), image.getWidth()],
    labels,
    {
      photometricInterpretation:
        image.fileDirectory.PhotometricInterpretation,
    },
    getTilePool(),
  )
  return {
    data: [loader],
    metadata: {
      ID: displayName,
      Name: stripImageExtension(displayName),
      Pixels: {
        DimensionOrder: 'XYZCT',
        SizeT: 1,
        SizeC: 1,
        SizeZ: 1,
        SizeY: image.getHeight(),
        SizeX: image.getWidth(),
        Type: dtype.metadata,
        Channels: [{ ID: 'Channel:0', Name: stripImageExtension(displayName) }],
      },
    },
  }
}

function attachTiffSourceDispose(loader: unknown[], source: GeoTIFF) {
  const disposable = loader as typeof loader & {
    dispose?: () => void | Promise<void>
  }
  const previousDispose = disposable.dispose
  Object.defineProperty(disposable, 'dispose', {
    configurable: true,
    async value() {
      try {
        await previousDispose?.call(disposable)
      } finally {
        await source.close()
      }
    },
  })
}

export async function loadTiff(source: ImageSource) {
  const sourceArg: File | string =
    source instanceof File ? source : source.url
  const displayName = basenameFromPathish(sourceName(source))
  const boundedSource =
    typeof sourceArg === 'string'
      ? await GeoTIFF.fromSource(createTiffSource(sourceArg))
      : undefined
  try {
    const initialResult = normalizePackedRgbResult(
      await loadOmeTiffStripNs(sourceArg, boundedSource),
    )
    const result =
      !(source instanceof File) && source.kind === 'file'
        ? await loadCompanionSet(source, initialResult, displayName)
        : normalizeSingleCompanionFileResult(initialResult, displayName)
    if (boundedSource) {
      // A missing-companion fallback wraps levels into a new array but still
      // reads this source. Array identity cannot decide whether it is retired.
      attachTiffSourceDispose(result.data, boundedSource)
    }
    return result
  } catch (omeError) {
    try {
      if (boundedSource) {
        const result = await loadPlainTiffFromSource(
          boundedSource,
          displayName,
        )
        attachTiffSourceDispose(result.data, boundedSource)
        return result
      }
      const electronFile = sourceArg as LegacyElectronFile
      if (!electronFile.path) {
        throw new Error(
          'Electron did not provide file.path; cannot load non-OME TIFF',
        )
      }
      const result = await loadMultiTiff(
        [
          [
            { c: 0, t: 0, z: 0 },
            // Electron 32+ removed `path` from its File type augmentation;
            // presence was verified above, satisfy viv's legacy signature.
            electronFile as File & { path: string },
          ],
        ],
        { name: displayName, pool: getTilePool() },
      )
      return {
        ...result,
        metadata: withPlainTiffChannelName(result.metadata, displayName),
      }
    } catch (plainError) {
      await Promise.resolve(boundedSource?.close()).catch(() => undefined)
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
