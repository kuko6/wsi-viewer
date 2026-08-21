import type {
  AnnotationPoint,
  SmartSegmentationMode,
  SmartSegmentationProvenance,
} from '../types'
import { requestSmartSegmentation } from './smartSegmentation'
import { extractSmartSegmentationCrop } from './smartSegmentationCrop'

const MIN_POLYGON_VERTEX_COUNT = 3
const MAX_CROP_ATTEMPTS = 3

export type SmartSegmentationPrompt = {
  point: AnnotationPoint
  box?: {
    minX: number
    minY: number
    maxX: number
    maxY: number
  }
}

export type SmartSegmentationCommit = {
  points: AnnotationPoint[]
  namePrefix: string
  provenance: SmartSegmentationProvenance
}

export type SmartSegmentationExecutionStatus = {
  message: string
  progress: number | null
}

export type ExecuteSmartSegmentationArgs = {
  loader: readonly unknown[]
  metadata: unknown
  prompt: SmartSegmentationPrompt
  channelIndex: number
  mode: SmartSegmentationMode
  modelId: string
  requestId: string
  signal?: AbortSignal
  namePrefix?: string
  onStatus?: (status: SmartSegmentationExecutionStatus) => void
}

export type ExecuteSmartSegmentationResult = {
  commit: SmartSegmentationCommit
  device: string
  modelTotalMs: number
  message: string
}

type ChannelMetadata = {
  Pixels?: {
    Channels?: Array<{ Name?: unknown }>
  }
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException('Smart segmentation aborted', 'AbortError')
  }
}

function channelName(metadata: unknown, channelIndex: number): string {
  const rawName = (metadata as ChannelMetadata | null | undefined)
    ?.Pixels?.Channels?.[channelIndex]?.Name
  return typeof rawName === 'string' && rawName.length > 0
    ? rawName
    : `Channel ${channelIndex}`
}

/**
 * Runs the renderer-side part of a Smart Segment request against raw image
 * pixels. Callers retain ownership of the global request lock and of stale
 * result checks because those lifecycles differ between the legacy and minimal
 * pane implementations.
 */
export async function executeSmartSegmentation({
  loader,
  metadata,
  prompt,
  channelIndex,
  mode,
  modelId,
  requestId,
  signal,
  namePrefix = mode === 'nucleus' ? 'Nucleus' : 'Cluster',
  onStatus,
}: ExecuteSmartSegmentationArgs): Promise<ExecuteSmartSegmentationResult> {
  const started = performance.now()
  let previousCropSize = ''

  for (let attempt = 0; attempt < MAX_CROP_ATTEMPTS; attempt++) {
    throwIfAborted(signal)
    const cropStarted = performance.now()
    const crop = await extractSmartSegmentationCrop({
      loader,
      metadata,
      point: prompt.point,
      box: prompt.box,
      channelIndex,
      mode,
      attempt,
      signal,
    })
    const cropExtractionMs = performance.now() - cropStarted
    throwIfAborted(signal)

    const cropSize =
      `${Math.round(crop.width * crop.sourceScaleX)}x` +
      `${Math.round(crop.height * crop.sourceScaleY)}`
    onStatus?.({
      message:
        attempt === 0
          ? 'Preparing smart segmentation...'
          : `Retrying with a larger crop (${attempt + 1}/${MAX_CROP_ATTEMPTS})...`,
      progress: null,
    })

    const modelBox = crop.promptBox
      ? {
          boxX0: Math.max(
            0,
            Math.min(
              crop.width - 1,
              (crop.promptBox.minX - crop.originX) / crop.sourceScaleX,
            ),
          ),
          boxY0: Math.max(
            0,
            Math.min(
              crop.height - 1,
              (crop.promptBox.minY - crop.originY) / crop.sourceScaleY,
            ),
          ),
          boxX1: Math.max(
            0,
            Math.min(
              crop.width - 1,
              (crop.promptBox.maxX - crop.originX) / crop.sourceScaleX,
            ),
          ),
          boxY1: Math.max(
            0,
            Math.min(
              crop.height - 1,
              (crop.promptBox.maxY - crop.originY) / crop.sourceScaleY,
            ),
          ),
        }
      : undefined

    // Electron IPC itself cannot be aborted. Check the signal immediately
    // after it settles so a closed/replaced pane cannot commit a stale result.
    const response = await requestSmartSegmentation({
      requestId,
      modelId,
      mode,
      channelIndex,
      width: crop.width,
      height: crop.height,
      dtype: crop.dtype,
      clickX: crop.clickX,
      clickY: crop.clickY,
      ...modelBox,
      sourceScaleX: crop.sourceScaleX,
      sourceScaleY: crop.sourceScaleY,
      attempt,
      pixels: crop.pixels,
    })
    throwIfAborted(signal)

    if (response.needsLargerCrop) {
      if (
        attempt === MAX_CROP_ATTEMPTS - 1 ||
        cropSize === previousCropSize
      ) {
        throw new Error(
          crop.reachedImageBoundary
            ? 'The object reaches the image boundary and cannot be segmented completely'
            : 'The object is larger than the maximum smart-segmentation crop',
        )
      }
      previousCropSize = cropSize
      continue
    }
    if (response.polygon.length < MIN_POLYGON_VERTEX_COUNT) {
      throw new Error('The model did not return a usable object outline')
    }

    const points = response.polygon.map(
      ([x, y]) => [x + crop.originX, y + crop.originY] as AnnotationPoint,
    )
    const generationTimeMs = performance.now() - started
    const commit: SmartSegmentationCommit = {
      points,
      namePrefix,
      provenance: {
        mode,
        channelIndex,
        channelName: channelName(metadata, channelIndex),
        prompt: crop.promptBox ? 'box' : 'point',
        box: crop.promptBox ? { ...crop.promptBox } : undefined,
        model: response.model,
        score: response.score,
        generationTimeMs,
        cropAttempts: attempt + 1,
      },
    }

    console.info('[smart-segmentation] click timings', {
      mode,
      channelIndex,
      prompt: crop.promptBox ? 'box' : 'point',
      cropExtractionMs,
      embeddingMs: response.timings.embeddingMs,
      inferenceMs: response.timings.inferenceMs,
      modelTotalMs: response.timings.totalMs,
      clickTotalMs: generationTimeMs,
      attempt: attempt + 1,
      device: response.device,
    })

    return {
      commit,
      device: response.device,
      modelTotalMs: response.timings.totalMs,
      message:
        `Segmented on ${response.device} in ` +
        `${response.timings.totalMs.toFixed(0)} ms`,
    }
  }

  // Every retry path either returns or throws, but retain an explicit failure
  // for exhaustiveness if the retry policy changes later.
  throw new Error('Smart segmentation exhausted all crop attempts')
}
