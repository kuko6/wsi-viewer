import type { FeatureCollection, Geometry } from 'geojson'
import type {
  SegmentationClass,
  SegmentationColorMode,
  SegmentationFeature,
  SegmentationProperties,
} from '../types'
import {
  releaseLocalResource,
  type LocalFileRegistration,
} from './localResources'

export function isGeoJsonFile(file: File) {
  const name = file.name.toLowerCase()
  return name.endsWith('.geojson') || name.endsWith('.json')
}

function isFeatureCollection(
  value: unknown,
): value is FeatureCollection<Geometry, SegmentationProperties> {
  if (!value || typeof value !== 'object') return false
  const candidate = value as { type?: unknown; features?: unknown }
  return candidate.type === 'FeatureCollection' && Array.isArray(candidate.features)
}

// GeoJSON is small enough to read in one pass, so a native file capability can
// be released immediately after parsing rather than living with image loaders.
export type GeoJsonSource = File | LocalFileRegistration

export async function readGeoJsonFeatureCollection(
  source: GeoJsonSource,
): Promise<{ data: FeatureCollection<Geometry, SegmentationProperties>; fileName: string }> {
  try {
    const text =
      source instanceof File
        ? await source.text()
        : await (await fetch(source.url)).text()
    const parsed = JSON.parse(text) as unknown
    if (!isFeatureCollection(parsed)) {
      throw new Error('GeoJSON must be a FeatureCollection')
    }
    return { data: parsed, fileName: source.name }
  } finally {
    if (!(source instanceof File)) releaseLocalResource(source.id)
  }
}

export function partitionGeoJsonFeatures(
  data: FeatureCollection<Geometry, SegmentationProperties>,
): {
  annotations: SegmentationFeature[]
  segmentations: SegmentationFeature[]
} {
  const annotations: SegmentationFeature[] = []
  const segmentations: SegmentationFeature[] = []
  for (const feature of data.features) {
    const objectType = feature.properties?.objectType
    if (typeof objectType === 'string' && objectType.toLowerCase() === 'annotation') {
      annotations.push(feature)
    } else {
      segmentations.push(feature)
    }
  }
  return { annotations, segmentations }
}

export const DEFAULT_SEGMENTATION_COLOR: [number, number, number] = [74, 222, 128]
export const UNCLASSIFIED_KEY = '__unclassified__'

// The class bucket a feature belongs to: the same key that
// `enumerateSegmentationClasses` reports and class color overrides use.
export function segmentationClassKey(
  properties: SegmentationProperties | null | undefined,
): string {
  return classKeyFromColor(properties?.classification?.color)
}

function classKeyFromColor(color: unknown): string {
  if (
    Array.isArray(color) &&
    color.length >= 3 &&
    color.every((c) => typeof c === 'number' && Number.isFinite(c))
  ) {
    return `${color[0]}-${color[1]}-${color[2]}`
  }
  return UNCLASSIFIED_KEY
}

function baseClassColor(color: unknown): [number, number, number] {
  if (
    Array.isArray(color) &&
    color.length >= 3 &&
    color.every((c) => typeof c === 'number' && Number.isFinite(c))
  ) {
    return [color[0], color[1], color[2]]
  }
  return DEFAULT_SEGMENTATION_COLOR
}

// Bucket features by their classification.color so the Class-mode UI can show
// "one row per class" instead of "one row per cell". When names within a
// bucket disagree (e.g. QuPath data where each cell carries a unique label ID
// inside the name like "label: 973, pheno: 22"), we surface the comma-separated
// segments that ALL names in the bucket share — usually the phenotype piece —
// then strip the "key:" prefix via `formatClassificationName`.
export function enumerateSegmentationClasses(
  features: SegmentationFeature[],
): SegmentationClass[] {
  const groups = new Map<
    string,
    { names: Set<string>; color: [number, number, number]; count: number }
  >()
  for (const f of features) {
    const cls = f.properties?.classification
    const key = classKeyFromColor(cls?.color)
    const color = baseClassColor(cls?.color)
    const name = typeof cls?.name === 'string' ? cls.name : null
    const existing = groups.get(key)
    if (existing) {
      existing.count++
      if (name !== null) existing.names.add(name)
    } else {
      const names = new Set<string>()
      if (name !== null) names.add(name)
      groups.set(key, { names, color, count: 1 })
    }
  }
  let synthetic = 1
  const out: SegmentationClass[] = []
  for (const [key, info] of groups.entries()) {
    let displayName: string
    if (key === UNCLASSIFIED_KEY) {
      displayName = 'Unclassified'
    } else if (info.names.size === 0) {
      displayName = `Class #${synthetic++}`
    } else {
      const raw =
        info.names.size === 1
          ? (info.names.values().next().value as string)
          : commonNameSegments(Array.from(info.names))
      const formatted = formatClassificationName(raw)
      displayName = formatted || `Class #${synthetic++}`
    }
    out.push({ key, name: displayName, color: info.color, count: info.count })
  }
  out.sort((a, b) => b.count - a.count)
  return out
}

