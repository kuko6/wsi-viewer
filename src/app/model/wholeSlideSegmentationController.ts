import {
  executeWholeSlideNucleusSegmentation,
  type WholeSlideNucleusSegmentationPlan,
} from '../../lib/smartSegmentationExecution'
import {
  acquireSmartSegmentationLock,
  releaseSmartSegmentationLock,
} from '../../lib/smartSegmentation'
import { WHOLE_SLIDE_NUCLEI_COLLECTION_ID } from '../../types'
import { annotationDocumentFor } from './annotationDocument'
import type { ImageSession } from './imageSession'
import { wholeSlideSegmentationFor } from './wholeSlideSegmentation'

export type RunWholeSlideSegmentationArgs = {
  plan: WholeSlideNucleusSegmentationPlan
  channelIndex: number
  modelId: string
}

function isAborted(error: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    (error instanceof DOMException && error.name === 'AbortError')
  )
}

/**
 * Runs one session-owned whole-slide job. The promise deliberately outlives
 * the pane that started it: mirrors share the same ImageSession and therefore
 * the same result collection, progress, cancellation, and finalization.
 */
export async function runWholeSlideSegmentation(
  session: ImageSession,
  { plan, channelIndex, modelId }: RunWholeSlideSegmentationArgs,
): Promise<boolean> {
  if (!acquireSmartSegmentationLock()) return false

  const store = wholeSlideSegmentationFor(session)
  const run = store.beginRun(plan)
  if (!run) {
    releaseSmartSegmentationLock()
    return false
  }

  const cancelForSessionDisposal = () => store.cancelRun()
  let observingSessionDisposal = false
  let outcome: Parameters<typeof store.endRun>[1] = {
    message: null,
    error: 'Whole-slide segmentation failed',
  }
  try {
    annotationDocumentFor(session).discardAnnotationsByCollection(
      WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
    )
    session.analysis.signal.addEventListener(
      'abort',
      cancelForSessionDisposal,
      { once: true },
    )
    observingSessionDisposal = true
    if (session.analysis.signal.aborted) store.cancelRun()

    const result = await executeWholeSlideNucleusSegmentation({
      loader: session.loader,
      metadata: session.metadata,
      channelIndex,
      modelId,
      requestId: run.id,
      signal: run.signal,
      onInstances: (instances, provenance) => {
        store.appendRun(run.id, instances, provenance)
      },
      onStatus: (status) => {
        store.updateRun(run.id, status.progress, status.message)
      },
    })
    if (run.signal.aborted) {
      throw new DOMException(
        'Whole-slide segmentation aborted',
        'AbortError',
      )
    }
    outcome = {
      message: `Whole slide complete: ${result.message}`,
      error: null,
      provenance: result.provenance,
    }
  } catch (error) {
    const instanceCount = store.getSnapshot().instanceCount
    if (isAborted(error, run.signal)) {
      outcome = {
        message:
          `Whole-slide segmentation stopped; ` +
          `${instanceCount.toLocaleString()} nuclei kept`,
        error: null,
      }
    } else {
      console.error('Whole-slide smart segmentation failed:', error)
      outcome = {
        message:
          instanceCount > 0
            ? `${instanceCount.toLocaleString()} nuclei kept from completed fields`
            : null,
        error:
          error instanceof Error
            ? error.message
            : 'Whole-slide segmentation failed',
      }
    }
  } finally {
    if (observingSessionDisposal) {
      session.analysis.signal.removeEventListener(
        'abort',
        cancelForSessionDisposal,
      )
    }
    store.endRun(run.id, outcome)
    releaseSmartSegmentationLock()
  }
  return true
}

export function cancelWholeSlideSegmentation(session: ImageSession | null) {
  wholeSlideSegmentationFor(session).cancelRun()
}

export function clearWholeSlideSegmentation(
  session: ImageSession | null,
): boolean {
  if (!session) return false
  const cleared = wholeSlideSegmentationFor(session).clear()
  if (!cleared) return false
  annotationDocumentFor(session).discardAnnotationsByCollection(
    WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
  )
  return true
}
