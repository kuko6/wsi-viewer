import type {
  SmartSegmentationInstance,
} from '../../lib/smartSegmentationExecution'
import type { AnnotationPoint } from '../../types'

export const WHOLE_SLIDE_CHUNK_CAPACITY = 8192
const SPATIAL_INDEX_TARGET_INSTANCES_PER_CELL = 8
const SPATIAL_INDEX_MAX_AXIS = 64

export type WholeSlideSpatialIndex = {
  minX: number
  minY: number
  maxX: number
  maxY: number
  columns: number
  rows: number
  cellOffsets: Uint32Array
  instanceIndices: Uint32Array
}

export type WholeSlideSegmentationChunk = {
  id: string
  instanceCount: number
  positions: Float32Array
  pathIndices: Uint32Array
  centroids: Float32Array
  bboxes: Float32Array
  ordinals: Uint32Array
  scores: Float32Array
  averageSize: number
  spatialIndex: WholeSlideSpatialIndex
}

export type WholeSlideChunkBuilder = {
  positions: number[]
  pathIndices: number[]
  centroids: number[]
  bboxes: number[]
  ordinals: number[]
  scores: number[]
  instanceCount: number
  totalSize: number
}

export function createWholeSlideChunkBuilder(): WholeSlideChunkBuilder {
  return {
    positions: [],
    pathIndices: [0],
    centroids: [],
    bboxes: [],
    ordinals: [],
    scores: [],
    instanceCount: 0,
    totalSize: 0,
  }
}

function finitePolygon(points: AnnotationPoint[]): AnnotationPoint[] | null {
  if (
    points.length < 3 ||
    points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))
  ) {
    return null
  }
  return points
}

function closePolygon(points: AnnotationPoint[]): AnnotationPoint[] {
  const first = points[0]
  const last = points[points.length - 1]
  return first[0] === last[0] && first[1] === last[1]
    ? points
    : [...points, first]
}

function appendPolygon(
  builder: WholeSlideChunkBuilder,
  points: AnnotationPoint[],
  ordinal: number,
  score: number,
) {
  const closed = closePolygon(points)
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let sumX = 0
  let sumY = 0
  for (const [x, y] of points) {
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
    sumX += x
    sumY += y
  }
  for (const [x, y] of closed) builder.positions.push(x, y)
  builder.pathIndices.push(builder.positions.length / 2)
  builder.centroids.push(sumX / points.length, sumY / points.length)
  builder.bboxes.push(minX, minY, maxX, maxY)
  builder.ordinals.push(ordinal)
  builder.scores.push(Number.isFinite(score) ? score : 0)
  builder.totalSize += Math.max(maxX - minX, maxY - minY)
  builder.instanceCount += 1
}

export function appendWholeSlideInstance(
  builder: WholeSlideChunkBuilder,
  instance: SmartSegmentationInstance,
  ordinal: number,
): boolean {
  const points = finitePolygon(instance.points)
  if (!points) return false
  appendPolygon(builder, points, ordinal, instance.score)
  return true
}

export function isWholeSlideInstanceUsable(
  instance: SmartSegmentationInstance,
): boolean {
  return finitePolygon(instance.points) !== null
}

function clampInteger(value: number, minimum: number, maximum: number) {
  return Math.max(minimum, Math.min(maximum, Math.trunc(value)))
}

function buildSpatialIndex(
  bboxes: Float32Array,
  instanceCount: number,
): WholeSlideSpatialIndex {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (let index = 0; index < instanceCount; index++) {
    const offset = index * 4
    minX = Math.min(minX, bboxes[offset])
    minY = Math.min(minY, bboxes[offset + 1])
    maxX = Math.max(maxX, bboxes[offset + 2])
    maxY = Math.max(maxY, bboxes[offset + 3])
  }

  const width = Math.max(1, maxX - minX)
  const height = Math.max(1, maxY - minY)
  const targetCells = Math.max(
    1,
    Math.ceil(instanceCount / SPATIAL_INDEX_TARGET_INSTANCES_PER_CELL),
  )
  const columns = clampInteger(
    Math.round(Math.sqrt(targetCells * (width / height))),
    1,
    SPATIAL_INDEX_MAX_AXIS,
  )
  const rows = clampInteger(
    Math.ceil(targetCells / columns),
    1,
    SPATIAL_INDEX_MAX_AXIS,
  )
  const buckets = Array.from(
    { length: columns * rows },
    () => [] as number[],
  )
  const cellX = (value: number) =>
    clampInteger(((value - minX) / width) * columns, 0, columns - 1)
  const cellY = (value: number) =>
    clampInteger(((value - minY) / height) * rows, 0, rows - 1)

  for (let index = 0; index < instanceCount; index++) {
    const offset = index * 4
    const firstColumn = cellX(bboxes[offset])
    const firstRow = cellY(bboxes[offset + 1])
    const lastColumn = cellX(bboxes[offset + 2])
    const lastRow = cellY(bboxes[offset + 3])
    for (let row = firstRow; row <= lastRow; row++) {
      for (let column = firstColumn; column <= lastColumn; column++) {
        buckets[row * columns + column].push(index)
      }
    }
  }

  const cellOffsets = new Uint32Array(buckets.length + 1)
  let membershipCount = 0
  for (let index = 0; index < buckets.length; index++) {
    cellOffsets[index] = membershipCount
    membershipCount += buckets[index].length
  }
  cellOffsets[buckets.length] = membershipCount
  const instanceIndices = new Uint32Array(membershipCount)
  let target = 0
  for (const bucket of buckets) {
    for (const instanceIndex of bucket) {
      instanceIndices[target++] = instanceIndex
    }
  }

  return {
    minX,
    minY,
    maxX,
    maxY,
    columns,
    rows,
    cellOffsets,
    instanceIndices,
  }
}

