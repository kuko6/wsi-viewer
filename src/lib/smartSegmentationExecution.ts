import type {
  AnnotationPoint,
  SmartSegmentationMode,
  SmartSegmentationProvenance,
} from '../types'
import { requestSmartSegmentation } from './smartSegmentation'
import {
  extractSmartSegmentationCrop,
  nucleusAutomaticFieldSizePx,
} from './smartSegmentationCrop'

const MIN_POLYGON_VERTEX_COUNT = 3
const MAX_CROP_ATTEMPTS = 3

// A modestly oversized drag still fits one automatic-segmentation request;
// larger fields preserve nucleus scale through overlapping tiles.
const NUCLEUS_TILE_THRESHOLD = 1.25
// Tiles overlap so nuclei straddling tile borders are fully inside at least
// one of them.
const NUCLEUS_TILE_OVERLAP = 0.25
// Hard stop for pathological selections; each tile costs a full encoder pass.
const MAX_NUCLEUS_TILES = 24

export type SmartSegmentationPrompt = {
  point: AnnotationPoint
  box?: {
    minX: number
    minY: number
    maxX: number
    maxY: number
  }
}

export type SmartSegmentationInstance = {
  points: AnnotationPoint[]
  score: number
}

export type SmartSegmentationCommit = {
  /** One entry per segmented object; single-object results have exactly one. */
  instances: SmartSegmentationInstance[]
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

type PromptBox = NonNullable<SmartSegmentationPrompt['box']>

type NucleusTile = {
  inferenceBox: PromptBox
  ownershipBox: PromptBox
  includeMaxX: boolean
  includeMaxY: boolean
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
 * Runs one crop/request cycle: bounded crop extraction around the prompt,
 * inference against the shared sidecar, and the retry-on-larger-crop policy.
 */
async function executeSingleCrop({
  loader,
  metadata,
  point,
  box,
  channelIndex,
  mode,
  modelId,
  requestId,
  signal,
  namePrefix,
  onStatus,
  allowEmpty = false,
  ownership,
}: Omit<ExecuteSmartSegmentationArgs, 'prompt' | 'namePrefix'> & {
  point: AnnotationPoint
  box?: PromptBox
  namePrefix: string
  allowEmpty?: boolean
  ownership?: Omit<NucleusTile, 'inferenceBox'>
}): Promise<ExecuteSmartSegmentationResult> {
  const started = performance.now()
  let previousCropSize = ''

  for (let attempt = 0; attempt < MAX_CROP_ATTEMPTS; attempt++) {
    throwIfAborted(signal)
    const cropStarted = performance.now()
    const crop = await extractSmartSegmentationCrop({
      loader,
      metadata,
      point,
      box,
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
    const rawInstances = response.polygons
      ? response.polygons.map((entry) => ({
          polygon: entry.polygon,
          score: entry.score,
        }))
      : [
          {
            polygon: response.polygon ?? [],
            score: response.score ?? 0,
          },
        ]
    const toPoints = (polygon: AnnotationPoint[]): AnnotationPoint[] =>
      polygon.map(
        ([x, y]) => [x + crop.originX, y + crop.originY] as AnnotationPoint,
      )
    const instances = rawInstances
      .map((entry) => ({
        points: toPoints(entry.polygon),
        score: entry.score,
      }))
      .filter((entry) => entry.points.length >= MIN_POLYGON_VERTEX_COUNT)
      .filter((entry) => {
        if (!ownership) return true
        const [x, y] = polygonCentroid(entry.points)
        return (
          x >= ownership.ownershipBox.minX &&
          y >= ownership.ownershipBox.minY &&
          (x < ownership.ownershipBox.maxX ||
            (ownership.includeMaxX && x <= ownership.ownershipBox.maxX)) &&
          (y < ownership.ownershipBox.maxY ||
            (ownership.includeMaxY && y <= ownership.ownershipBox.maxY))
        )
      })
    if (instances.length === 0) {
      if (!allowEmpty) {
        throw new Error('The model did not return a usable object outline')
      }
    }

    const generationTimeMs = performance.now() - started
    const commit: SmartSegmentationCommit = {
      instances,
      namePrefix,
      provenance: {
        mode,
        channelIndex,
        channelName: channelName(metadata, channelIndex),
        prompt: crop.promptBox ? 'box' : 'point',
        box: crop.promptBox ? { ...crop.promptBox } : undefined,
        model: response.model,
        score: instances[0]?.score ?? 0,
        generationTimeMs,
        cropAttempts: attempt + 1,
      },
    }

    const timingDetails = {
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
      automaticMethod: response.automaticMethod,
    }
    // Electron's console-message bridge only forwards the rendered message,
    // so a separate object argument is reduced to "[object Object]". Keep the
    // diagnostic useful in both renderer DevTools and the main-process log.
    console.info(
      `[smart-segmentation] click timings ${JSON.stringify(timingDetails)}`,
    )

    return {
      commit,
      device: response.device,
      modelTotalMs: response.timings.totalMs,
      message:
        `Segmented ${instances.length} ` +
        `${instances.length === 1 ? 'object' : 'objects'} on ${response.device} in ` +
        `${response.timings.totalMs.toFixed(0)} ms`,
    }
  }

  // Every retry path either returns or throws, but retain an explicit failure
  // for exhaustiveness if the retry policy changes later.
  throw new Error('Smart segmentation exhausted all crop attempts')
}

function polygonCentroid(points: AnnotationPoint[]): AnnotationPoint {
  let area2 = 0
  let weightedX = 0
  let weightedY = 0
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i]
    const [x2, y2] = points[(i + 1) % points.length]
    const cross = x1 * y2 - x2 * y1
    area2 += cross
    weightedX += (x1 + x2) * cross
    weightedY += (y1 + y2) * cross
  }
  if (Math.abs(area2) > Number.EPSILON) {
    return [weightedX / (3 * area2), weightedY / (3 * area2)]
  }
  return [
    points.reduce((sum, point) => sum + point[0], 0) / points.length,
    points.reduce((sum, point) => sum + point[1], 0) / points.length,
  ]
}

function buildNucleusTiles(
  box: PromptBox,
  tileSize: { width: number; height: number },
): NucleusTile[] {
  const width = box.maxX - box.minX
  const height = box.maxY - box.minY
  const tileWidth = Math.min(width, tileSize.width)
  const tileHeight = Math.min(height, tileSize.height)
  // Tile origins walk the box in fixed steps; the final column/row is pinned
  // to the far edge so coverage reaches the selection border exactly. Clamp
  // each axis to the selection so a long, narrow drag cannot capture objects
  // outside its short edge.
  const axisCount = (extent: number, size: number): number => {
    if (extent <= size) return 1
    const step = Math.max(1, size * (1 - NUCLEUS_TILE_OVERLAP))
    return Math.ceil((extent - size) / step) + 1
  }
  const xCount = axisCount(width, tileWidth)
  const yCount = axisCount(height, tileHeight)
  if (xCount * yCount > MAX_NUCLEUS_TILES) {
    throw new Error(
      'The selection is too large for multi-nucleus segmentation; ' +
        'please use a smaller drag',
    )
  }

  const axisTiles = (extent: number, size: number, count: number) => {
    const step = Math.max(1, size * (1 - NUCLEUS_TILE_OVERLAP))
    const starts = Array.from(
      { length: count },
      (_, index) => Math.min(extent - size, index * step),
    )
    return starts.map((start, index) => ({
      start,
      end: start + size,
      ownerStart:
        index === 0
          ? 0
          : (starts[index - 1] + size + start) / 2,
      ownerEnd:
        index === starts.length - 1
          ? extent
          : (start + size + starts[index + 1]) / 2,
      includeEnd: index === starts.length - 1,
    }))
  }
  const xs = axisTiles(width, tileWidth, xCount)
  const ys = axisTiles(height, tileHeight, yCount)
  const tiles: NucleusTile[] = []
  for (const y of ys) {
    for (const x of xs) {
      tiles.push({
        inferenceBox: {
          minX: box.minX + x.start,
          minY: box.minY + y.start,
          maxX: box.minX + x.end,
          maxY: box.minY + y.end,
        },
        ownershipBox: {
          minX: box.minX + x.ownerStart,
          minY: box.minY + y.ownerStart,
          maxX: box.minX + x.ownerEnd,
          maxY: box.minY + y.ownerEnd,
        },
        includeMaxX: x.includeEnd,
        includeMaxY: y.includeEnd,
      })
    }
  }
  return tiles
}

/**
 * Nucleus mode over a large drag: SAM's encoder input is fixed-size, so one
 * oversized crop makes nuclei too small to segment individually. Split the
 * selection into overlapping nucleus-scale tiles. Each tile owns a disjoint
 * centroid region, so a border-crossing nucleus is committed by exactly one
 * tile without similarity-based duplicate guessing.
 */
async function executeTiledNucleus({
  loader,
  metadata,
  prompt,
  channelIndex,
  modelId,
  requestId,
  signal,
  namePrefix,
  onStatus,
  fieldPx,
}: Omit<ExecuteSmartSegmentationArgs, 'mode' | 'namePrefix'> & {
  fieldPx: { width: number; height: number }
  namePrefix: string
}): Promise<ExecuteSmartSegmentationResult> {
  const box = prompt.box as PromptBox
  const tiles = buildNucleusTiles(box, fieldPx)

  const started = performance.now()
  const instances: SmartSegmentationInstance[] = []
  let device = ''
  let model = ''
  let modelTotalMs = 0

  for (const [index, tile] of tiles.entries()) {
    throwIfAborted(signal)
    onStatus?.({
      message: `Segmenting nuclei (field ${index + 1}/${tiles.length})...`,
      progress: index / tiles.length,
    })
    const inferenceBox = tile.inferenceBox
    const center: AnnotationPoint = [
      (inferenceBox.minX + inferenceBox.maxX) / 2,
      (inferenceBox.minY + inferenceBox.maxY) / 2,
    ]
    const result = await executeSingleCrop({
      loader,
      metadata,
      point: center,
      box: inferenceBox,
      channelIndex,
      mode: 'nucleus',
      modelId,
      requestId: `${requestId}-t${index}`,
      signal,
      namePrefix,
      onStatus,
      allowEmpty: true,
      ownership: tile,
    })
    instances.push(...result.commit.instances)
    device = result.device || device
    model = result.commit.provenance.model
    modelTotalMs += result.modelTotalMs
  }

  if (instances.length === 0) {
    throw new Error('No complete nuclei were found in the dragged area')
  }

  const totalMs = performance.now() - started
  const commit: SmartSegmentationCommit = {
    instances,
    namePrefix,
    provenance: {
      mode: 'nucleus',
      channelIndex,
      channelName: channelName(metadata, channelIndex),
      prompt: 'box',
      box: { ...box },
      model,
      score: instances[0].score,
      generationTimeMs: totalMs,
      cropAttempts: tiles.length,
    },
  }

  return {
    commit,
    device: device || 'unknown',
    modelTotalMs,
    message:
      `Segmented ${instances.length} ` +
      `${instances.length === 1 ? 'object' : 'objects'} across ${tiles.length} fields` +
      (device ? ` on ${device}` : '') +
      ` in ${(totalMs / 1000).toFixed(1)} s`,
  }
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
  if (mode === 'nucleus' && prompt.box) {
    const fieldPx = nucleusAutomaticFieldSizePx(metadata)
    const width = prompt.box.maxX - prompt.box.minX
    const height = prompt.box.maxY - prompt.box.minY
    if (
      width > fieldPx.width * NUCLEUS_TILE_THRESHOLD ||
      height > fieldPx.height * NUCLEUS_TILE_THRESHOLD
    ) {
      return executeTiledNucleus({
        loader,
        metadata,
        prompt,
        channelIndex,
        modelId,
        requestId,
        signal,
        namePrefix,
        onStatus,
        fieldPx,
      })
    }
  }

  return executeSingleCrop({
    loader,
    metadata,
    point: prompt.point,
    box: prompt.box,
    channelIndex,
    mode,
    modelId,
    requestId,
    signal,
    namePrefix,
    onStatus,
  })
}
