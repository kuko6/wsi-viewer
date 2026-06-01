import { loadMultiTiff, loadOmeTiff } from '@hms-dbmi/viv'
import { track } from './leakProbe'

// Electron sets a non-standard `path` (absolute fs path) on dropped/picked
// File objects in this version. loadMultiTiff needs it.
type ElectronFile = File & { path: string }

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

async function loadOmeTiffStripNs(file: File) {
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
    return await loadOmeTiff(file, { images: 'first' })
  } finally {
    stripActive--
    if (stripActive === 0 && savedParseFromString) {
      DOMParser.prototype.parseFromString = savedParseFromString
      savedParseFromString = null
    }
  }
}

// Try OME-TIFF first; fall back to single-channel plain-TIFF via loadMultiTiff.
// Returns the same loader+metadata shape as loadOmeTiff.
export async function loadAnyTiff(file: File) {
  const result = await loadAnyTiffInner(file)
  // Track on success only so the probe counts reflect actually-loaded images.
  track(result.data, 'loader')
  track(result.metadata, 'metadata')
  return result
}

async function loadAnyTiffInner(file: File) {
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
