import { loadMultiTiff, loadOmeTiff } from '@hms-dbmi/viv'
import { Pool } from 'geotiff'
import type { ImageSource, OmeLikeMetadata } from './types'
import {
  basenameFromPathish,
  sourceName,
  stripImageExtension,
} from './utils'

type LegacyElectronFile = File & { path?: string }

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
      return original.call(this, input, type)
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

export async function loadTiff(source: ImageSource) {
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
