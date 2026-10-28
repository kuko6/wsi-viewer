import type {
  SmartSegmentationInstance,
  WholeSlideNucleusSegmentationPlan,
} from '../../lib/smartSegmentationExecution'
import type { Feature, Geometry } from 'geojson'
import { annotationsFromGeoJson } from '../../lib/annotationExport'
import {
  WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
  type ImageAnnotation,
  type SegmentationProperties,
  type SmartSegmentationProvenance,
} from '../../types'
import type { ImageSession } from './imageSession'
import {
  appendWholeSlideInstance,
  createWholeSlideChunkBuilder,
  finishWholeSlideChunk,
  isWholeSlideInstanceUsable,
  rebuildWholeSlideChunkWithout,
  wholeSlideInstancePoints,
  WHOLE_SLIDE_CHUNK_CAPACITY,
  type WholeSlideChunkBuilder,
  type WholeSlideSegmentationChunk,
} from './wholeSlideSegmentationChunk'

export {
  hitTestWholeSlideNucleus,
  type WholeSlideNucleusHit,
} from './wholeSlideSegmentationChunk'
export type {
  WholeSlideSegmentationChunk,
  WholeSlideSpatialIndex,
} from './wholeSlideSegmentationChunk'

export type WholeSlideSegmentationRunState = {
  status: 'idle' | 'running' | 'stopping'
  progress: number | null
  message: string | null
  error: string | null
}

export type WholeSlideSegmentationState = {
  chunks: readonly WholeSlideSegmentationChunk[]
  instanceCount: number
  visible: boolean
  provenance: SmartSegmentationProvenance | null
  run: WholeSlideSegmentationRunState
}

export type WholeSlideSegmentationRunHandle = {
  id: string
  signal: AbortSignal
}

type WholeSlideRunOutcome = {
  message: string | null
  error: string | null
  provenance?: SmartSegmentationProvenance
}

export type WholeSlideSegmentationStore = {
  getSnapshot: () => WholeSlideSegmentationState
  subscribe: (listener: () => void) => () => void
  beginRun: (
    plan: WholeSlideNucleusSegmentationPlan,
  ) => WholeSlideSegmentationRunHandle | null
  appendRun: (
    runId: string,
    instances: SmartSegmentationInstance[],
    provenance: SmartSegmentationProvenance,
  ) => void
  updateRun: (
    runId: string,
    progress: number | null,
    message: string,
  ) => void
  endRun: (runId: string, outcome: WholeSlideRunOutcome) => void
  cancelRun: () => void
  clear: () => boolean
  setVisible: (visible: boolean) => void
  materializeInstance: (
    chunkId: string,
    instanceIndex: number,
    expectedOrdinal?: number,
  ) => WholeSlideMaterializedNucleus | null
  exportAnnotations: () => Iterable<ImageAnnotation>
  importAnnotations: (features: Feature<Geometry, SegmentationProperties>[]) => number
}

type ActiveRun = {
  id: string
  controller: AbortController
  plan: WholeSlideNucleusSegmentationPlan
}

const IDLE_RUN: WholeSlideSegmentationRunState = {
  status: 'idle',
  progress: null,
  message: null,
  error: null,
}

export type WholeSlideMaterializedNucleus = SmartSegmentationInstance & {
  id: string
  name: string
  ordinal: number
  provenance?: SmartSegmentationProvenance
}

function wholeSlideProvenance(
  provenance: SmartSegmentationProvenance,
  plan: WholeSlideNucleusSegmentationPlan,
): SmartSegmentationProvenance {
  return {
    ...provenance,
    mode: 'nucleus',
    prompt: 'box',
    box: { minX: 0, minY: 0, maxX: plan.width, maxY: plan.height },
  }
}

