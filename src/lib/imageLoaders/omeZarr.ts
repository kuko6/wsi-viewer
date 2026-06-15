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
  const sizeC = axisSize('c', Math.max(1, channels.length))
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
  return {
    data: result.data,
    metadata: normalizeNgffMetadata(
      result.metadata,
      result.data,
      source.name,
    ),
  }
}