// Splits each name on commas and keeps the segments that appear in every name.
// For QuPath-style names like "label: 973, pheno: 22" this collapses across
// the per-cell label part and leaves shared phenotype/class segments.
function commonNameSegments(names: string[]): string {
  if (names.length === 0) return ''
  const sets = names.map((n) =>
    n
      .split(/,\s*/)
      .map((s) => s.trim())
      .filter(Boolean),
  )
  const common = sets[0].filter((segment) => sets.every((set) => set.includes(segment)))
  return common.join(', ')
}

// QuPath classification names look like "label: 10102, pheno: Proliferating
// cells" — a comma-separated list of "key: value" pairs. The "label" pair is
// a per-cell unique ID and noise to a human reader, so we drop it; for the
// rest we strip the "key:" prefix and keep just the values. Plain names with
// no colon (e.g. "Tumor") pass through unchanged.
export function formatClassificationName(name: string): string {
  const parts = name.split(/,\s*/).map((s) => s.trim()).filter(Boolean)
  const values: string[] = []
  for (const part of parts) {
    const m = part.match(/^([A-Za-z_]\w*)\s*:\s*(.+)$/)
    if (!m) {
      values.push(part)
      continue
    }
    if (m[1].toLowerCase() === 'label') continue
    values.push(m[2].trim())
  }
  return values.join(', ')
}

// One factory used for both line and fill accessors — passing a different
// `alpha` is how we get translucent fill (e.g. 80/255) and opaque outline
// (255/255) without duplicating per-mode branching.
//
// `featureToUniqueIndex` only matters for `mode === 'unique'`: when a layer's
// own feature ordering should not directly seed the hue. The nucleus layer
// passes `nucleusToCellIdx` so each nucleus picks up its parent cell's color
// instead of its position in the (filtered) nucleus array.
export function makeSegmentationColorAccessor(
  mode: SegmentationColorMode,
  singleColor: [number, number, number],
  classOverrides: Record<string, [number, number, number]>,
  alpha: number,
  featureToUniqueIndex: Uint32Array | null = null,
): (
  feature: SegmentationFeature,
  info: { index: number; data?: unknown },
) => [number, number, number, number] {
  if (mode === 'unique') {
    return (_feature, info) => {
      // deck.gl's binary GeoJsonLayer splits a polygon feature into two sub-
      // layers with different indexing: the fill iterates polygons (index =
      // polygon #), the outline iterates rings (index = ring #). For a feature
      // with holes or a MultiPolygon those diverge, so seeding the hue from
      // `info.index` would give the outline a different color than the fill.
      // Resolve back to the real per-feature index via the per-vertex
      // `featureIds` array — same value for both sub-layers, so they agree.
      let featIdx = info.index
      const data = info.data as
        | { featureIds?: { value: ArrayLike<number> }; startIndices?: ArrayLike<number> }
        | undefined
      if (data?.featureIds && data?.startIndices) {
        const vertexIdx = data.startIndices[info.index]
        featIdx = data.featureIds.value[vertexIdx]
      }
      const uniqueIdx = featureToUniqueIndex ? featureToUniqueIndex[featIdx] : featIdx
      const [r, g, b] = getUniqueSegmentationColor(uniqueIdx)
      return [r, g, b, alpha]
    }
  }
  if (mode === 'single') {
    const [r, g, b] = singleColor
    const out: [number, number, number, number] = [r, g, b, alpha]
    return () => out
  }
  return (feature) => {
    const color = feature.properties?.classification?.color
    const key = classKeyFromColor(color)
    const base = baseClassColor(color)
    const ov = classOverrides[key]
    if (ov) return [ov[0], ov[1], ov[2], alpha]
    return [base[0], base[1], base[2], alpha]
  }
}

// Distinct color per feature index. We walk hues by the golden angle (≈137.5°)
// so consecutive indices land far apart on the color wheel.
function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const hp = h * 6
  const x = c * (1 - Math.abs((hp % 2) - 1))
  let r = 0, g = 0, b = 0
  if (hp < 1) { r = c; g = x }
  else if (hp < 2) { r = x; g = c }
  else if (hp < 3) { g = c; b = x }
  else if (hp < 4) { g = x; b = c }
  else if (hp < 5) { r = x; b = c }
  else { r = c; b = x }
  const m = l - c / 2
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

export function getUniqueSegmentationColor(index: number): [number, number, number, number] {
  const hue = ((index * 137.508) % 360) / 360
  const [r, g, b] = hslToRgb(hue, 0.7, 0.55)
  return [r, g, b, 255]
}