export function finishWholeSlideChunk(
  builder: WholeSlideChunkBuilder,
): WholeSlideSegmentationChunk | null {
  if (builder.instanceCount === 0) return null
  const bboxes = new Float32Array(builder.bboxes)
  return {
    id: crypto.randomUUID(),
    instanceCount: builder.instanceCount,
    positions: new Float32Array(builder.positions),
    pathIndices: new Uint32Array(builder.pathIndices),
    centroids: new Float32Array(builder.centroids),
    bboxes,
    ordinals: new Uint32Array(builder.ordinals),
    scores: new Float32Array(builder.scores),
    averageSize: builder.totalSize / builder.instanceCount,
    spatialIndex: buildSpatialIndex(bboxes, builder.instanceCount),
  }
}

export function wholeSlideInstancePoints(
  chunk: WholeSlideSegmentationChunk,
  instanceIndex: number,
): AnnotationPoint[] | null {
  if (instanceIndex < 0 || instanceIndex >= chunk.instanceCount) return null
  const start = chunk.pathIndices[instanceIndex]
  const end = chunk.pathIndices[instanceIndex + 1]
  if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < 3) {
    return null
  }
  const points: AnnotationPoint[] = []
  for (let vertex = start; vertex < end; vertex++) {
    points.push([
      chunk.positions[vertex * 2],
      chunk.positions[vertex * 2 + 1],
    ])
  }
  const first = points[0]
  const last = points[points.length - 1]
  if (first[0] === last[0] && first[1] === last[1]) points.pop()
  return points.length >= 3 ? points : null
}

export function rebuildWholeSlideChunkWithout(
  chunk: WholeSlideSegmentationChunk,
  removedIndex: number,
): WholeSlideSegmentationChunk | null {
  const replacement = createWholeSlideChunkBuilder()
  for (let index = 0; index < chunk.instanceCount; index++) {
    if (index === removedIndex) continue
    const points = wholeSlideInstancePoints(chunk, index)
    if (points) {
      appendPolygon(
        replacement,
        points,
        chunk.ordinals[index],
        chunk.scores[index],
      )
    }
  }
  const rebuilt = finishWholeSlideChunk(replacement)
  return rebuilt ? { ...rebuilt, id: chunk.id } : null
}

function pointInInstance(
  x: number,
  y: number,
  chunk: WholeSlideSegmentationChunk,
  instanceIndex: number,
): boolean {
  const start = chunk.pathIndices[instanceIndex]
  const end = chunk.pathIndices[instanceIndex + 1]
  let inside = false
  let previous = end - 1
  for (let vertex = start; vertex < end; vertex++) {
    const xi = chunk.positions[vertex * 2]
    const yi = chunk.positions[vertex * 2 + 1]
    const xj = chunk.positions[previous * 2]
    const yj = chunk.positions[previous * 2 + 1]
    if (
      (yi > y) !== (yj > y) &&
      x < ((xj - xi) * (y - yi)) / (yj - yi) + xi
    ) {
      inside = !inside
    }
    previous = vertex
  }
  return inside
}

function indexedCandidates(
  chunk: WholeSlideSegmentationChunk,
  x: number,
  y: number,
): Uint32Array | null {
  const index = chunk.spatialIndex
  if (x < index.minX || y < index.minY || x > index.maxX || y > index.maxY) {
    return null
  }
  const width = Math.max(1, index.maxX - index.minX)
  const height = Math.max(1, index.maxY - index.minY)
  const column = clampInteger(
    ((x - index.minX) / width) * index.columns,
    0,
    index.columns - 1,
  )
  const row = clampInteger(
    ((y - index.minY) / height) * index.rows,
    0,
    index.rows - 1,
  )
  const cell = row * index.columns + column
  return index.instanceIndices.subarray(
    index.cellOffsets[cell],
    index.cellOffsets[cell + 1],
  )
}

export type WholeSlideNucleusHit = {
  chunkId: string
  instanceIndex: number
}

export function hitTestWholeSlideNucleus(
  chunks: readonly WholeSlideSegmentationChunk[],
  x: number,
  y: number,
): WholeSlideNucleusHit | null {
  for (let chunkIndex = chunks.length - 1; chunkIndex >= 0; chunkIndex--) {
    const chunk = chunks[chunkIndex]
    const candidates = indexedCandidates(chunk, x, y)
    if (!candidates) continue
    for (let index = candidates.length - 1; index >= 0; index--) {
      const instanceIndex = candidates[index]
      const bbox = instanceIndex * 4
      if (
        x < chunk.bboxes[bbox] ||
        y < chunk.bboxes[bbox + 1] ||
        x > chunk.bboxes[bbox + 2] ||
        y > chunk.bboxes[bbox + 3]
      ) {
        continue
      }
      if (pointInInstance(x, y, chunk, instanceIndex)) {
        return { chunkId: chunk.id, instanceIndex }
      }
    }
  }
  return null
}