function createWholeSlideSegmentationStore(): WholeSlideSegmentationStore {
  let state: WholeSlideSegmentationState = {
    chunks: [],
    instanceCount: 0,
    visible: true,
    provenance: null,
    run: IDLE_RUN,
  }
  let builder: WholeSlideChunkBuilder = createWholeSlideChunkBuilder()
  let collectionRunId: string = crypto.randomUUID()
  let nextOrdinal = 0
  let activeRun: ActiveRun | null = null
  const listeners = new Set<() => void>()
  const emit = () => listeners.forEach((listener) => listener())

  const flushBuilder = (
    chunks: readonly WholeSlideSegmentationChunk[],
  ): readonly WholeSlideSegmentationChunk[] => {
    const chunk = finishWholeSlideChunk(builder)
    builder = createWholeSlideChunkBuilder()
    return chunk ? [...chunks, chunk] : chunks
  }

  const resetCollection = () => {
    builder = createWholeSlideChunkBuilder()
    collectionRunId = crypto.randomUUID()
    nextOrdinal = 0
  }

  const isCurrentRun = (runId: string) => activeRun?.id === runId

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    beginRun: (plan) => {
      if (activeRun) return null
      const id = crypto.randomUUID()
      const controller = new AbortController()
      activeRun = { id, controller, plan }
      resetCollection()
      collectionRunId = id
      state = {
        chunks: [],
        instanceCount: 0,
        visible: true,
        provenance: null,
        run: {
          status: 'running',
          progress: 0,
          message:
            `Preparing ${plan.totalFields.toLocaleString()} whole-slide fields...`,
          error: null,
        },
      }
      emit()
      return { id, signal: controller.signal }
    },
    appendRun: (runId, instances, provenance) => {
      const run = activeRun
      if (!run || run.id !== runId || run.controller.signal.aborted) return
      let chunks = state.chunks
      let added = 0
      for (const instance of instances) {
        if (!isWholeSlideInstanceUsable(instance)) continue
        if (builder.instanceCount >= WHOLE_SLIDE_CHUNK_CAPACITY) {
          chunks = flushBuilder(chunks)
        }
        if (!appendWholeSlideInstance(builder, instance, nextOrdinal)) continue
        nextOrdinal += 1
        added += 1
      }
      const collectionProvenance = wholeSlideProvenance(
        provenance,
        run.plan,
      )
      if (added === 0 && state.provenance) return
      state = {
        ...state,
        chunks,
        instanceCount: state.instanceCount + added,
        provenance: state.provenance ?? collectionProvenance,
      }
      emit()
    },
    updateRun: (runId, progress, message) => {
      if (!isCurrentRun(runId)) return
      const boundedProgress =
        progress === null ? null : Math.max(0, Math.min(1, progress))
      // Crop/model status can fire repeatedly within one field. Progress is
      // the stable field boundary used by the UI, so ignore message-only
      // changes instead of redrawing every mirror several times per tile.
      if (state.run.progress === boundedProgress) return
      state = {
        ...state,
        run: { ...state.run, progress: boundedProgress, message },
      }
      emit()
    },
    endRun: (runId, outcome) => {
      if (!isCurrentRun(runId)) return
      const run = activeRun
      activeRun = null
      const chunks = flushBuilder(state.chunks)
      state = {
        ...state,
        chunks,
        provenance:
          outcome.provenance && run
            ? wholeSlideProvenance(outcome.provenance, run.plan)
            : state.provenance,
        run: {
          status: 'idle',
          progress: null,
          message: outcome.message,
          error: outcome.error,
        },
      }
      emit()
    },
    cancelRun: () => {
      if (!activeRun || activeRun.controller.signal.aborted) return
      activeRun.controller.abort()
      state = {
        ...state,
        run: {
          ...state.run,
          status: 'stopping',
          message: 'Stopping after the current field...',
        },
      }
      emit()
    },
    clear: () => {
      if (activeRun) return false
      resetCollection()
      state = {
        chunks: [],
        instanceCount: 0,
        visible: true,
        provenance: null,
        run: {
          ...IDLE_RUN,
          message: 'Whole-slide segmentation cleared',
        },
      }
      emit()
      return true
    },
    setVisible: (visible) => {
      if (state.visible === visible) return
      state = { ...state, visible }
      emit()
    },
    materializeInstance: (chunkId, instanceIndex, expectedOrdinal) => {
      if (activeRun) return null
      const chunkIndex = state.chunks.findIndex((chunk) => chunk.id === chunkId)
      const chunk = state.chunks[chunkIndex]
      if (!chunk) return null
      if (expectedOrdinal !== undefined && chunk.ordinals[instanceIndex] !== expectedOrdinal) {
        return null
      }
      const points = wholeSlideInstancePoints(chunk, instanceIndex)
      if (!points) return null
      const ordinal = chunk.ordinals[instanceIndex]
      const score = chunk.scores[instanceIndex]
      const replacement = rebuildWholeSlideChunkWithout(chunk, instanceIndex)
      const chunks = [...state.chunks]
      if (replacement) chunks[chunkIndex] = replacement
      else chunks.splice(chunkIndex, 1)
      state = {
        ...state,
        chunks,
        instanceCount: Math.max(0, state.instanceCount - 1),
      }
      emit()
      return {
        id: `${WHOLE_SLIDE_NUCLEI_COLLECTION_ID}:${collectionRunId}:${ordinal}`,
        name: `Nucleus ${ordinal + 1}`,
        ordinal,
        points,
        score,
        provenance: state.provenance
          ? { ...state.provenance, score }
          : undefined,
      }
    },
    importAnnotations: (features) => {
      if (activeRun) {
        throw new Error('Wait for segmentation to finish before importing')
      }
      if (features.length === 0) return 0
      const importedRunId = String(features[0].id ?? '').match(
        /^whole-slide-nuclei:([^:]+):\d+$/,
      )?.[1]
      if (!importedRunId) throw new Error('Invalid whole-image nuclei export')
      const chunks: WholeSlideSegmentationChunk[] = []
      let nextBuilder = createWholeSlideChunkBuilder()
      let maximumOrdinal = -1
      let provenance: SmartSegmentationProvenance | null = null
      const seenOrdinals = new Set<number>()
      for (const feature of features) {
        const match = String(feature.id ?? '').match(
          /^whole-slide-nuclei:([^:]+):(\d+)$/,
        )
        const ordinal = match ? Number(match[2]) : NaN
        if (
          !match ||
          match[1] !== importedRunId ||
          !Number.isSafeInteger(ordinal) ||
          ordinal > 0xffffffff ||
          seenOrdinals.has(ordinal) ||
          feature.geometry?.type !== 'Polygon'
        ) {
          throw new Error('Whole-image nuclei have inconsistent IDs')
        }
        seenOrdinals.add(ordinal)
        const annotation = annotationsFromGeoJson([feature])[0]
        if (
          !annotation ||
          !appendWholeSlideInstance(
            nextBuilder,
            {
              points: annotation.points,
              score: annotation.smartSegmentation?.score ?? 0,
            },
            ordinal,
          )
        ) {
          throw new Error('Whole-image nuclei contain an invalid polygon')
        }
        maximumOrdinal = Math.max(maximumOrdinal, ordinal)
        provenance ??= annotation.smartSegmentation ?? null
        if (nextBuilder.instanceCount === WHOLE_SLIDE_CHUNK_CAPACITY) {
          const chunk = finishWholeSlideChunk(nextBuilder)
          if (chunk) chunks.push(chunk)
          nextBuilder = createWholeSlideChunkBuilder()
        }
      }
      const finalChunk = finishWholeSlideChunk(nextBuilder)
      if (finalChunk) chunks.push(finalChunk)
      resetCollection()
      collectionRunId = importedRunId
      nextOrdinal = maximumOrdinal + 1
      state = {
        chunks,
        instanceCount: features.length,
        visible: true,
        provenance,
        run: IDLE_RUN,
      }
      emit()
      return features.length
    },
    exportAnnotations: () => {
      if (activeRun) {
        throw new Error(
          'Wait for whole-slide segmentation to finish before exporting',
        )
      }
      const chunks = state.chunks
      const runId = collectionRunId
      const provenance = state.provenance
      return {
        *[Symbol.iterator](): Iterator<ImageAnnotation> {
          for (const chunk of chunks) {
            for (let index = 0; index < chunk.instanceCount; index++) {
              const points = wholeSlideInstancePoints(chunk, index)
              if (!points) continue
              const ordinal = chunk.ordinals[index]
              const score = chunk.scores[index]
              yield {
                id: `${WHOLE_SLIDE_NUCLEI_COLLECTION_ID}:${runId}:${ordinal}`,
                name: `Nucleus ${ordinal + 1}`,
                collectionId: WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
                tool: 'polygon',
                points,
                color: [142, 226, 250],
                createdAt: 0,
                quantification: { status: 'pending', visibleChannels: [] },
                smartSegmentation: provenance
                  ? { ...provenance, score }
                  : undefined,
              }
            }
          }
        },
      }
    },
  }
}

const stores = new WeakMap<ImageSession, WholeSlideSegmentationStore>()
const EMPTY_STATE: WholeSlideSegmentationState = {
  chunks: [],
  instanceCount: 0,
  visible: true,
  provenance: null,
  run: IDLE_RUN,
}
const EMPTY_STORE: WholeSlideSegmentationStore = {
  getSnapshot: () => EMPTY_STATE,
  subscribe: () => () => undefined,
  beginRun: () => null,
  appendRun: () => undefined,
  updateRun: () => undefined,
  endRun: () => undefined,
  cancelRun: () => undefined,
  clear: () => false,
  setVisible: () => undefined,
  materializeInstance: () => null,
  exportAnnotations: () => [],
  importAnnotations: () => 0,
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
