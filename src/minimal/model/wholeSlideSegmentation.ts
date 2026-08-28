import type { SmartSegmentationInstance } from '../../lib/smartSegmentationExecution'
import {
  WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
  type AnnotationPoint,
  type ImageAnnotation,
} from '../../types'
import type { ImageSession } from './imageSession'

const MAX_INSTANCES_PER_CHUNK = 8192

export type WholeSlideSegmentationChunk = {
  id: string
  instanceCount: number
  positions: Float32Array
  pathIndices: Uint32Array
  centroids: Float32Array
  bboxes: Float32Array
  ordinals: Uint32Array
  averageSize: number
}

export type WholeSlideSegmentationState = {
  chunks: readonly WholeSlideSegmentationChunk[]
  instanceCount: number
  visible: boolean
}

export type WholeSlideSegmentationStore = {
  getSnapshot: () => WholeSlideSegmentationState
  subscribe: (listener: () => void) => () => void
  reset: () => void
  append: (instances: SmartSegmentationInstance[]) => void
  finish: () => void
  setVisible: (visible: boolean) => void
  materializeInstance: (
    chunkId: string,
    instanceIndex: number,
  ) => WholeSlideMaterializedNucleus | null
  annotationsForExport: () => ImageAnnotation[]
}

type ChunkBuilder = {
  positions: number[]
  pathIndices: number[]
  centroids: number[]
  bboxes: number[]
  ordinals: number[]
  instanceCount: number
  totalSize: number
}

function newBuilder(): ChunkBuilder {
  return {
    positions: [],
    pathIndices: [0],
    centroids: [],
    bboxes: [],
    ordinals: [],
    instanceCount: 0,
    totalSize: 0,
  }
}

