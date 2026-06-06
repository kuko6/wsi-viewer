import { loadMultiTiff, loadOmeTiff } from '@hms-dbmi/viv'
import { Pool } from 'geotiff'

// A shared pool of Web Workers that decompress TIFF tiles off the main thread.
// Without it, every tile's LZW/Deflate/JPEG decode runs on the UI thread, so
// zooming into a tiled region fills in visibly tile-by-tile and a heavy tile
// can lock the app for a beat. The pool parallelizes decode across cores and
// keeps the main thread free, so tiles arrive faster and panning/zooming stays
// responsive while they load.
//
// One app-wide pool (not one per image): the workers are a fixed resource that
// sit idle between decodes, and re-spawning them on every file open would add
// latency and churn — so we never tear it down. Sized just under
// hardwareConcurrency to leave a core for the UI/render thread, and capped so a
// many-core machine doesn't spin up a dozen workers for little extra gain.
//
// geotiff's pool workers use geotiff's *built-in* decoders, not Viv's faster
// main-thread LZW override (addDecoder). Viv only swaps in a quicker LZW — it
// adds no new compression support — so the workers still decode every file the
// main thread can; LZW tiles just use the stock decoder. Going parallel and
// off-thread far outweighs that per-tile decoder difference.
let tilePool: Pool | null = null
function getTilePool(): Pool {
  if (!tilePool) {
    const cores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4
    tilePool = new Pool(Math.max(1, Math.min(cores - 1, 8)))
  }
  return tilePool
}

// Electron sets a non-standard `path` (absolute fs path) on dropped/picked
// File objects in this version. loadMultiTiff needs it.
type ElectronFile = File & { path: string }

type OmeChannel = {
  Name?: string
  Color?: [number, number, number, number?]
}

type OmePixels = {
  Channels?: OmeChannel[]
  SizeC?: number
}

type OmeLikeMetadata = {
  Pixels?: OmePixels
  [key: string]: unknown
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

function stripTiffExtension(fileName: string): string {
  return fileName.replace(/\.(?:ome\.)?tiff?$/i, '')
}

function withPlainTiffChannelName(metadata: unknown, displayName: string): unknown {
  if (!metadata || typeof metadata !== 'object') return metadata
  const normalizedName = stripTiffExtension(displayName)
  const next = { ...(metadata as OmeLikeMetadata) }
  const pixels = { ...(next.Pixels ?? {}) }
  const channels = [...(pixels.Channels ?? [])]
  channels[0] = { ...(channels[0] ?? {}), Name: normalizedName }
  pixels.Channels = channels
  next.Pixels = pixels
  return next
}

// Viv 0.21's OME-XML→JSON converter keys child elements by `nodeName`, which
// keeps namespace prefixes (`ome:Image`) — its Zod schema then can't find
// `Image` and rejects the file. tifffile.py writes prefixed OME-XML;
// bioformats does not. Patch DOMParser globally for as long as any OME load
// is in flight to drop namespace prefixes on element names, xmlns:* decls,
// and prefixed attributes (e.g. xsi:schemaLocation).
//
// Reference-counted because per-call install/restore races under parallel
// loads: a second call started while the first was awaiting tile reads would
// see the first call's patched function as the "original" and then the first
// call's finally would restore DOMParser to the real original mid-parse of
// the second call, dropping it into the loadMultiTiff fallback.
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

// Source for loadAnyTiff: a drag-dropped File (Electron exposes file.path
// for the multi-tiff fallback) or a URL (e.g. our viv-file:// scheme for
// menu-opened files). URL form is preferred for menu opens since
// GeoTIFF.js's URL path uses HTTP Range requests, avoiding an up-front full
// read.
export type TiffSource = File | { url: string; name: string }

// Try OME-TIFF first; fall back to single-channel plain-TIFF via loadMultiTiff.
// Returns the same loader+metadata shape as loadOmeTiff.
export async function loadAnyTiff(source: TiffSource) {
  const sourceArg: File | string = source instanceof File ? source : source.url
  const displayName = source instanceof File
    ? basenameFromPathish(source.name)
    : basenameFromPathish(source.name)
  try {
    return await loadOmeTiffStripNs(sourceArg)
  } catch {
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
    const ef = sourceArg as ElectronFile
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
  }
}
