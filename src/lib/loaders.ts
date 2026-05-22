import { loadMultiTiff, loadOmeTiff } from '@hms-dbmi/viv'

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
// Returns the same loader+metadata shape as loadOmeTiff.
export async function loadAnyTiff(file: File) {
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
