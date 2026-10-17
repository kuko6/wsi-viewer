import { geojsonToBinary } from '@loaders.gl/gis'
import type { BinaryFeatureCollection } from '@loaders.gl/schema'
import type { FeatureCollection, Geometry } from 'geojson'
import type {
  LoadedSegmentation,
  PolygonHitIndex,
  SegmentationClass,
  SegmentationColorMode,
  SegmentationFeature,
  SegmentationFeatureWithNucleus,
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

export function segmentationMatchKey(fileName: string) {
  return fileName
    .toLowerCase()
    .replace(/\.ome\.tiff?$/, '')
    .replace(/\.tiff?$/, '')
    .replace(/\.(?:png|jpe?g|avs|bif|czi|dcm|mrxs|ndpi|scn|svs|svslide|vms|vmu)$/, '')
    .replace(/\.ome\.zarr$/, '')
    .replace(/\.geojson$/, '')
    .replace(/\.json$/, '')
}

function isFeatureCollection(value: unknown): value is LoadedSegmentation['data'] {
  if (!value || typeof value !== 'object') return false
  const candidate = value as { type?: unknown; features?: unknown }
  return candidate.type === 'FeatureCollection' && Array.isArray(candidate.features)
}

// GeoJSON is small enough to read in one pass, so a native file capability can
// be released immediately after parsing rather than living with image loaders.
export type GeoJsonSource = File | LocalFileRegistration
export type SegmentationSource = GeoJsonSource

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

// `geojsonToBinary` flattens features into typed-array buffers (positions,
// triangle indices, polygon indices) so deck.gl can upload them straight to the
// GPU. Crucially we pre-triangulate on the JS side once at load instead of
// re-running earcut every time the GeoJsonLayer rebuilds. Float32 positions
// roughly halve VRAM for coordinates with no visible precision loss at WSI
// pixel scale. `numericPropKeys: []` skips the auto-detection pass over every
// feature's properties (we never read numeric props in the shader).
function toBinary(features: SegmentationFeature[]): BinaryFeatureCollection {
  return geojsonToBinary(features, {
    fixRingWinding: true,
    triangulate: true,
    PositionDataType: Float32Array,
    numericPropKeys: [],
  })
}

// Per-feature bbox + ring index range. The bbox is used to prune most
// candidates on a click in O(N); the ring range tells the precise
// point-in-polygon test exactly which rings of `primitivePolygonIndices`
// belong to a given feature (rings are interleaved across all polygons).
function buildHitIndex(binary: BinaryFeatureCollection): PolygonHitIndex {
  const poly = binary.polygons
  if (!poly) return { bboxes: new Float32Array(0), ringRanges: new Uint32Array(0) }
  const positions = poly.positions.value as ArrayLike<number>
  const posSize = poly.positions.size
  const polyIndices = poly.polygonIndices.value
  const primIndices = poly.primitivePolygonIndices.value
  const count = polyIndices.length - 1
  const bboxes = new Float32Array(count * 4)
  const ringRanges = new Uint32Array(count * 2)
  let r = 0
  const totalRings = primIndices.length - 1
  for (let i = 0; i < count; i++) {
    const polyStart = polyIndices[i]
    const polyEnd = polyIndices[i + 1]
    let xmin = Infinity, ymin = Infinity, xmax = -Infinity, ymax = -Infinity
    for (let v = polyStart; v < polyEnd; v++) {
      const x = positions[v * posSize]
      const y = positions[v * posSize + 1]
      if (x < xmin) xmin = x
      if (y < ymin) ymin = y
      if (x > xmax) xmax = x
      if (y > ymax) ymax = y
    }
    bboxes[i * 4] = xmin
    bboxes[i * 4 + 1] = ymin
    bboxes[i * 4 + 2] = xmax
    bboxes[i * 4 + 3] = ymax
    const rStart = r
    while (r < totalRings && primIndices[r] < polyEnd) r++
    ringRanges[i * 2] = rStart
    ringRanges[i * 2 + 1] = r
  }
  return { bboxes, ringRanges }
}

// Mean of each polygon's vertices (in world units). Cheaper than a true
// area-weighted centroid and good enough for the low-zoom dot LOD — at the
// scale where dots replace polygons each cell is only a couple pixels wide,
// so vertex-mean vs. area-centroid is well below 1 px of difference.
function buildCentroids(binary: BinaryFeatureCollection): Float32Array {
  const poly = binary.polygons
  if (!poly) return new Float32Array(0)
  const positions = poly.positions.value as ArrayLike<number>
  const posSize = poly.positions.size
  const polyIndices = poly.polygonIndices.value
  const count = polyIndices.length - 1
  const centroids = new Float32Array(count * 2)
  for (let i = 0; i < count; i++) {
    const start = polyIndices[i]
    const end = polyIndices[i + 1]
    const n = end - start
    let sx = 0, sy = 0
    for (let v = start; v < end; v++) {
      sx += positions[v * posSize]
      sy += positions[v * posSize + 1]
    }
    centroids[i * 2] = sx / n
    centroids[i * 2 + 1] = sy / n
  }
  return centroids
}

// Average of (width + height) / 2 across all per-feature bboxes. Used as a
// rough "typical cell size in world units" so the viewer can decide when a
// cell would be too small on screen to render its polygon outline.
function avgCellSizeFromHitIndex(hitIndex: PolygonHitIndex): number {
  const bb = hitIndex.bboxes
  const count = bb.length >> 2
  if (count === 0) return 0
  let sum = 0
  for (let i = 0; i < count; i++) {
    const w = bb[i * 4 + 2] - bb[i * 4]
    const h = bb[i * 4 + 3] - bb[i * 4 + 1]
    sum += (w + h) * 0.5
  }
  return sum / count
}

// Returns the index of the first feature whose polygon contains (px, py),
// or -1 if none. Even-odd ray casting per ring with XOR across rings handles
// outer-rings-with-holes correctly without us having to track ring nesting.
//
// The bbox / ringRanges arrays in `hitIndex` are keyed by binary polygon, but
// MultiPolygon features contribute multiple polygons that all share one feature
// index — and downstream lookups (`polygons.properties`, `nucleusToCellIdx`,
// `nucleusFeatures[i]`) are feature-indexed. So before returning we map the
// hit polygon back to its feature via `featureIds[polygonIndices[i]]`, which
// holds the source feature index for every vertex of that polygon.
export function hitTestPolygon(
  px: number,
  py: number,
  binary: BinaryFeatureCollection,
  hitIndex: PolygonHitIndex,
): number {
  const poly = binary.polygons
  if (!poly) return -1
  const positions = poly.positions.value as ArrayLike<number>
  const posSize = poly.positions.size
  const primIndices = poly.primitivePolygonIndices.value
  const polygonIndices = poly.polygonIndices.value
  const featureIds = poly.featureIds.value as ArrayLike<number>
  const { bboxes, ringRanges } = hitIndex
  const count = bboxes.length >> 2
  for (let i = 0; i < count; i++) {
    const b = i * 4
    if (px < bboxes[b] || px > bboxes[b + 2] || py < bboxes[b + 1] || py > bboxes[b + 3]) continue
    const rStart = ringRanges[i * 2]
    const rEnd = ringRanges[i * 2 + 1]
    let inside = false
    for (let r = rStart; r < rEnd; r++) {
      const ringStart = primIndices[r]
      const ringEnd = primIndices[r + 1]
      let ringInside = false
      let j = ringEnd - 1
      for (let v = ringStart; v < ringEnd; v++) {
        const xi = positions[v * posSize]
        const yi = positions[v * posSize + 1]
        const xj = positions[j * posSize]
        const yj = positions[j * posSize + 1]
        if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
          ringInside = !ringInside
        }
        j = v
      }
      if (ringInside) inside = !inside
    }
    if (inside) return featureIds[polygonIndices[i]]
  }
  return -1
}

