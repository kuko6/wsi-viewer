import { loadOmeZarr } from '@hms-dbmi/viv'
import type { LocalZarrRegistration } from '../localResources'
import type { OmeLikeMetadata } from './types'
import { stripImageExtension } from './utils'

function dtypeToOme(dtype: string | undefined): string {
  const normalized = (dtype ?? 'Uint8').toLowerCase()
  if (normalized === 'float32') return 'float'
  if (normalized === 'float64') return 'double'
  return normalized
}

function hexColor(
  value: unknown,
): [number, number, number, number] | undefined {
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

type PixelReadArgs = {
  selection?: Record<string, number>
  [key: string]: unknown
}

type NgffLevel = {
  labels?: string[]
  shape?: number[]
  dtype?: string
  getTile: (args: PixelReadArgs) => Promise<unknown>
  getRaster: (args: PixelReadArgs) => Promise<unknown>
}

// The app selects `{ t, c, z }` for every image, but NGFF lets a dataset leave
// out any of those axes (`cyx`, `czyx`, plain `yx`, ...) and Viv's Zarr indexer
// throws on a key it has no axis for. Drop those keys at the reader, so the
// rest of the app can keep treating every image alike.
function wrapLevelForMissingAxes<Level extends NgffLevel>(
  level: Level,
): Level {
  const labels = level.labels ?? []
  if (['t', 'c', 'z'].every((axis) => labels.includes(axis))) {
    return level
  }
  const withKnownAxes = (args: PixelReadArgs): PixelReadArgs => ({
    ...args,
    selection: Object.fromEntries(
      Object.entries(args.selection ?? {}).filter(([axis]) =>
        labels.includes(axis),
      ),
    ),
  })
  const wrapper = Object.create(level) as Level
  Object.defineProperties(wrapper, {
    getTile: {
      value: (args: PixelReadArgs) => level.getTile(withKnownAxes(args)),
      enumerable: true,
    },
    getRaster: {
      value: (args: PixelReadArgs) =>
        level.getRaster(withKnownAxes(args)),
      enumerable: true,
    },
  })
  return wrapper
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
        coordinateTransformations?: {
          type?: string
          scale?: number[]
        }[]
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
  // Without a channel axis there is one plane, however many channels the
  // omero block names.
  const sizeC = axisSize('c')
  const axes = root.multiscales?.[0]?.axes ?? labels
  const scale =
    root.multiscales?.[0]?.datasets?.[0]?.coordinateTransformations
      ?.find((transform) => transform.type === 'scale')?.scale
  const physical: Record<string, unknown> = {}
  for (const axisName of ['x', 'y', 'z'] as const) {
    const index = axes.findIndex((axis) =>
      typeof axis === 'string'
        ? axis === axisName
        : axis.name === axisName,
    )
    if (index < 0 || !scale || !Number.isFinite(scale[index])) {
      continue
    }
    const axis = axes[index]
    const unit = typeof axis === 'string' ? undefined : axis.unit
    physical[`PhysicalSize${axisName.toUpperCase()}`] = scale[index]
    if (unit) {
      physical[`PhysicalSize${axisName.toUpperCase()}Unit`] = unit
    }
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

export async function loadLocalOmeZarr(
  source: LocalZarrRegistration,
) {
  // The renderer receives only an opaque protocol root. Electron resolves
  // every requested Zarr key beneath the selected directory and rejects path
  // traversal and symlink escapes.
  const result = await loadOmeZarr(source.url, {
    type: 'multiscales',
  })
  const data = result.data.map((level) =>
    wrapLevelForMissingAxes(level as unknown as NgffLevel),
  )
  return {
    data,
    metadata: normalizeNgffMetadata(
      result.metadata,
      data,
      source.name,
    ),
  }
}
