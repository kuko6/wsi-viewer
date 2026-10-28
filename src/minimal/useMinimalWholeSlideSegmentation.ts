import { useCallback, useMemo, useSyncExternalStore } from 'react'
import {
  planWholeSlideNucleusSegmentation,
  type WholeSlideNucleusSegmentationPlan,
} from '../lib/smartSegmentationExecution'
import type { ImageAnnotation } from '../types'
import type { Feature, Geometry } from 'geojson'
import type { SegmentationProperties } from '../types'
import type { ImageSession } from './model/imageSession'
import {
  cancelWholeSlideSegmentation,
  clearWholeSlideSegmentation,
  runWholeSlideSegmentation,
} from './model/wholeSlideSegmentationController'
import {
  wholeSlideSegmentationFor,
  type WholeSlideMaterializedNucleus,
  type WholeSlideSegmentationChunk,
} from './model/wholeSlideSegmentation'

export type MinimalWholeSlideSegmentationController = {
  chunks: readonly WholeSlideSegmentationChunk[]
  instanceCount: number
  visible: boolean
  status: 'idle' | 'running' | 'stopping'
  running: boolean
  progress: number | null
  message: string | null
  error: string | null
  plan: WholeSlideNucleusSegmentationPlan | null
  planError: string | null
  run: (channelIndex: number, modelId: string) => Promise<boolean>
  cancel: () => void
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

export function useMinimalWholeSlideSegmentation(
  session: ImageSession | null,
): MinimalWholeSlideSegmentationController {
  const store = useMemo(() => wholeSlideSegmentationFor(session), [session])
  const state = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  )
  const planning = useMemo(() => {
    if (!session) return { plan: null, error: null }
    try {
      return {
        plan: planWholeSlideNucleusSegmentation(
          session.loader,
          session.metadata,
        ),
        error: null,
      }
    } catch (error) {
      return {
        plan: null,
        error:
          error instanceof Error
            ? error.message
            : 'Could not plan whole-slide segmentation',
      }
    }
  }, [session])
  const run = useCallback(
    (channelIndex: number, modelId: string) => {
      if (!session || !planning.plan) return Promise.resolve(false)
      return runWholeSlideSegmentation(session, {
        plan: planning.plan,
        channelIndex,
        modelId,
      })
    },
    [planning.plan, session],
  )
  const cancel = useCallback(
    () => cancelWholeSlideSegmentation(session),
    [session],
  )
  const clear = useCallback(
    () => clearWholeSlideSegmentation(session),
    [session],
  )
  const setVisible = useCallback(
    (visible: boolean) => store.setVisible(visible),
    [store],
  )
  const materializeInstance = useCallback(
    (chunkId: string, instanceIndex: number, expectedOrdinal?: number) =>
      store.materializeInstance(chunkId, instanceIndex, expectedOrdinal),
    [store],
  )
  const exportAnnotations = useCallback(
    () => store.exportAnnotations(),
    [store],
  )
  const importAnnotations = useCallback(
    (features: Feature<Geometry, SegmentationProperties>[]) =>
      store.importAnnotations(features),
    [store],
  )

  return {
    chunks: state.chunks,
    instanceCount: state.instanceCount,
    visible: state.visible,
    status: state.run.status,
    running: state.run.status !== 'idle',
    progress: state.run.progress,
    message: state.run.message,
    error: state.run.error,
    plan: planning.plan,
    planError: planning.error,
    run,
    cancel,
    clear,
    setVisible,
    materializeInstance,
    exportAnnotations,
    importAnnotations,
  }
}
