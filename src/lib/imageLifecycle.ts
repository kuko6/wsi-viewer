import type { BinaryFeatureCollection } from '@loaders.gl/schema'
import type { LoadedImage, LoadedSegmentation } from '../types'

const releasedLoaders = new WeakSet<any[]>()
const releasedSegmentations = new WeakSet<LoadedSegmentation>()

export function releaseLoadedImage(image: LoadedImage) {
  releaseLoaderArray(image.loader)
}

function callDisposer(
  owner: object,
  disposer: (() => void | Promise<void>) | undefined,
) {
  try {
    const result = disposer?.call(owner)
    if (result && typeof result.catch === 'function') {
      void result.catch(() => undefined)
    }
  } catch {
    // Best-effort cleanup of third-party loader internals.
  }
}

export function releaseLoaderArray(loader: any[]) {
  if (releasedLoaders.has(loader)) return
  releasedLoaders.add(loader)

  for (const source of loader) {
    const disposable = source as {
      abort?: () => void
      close?: () => void
      destroy?: () => void
      dispose?: () => void
    } | null
    if (!disposable) continue
    callDisposer(disposable, disposable.abort)
    callDisposer(disposable, disposable.close)
    callDisposer(disposable, disposable.destroy)
    callDisposer(disposable, disposable.dispose)
  }

  const disposableLoader = loader as typeof loader & {
    dispose?: () => void | Promise<void>
  }
  callDisposer(disposableLoader, disposableLoader.dispose)
  loader.length = 0
}

// deck.gl's GeoJsonLayer composes SolidPolygonLayer/PathLayer/PointLayer, each
// of which stashes tesselator output and packed attribute buffers in its
// internal state. On layer diff those should be finalized, but in practice the
// `state.polygonTesselator.attributes.*` Float32Arrays survive (we saw them
// dominating the heap snapshot retainer chain). Mutate the parsed
// FeatureCollection in place — swap the big typed-array values for zero-length
// arrays and truncate the features list — so even if a stray reference
// survives, it points at empty buffers instead of tens of MB of polygon data.
export function releaseSegmentation(seg: LoadedSegmentation) {
  if (releasedSegmentations.has(seg)) return
  releasedSegmentations.add(seg)

  if (Array.isArray(seg.data?.features)) {
    seg.data.features.length = 0
  }
  if (Array.isArray(seg.nucleusFeatures)) {
    seg.nucleusFeatures.length = 0
  }

  releaseBinaryFeatureCollection(seg.cellBinary)
  if (seg.nucleusBinary) releaseBinaryFeatureCollection(seg.nucleusBinary)

  // Hit-test indices and centroid buffers — we can't resize typed arrays, but
  // we can drop our reference so V8 collects the backing store. These fields
  // are non-null per the type, so cast through `unknown` to assign empty
  // typed arrays of the same kind.
  const mut = seg as unknown as {
    cellCentroids: Float32Array
    nucleusCentroids: Float32Array | null
    cellHitIndex: { bboxes: Float32Array; ringRanges: Uint32Array }
    nucleusHitIndex: { bboxes: Float32Array; ringRanges: Uint32Array } | null
    nucleusToCellIdx: Uint32Array | null
    cellToNucleusIdx: Int32Array | null
  }
  mut.cellCentroids = new Float32Array(0)
  if (mut.nucleusCentroids) mut.nucleusCentroids = new Float32Array(0)
  mut.cellHitIndex = { bboxes: new Float32Array(0), ringRanges: new Uint32Array(0) }
  if (mut.nucleusHitIndex) mut.nucleusHitIndex = { bboxes: new Float32Array(0), ringRanges: new Uint32Array(0) }
  if (mut.nucleusToCellIdx) mut.nucleusToCellIdx = new Uint32Array(0)
  if (mut.cellToNucleusIdx) mut.cellToNucleusIdx = new Int32Array(0)
}

function releaseBinaryFeatureCollection(bfc: BinaryFeatureCollection) {
  // BinaryFeatureCollection has shape { polygons?, lines?, points? }, each
  // with `positions.value` (Float32Array), polygon indices (Uint32Array), and
  // numericProps map. We swap each typed-array value for a zero-length one of
  // the same kind. Same trick as above — references that linger see empty.
  const empty32 = new Float32Array(0)
  const emptyU32 = new Uint32Array(0)
  const empty16 = new Uint16Array(0)
  type AnyBinary = {
    positions?: { value: ArrayBufferView; size?: number }
    polygonIndices?: { value: ArrayBufferView }
    primitivePolygonIndices?: { value: ArrayBufferView }
    properties?: unknown[]
    numericProps?: Record<string, { value: ArrayBufferView }>
    featureIds?: { value: ArrayBufferView }
    globalFeatureIds?: { value: ArrayBufferView }
  }
  const swap = (geom: AnyBinary | undefined) => {
    if (!geom) return
    if (geom.positions) geom.positions.value = empty32
    if (geom.polygonIndices) geom.polygonIndices.value = emptyU32
    if (geom.primitivePolygonIndices) geom.primitivePolygonIndices.value = emptyU32
    if (geom.featureIds) geom.featureIds.value = empty16
    if (geom.globalFeatureIds) geom.globalFeatureIds.value = empty16
    if (Array.isArray(geom.properties)) geom.properties.length = 0
    if (geom.numericProps) geom.numericProps = {}
  }
  swap((bfc as unknown as { polygons?: AnyBinary }).polygons)
  swap((bfc as unknown as { lines?: AnyBinary }).lines)
  swap((bfc as unknown as { points?: AnyBinary }).points)
}