function finitePolygon(points: AnnotationPoint[]): AnnotationPoint[] | null {
  if (
    points.length < 3 ||
    points.some(
      ([x, y]) => !Number.isFinite(x) || !Number.isFinite(y),
    )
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
  builder: ChunkBuilder,
  points: AnnotationPoint[],
  ordinal: number,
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
  for (const [x, y] of closed) {
    builder.positions.push(x, y)
  }
  builder.pathIndices.push(builder.positions.length / 2)
  builder.centroids.push(sumX / points.length, sumY / points.length)
  builder.bboxes.push(minX, minY, maxX, maxY)
  builder.ordinals.push(ordinal)
  builder.totalSize += Math.max(maxX - minX, maxY - minY)
  builder.instanceCount += 1
}

function finishChunk(builder: ChunkBuilder): WholeSlideSegmentationChunk | null {
  if (builder.instanceCount === 0) return null
  return {
    id: crypto.randomUUID(),
    instanceCount: builder.instanceCount,
    positions: new Float32Array(builder.positions),
    pathIndices: new Uint32Array(builder.pathIndices),
    centroids: new Float32Array(builder.centroids),
    bboxes: new Float32Array(builder.bboxes),
    ordinals: new Uint32Array(builder.ordinals),
    averageSize: builder.totalSize / builder.instanceCount,
  }
}

function instancePoints(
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

function rebuildChunkWithout(
  chunk: WholeSlideSegmentationChunk,
  removedIndex: number,
): WholeSlideSegmentationChunk | null {
  const replacement = newBuilder()
  for (let index = 0; index < chunk.instanceCount; index++) {
    if (index === removedIndex) continue
    const points = instancePoints(chunk, index)
    if (points) appendPolygon(replacement, points, chunk.ordinals[index])
  }
  const rebuilt = finishChunk(replacement)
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

export type WholeSlideNucleusHit = {
  chunkId: string
  instanceIndex: number
}

export type WholeSlideMaterializedNucleus = SmartSegmentationInstance & {
  id: string
  name: string
  ordinal: number
}

export function hitTestWholeSlideNucleus(
  chunks: readonly WholeSlideSegmentationChunk[],
  x: number,
  y: number,
): WholeSlideNucleusHit | null {
  for (let chunkIndex = chunks.length - 1; chunkIndex >= 0; chunkIndex--) {
    const chunk = chunks[chunkIndex]
    for (
      let instanceIndex = chunk.instanceCount - 1;
      instanceIndex >= 0;
      instanceIndex--
    ) {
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

function createWholeSlideSegmentationStore(): WholeSlideSegmentationStore {
  let state: WholeSlideSegmentationState = {
    chunks: [],
    instanceCount: 0,
    visible: true,
  }
  let builder = newBuilder()
  let runId = crypto.randomUUID()
  let nextOrdinal = 0
  const listeners = new Set<() => void>()
  const emit = () => listeners.forEach((listener) => listener())

  const flushBuilder = (
    chunks: readonly WholeSlideSegmentationChunk[],
  ): readonly WholeSlideSegmentationChunk[] => {
    const chunk = finishChunk(builder)
    builder = newBuilder()
    return chunk ? [...chunks, chunk] : chunks
  }

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    reset: () => {
      builder = newBuilder()
      runId = crypto.randomUUID()
      nextOrdinal = 0
      state = { chunks: [], instanceCount: 0, visible: true }
      emit()
    },
    append: (instances) => {
      let chunks = state.chunks
      let added = 0
      for (const instance of instances) {
        const points = finitePolygon(instance.points)
        if (!points) continue
        if (builder.instanceCount >= MAX_INSTANCES_PER_CHUNK) {
          chunks = flushBuilder(chunks)
        }
        appendPolygon(builder, points, nextOrdinal)
        nextOrdinal += 1
        added += 1
      }
      if (added === 0) return
      state = {
        chunks,
        instanceCount: state.instanceCount + added,
        visible: state.visible,
      }
      emit()
    },
    finish: () => {
      const chunks = flushBuilder(state.chunks)
      if (chunks === state.chunks) return
      state = { ...state, chunks }
      emit()
    },
    setVisible: (visible) => {
      if (state.visible === visible) return
      state = { ...state, visible }
      emit()
    },
    materializeInstance: (chunkId, instanceIndex) => {
      const chunkIndex = state.chunks.findIndex(
        (chunk) => chunk.id === chunkId,
      )
      const chunk = state.chunks[chunkIndex]
      if (!chunk) return null
      const points = instancePoints(chunk, instanceIndex)
      if (!points) return null
      const ordinal = chunk.ordinals[instanceIndex]
      const replacement = rebuildChunkWithout(chunk, instanceIndex)
      const chunks = [...state.chunks]
      if (replacement) chunks[chunkIndex] = replacement
      else chunks.splice(chunkIndex, 1)
      state = {
        chunks,
        instanceCount: Math.max(0, state.instanceCount - 1),
        visible: state.visible,
      }
      emit()
      return {
        id: `${WHOLE_SLIDE_NUCLEI_COLLECTION_ID}:${runId}:${ordinal}`,
        name: `Nucleus ${ordinal + 1}`,
        ordinal,
        points,
        score: 1,
      }
    },
    annotationsForExport: () => {
      const annotations: ImageAnnotation[] = []
      for (const chunk of state.chunks) {
        for (let index = 0; index < chunk.instanceCount; index++) {
          const points = instancePoints(chunk, index)
          if (!points) continue
          const ordinal = chunk.ordinals[index]
          annotations.push({
            id: `${WHOLE_SLIDE_NUCLEI_COLLECTION_ID}:${runId}:${ordinal}`,
            name: `Nucleus ${ordinal + 1}`,
            collectionId: WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
            tool: 'polygon',
            points,
            color: [142, 226, 250],
            createdAt: 0,
            quantification: { status: 'pending', visibleChannels: [] },
          })
        }
      }
      return annotations
    },
  }
}

const stores = new WeakMap<ImageSession, WholeSlideSegmentationStore>()
const EMPTY_STATE: WholeSlideSegmentationState = {
  chunks: [],
  instanceCount: 0,
  visible: true,
}
const EMPTY_STORE: WholeSlideSegmentationStore = {
  getSnapshot: () => EMPTY_STATE,
  subscribe: () => () => undefined,
  reset: () => undefined,
  append: () => undefined,
  finish: () => undefined,
  setVisible: () => undefined,
  materializeInstance: () => null,
  annotationsForExport: () => [],
}

export function wholeSlideSegmentationFor(
  session: ImageSession | null,
): WholeSlideSegmentationStore {
  if (!session) return EMPTY_STORE
  const existing = stores.get(session)
  if (existing) return existing
  const store = createWholeSlideSegmentationStore()
  stores.set(session, store)
  return store
}