export function buildGeoJsonSegmentation(
  data: FeatureCollection<Geometry, SegmentationProperties>,
  fileName: string,
  start = performance.now(),
): LoadedSegmentation {
  // Walk the cells once and split out nucleus features while remembering the
  // back-and-forth mapping. The mappings let the picked state survive a mode
  // switch — if you click a nucleus then switch to cell view, we can still
  // resolve which cell to highlight.
  const nucleusFeatures: SegmentationFeature[] = []
  const nucleusToCellIdxList: number[] = []
  const cellToNucleusIdxList = new Int32Array(data.features.length).fill(-1)
  for (let cellIdx = 0; cellIdx < data.features.length; cellIdx++) {
    const f = data.features[cellIdx]
    const nuc = (f as SegmentationFeatureWithNucleus).nucleusGeometry
    if (!nuc) continue
    cellToNucleusIdxList[cellIdx] = nucleusFeatures.length
    nucleusToCellIdxList.push(cellIdx)
    nucleusFeatures.push({
      type: 'Feature',
      geometry: nuc,
      properties: f.properties ?? {},
      id: f.id,
    })
  }

  const cellBinary = toBinary(data.features as SegmentationFeature[])
  const nucleusBinary = nucleusFeatures.length > 0 ? toBinary(nucleusFeatures) : null
  const cellHitIndex = buildHitIndex(cellBinary)
  const nucleusHitIndex = nucleusBinary ? buildHitIndex(nucleusBinary) : null
  const cellCentroids = buildCentroids(cellBinary)
  const nucleusCentroids = nucleusBinary ? buildCentroids(nucleusBinary) : null
  const avgCellSize = avgCellSizeFromHitIndex(cellHitIndex)

  return {
    data,
    cellBinary,
    cellHitIndex,
    nucleusBinary,
    nucleusHitIndex,
    nucleusFeatures: nucleusFeatures.length > 0 ? nucleusFeatures : null,
    nucleusToCellIdx:
      nucleusFeatures.length > 0 ? Uint32Array.from(nucleusToCellIdxList) : null,
    cellToNucleusIdx: nucleusFeatures.length > 0 ? cellToNucleusIdxList : null,
    cellCentroids,
    nucleusCentroids,
    avgCellSize,
    fileName,
    featureCount: data.features.length,
    nucleusCount: nucleusFeatures.length,
    loadTime: performance.now() - start,
  }
}

export async function loadGeoJsonSegmentation(
  source: SegmentationSource,
): Promise<LoadedSegmentation> {
  const start = performance.now()
  const { data, fileName } = await readGeoJsonFeatureCollection(source)
  return buildGeoJsonSegmentation(data, fileName, start)
}

// Per-feature color accessors return alpha=255; the layer-level `opacity` prop
// applies the user's transparency slider uniformly across all modes.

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

// Flattens the per-feature color accessor into a packed RGBA Uint8Array, so
// the low-zoom ScatterplotLayer can consume it as a binary attribute rather
// than calling a JS accessor for each of 50k+ features. Re-runs whenever the
// color mode or override map changes — O(N) and fast (<5ms for 50k cells).
//
// The buffer is indexed by binary polygon, not by feature, so it stays
// aligned with `cellCentroids` / `nucleusCentroids` (which `buildCentroids`
// also walks per binary polygon). For ordinary Polygon features the two map
// 1:1; for MultiPolygon features one feature contributes multiple binary
// polygons that all share the same feature color via `featureIds`.
export function buildSegmentationColorBuffer(
  features: SegmentationFeature[],
  binary: BinaryFeatureCollection,
  mode: SegmentationColorMode,
  singleColor: [number, number, number],
  classOverrides: Record<string, [number, number, number]>,
  featureToUniqueIndex: Uint32Array | null = null,
): Uint8Array {
  const poly = binary.polygons
  const count = poly ? poly.polygonIndices.value.length - 1 : 0
  const out = new Uint8Array(count * 4)
  if (!poly) return out
  const polygonIndices = poly.polygonIndices.value
  const featureIds = poly.featureIds.value as ArrayLike<number>
  const accessor = makeSegmentationColorAccessor(
    mode,
    singleColor,
    classOverrides,
    255,
    featureToUniqueIndex,
  )
  for (let p = 0; p < count; p++) {
    const featIdx = featureIds[polygonIndices[p]]
    const c = accessor(features[featIdx], { index: featIdx })
    out[p * 4] = c[0]
    out[p * 4 + 1] = c[1]
    out[p * 4 + 2] = c[2]
    out[p * 4 + 3] = c[3]
  }
  return out
}
