import type {
  AnnotationPoint,
  SmartSegmentationMode,
  SmartSegmentationProvenance,
} from '../types'
import {
  releaseSmartSegmentationWorkingMemory,
  requestSmartSegmentation,
} from './smartSegmentation'
import {
  extractSmartSegmentationCrop,
  nucleusAutomaticFieldSizePx,
  smartSegmentationImageSize,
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
// Whole-slide work is streamed, but reject malformed/pathological dimensions
// before scheduling a practically unbounded number of model passes.
const MAX_WHOLE_SLIDE_NUCLEUS_TILES = 100_000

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
  retainWorkingMemory?: boolean
  onStatus?: (status: SmartSegmentationExecutionStatus) => void
}

export type ExecuteSmartSegmentationResult = {
  commit: SmartSegmentationCommit
  device: string
  modelTotalMs: number
  message: string
}

export type WholeSlideNucleusSegmentationPlan = {
  width: number
  height: number
  fieldWidth: number
  fieldHeight: number
  totalFields: number
}

export type ExecuteWholeSlideNucleusSegmentationArgs = {
  loader: readonly unknown[]
  metadata: unknown
  channelIndex: number
  modelId: string
  requestId: string
  signal?: AbortSignal
  onStatus?: (status: SmartSegmentationExecutionStatus) => void
  onInstances: (
    instances: SmartSegmentationInstance[],
    provenance: SmartSegmentationProvenance,
  ) => void
}

export type ExecuteWholeSlideNucleusSegmentationResult = {
  instanceCount: number
  fieldCount: number
  device: string
  totalMs: number
  message: string
  provenance: SmartSegmentationProvenance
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

type NucleusTileAxis = {
  start: number
  end: number
  ownerStart: number
  ownerEnd: number
  includeEnd: boolean
}

type NucleusTileGrid = {
  xs: NucleusTileAxis[]
  ys: NucleusTileAxis[]
  total: number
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
  retainWorkingMemory = false,
  allowEmpty = false,
  acceptImageBoundaryResult = false,
  ownership,
}: Omit<ExecuteSmartSegmentationArgs, 'prompt' | 'namePrefix'> & {
  point: AnnotationPoint
  box?: PromptBox
  namePrefix: string
  allowEmpty?: boolean
  acceptImageBoundaryResult?: boolean
  ownership?: Omit<NucleusTile, 'inferenceBox'>
}): Promise<ExecuteSmartSegmentationResult> {
  const started = performance.now()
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
      retainWorkingMemory,
      pixels: crop.pixels,
    })
    throwIfAborted(signal)

    if (
      response.needsLargerCrop &&
      !(acceptImageBoundaryResult && crop.reachedImageBoundary)
    ) {
      if (attempt === MAX_CROP_ATTEMPTS - 1) {
        throw new Error(
          crop.reachedImageBoundary
            ? 'The object reaches the image boundary and cannot be segmented completely'
            : 'The object is larger than the maximum smart-segmentation crop',
        )
      }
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

function buildNucleusTileGrid(
  box: PromptBox,
  tileSize: { width: number; height: number },
  maximumTiles: number,
): NucleusTileGrid {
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
  const total = xCount * yCount
  if (total > maximumTiles) {
    throw new Error(
      maximumTiles === MAX_NUCLEUS_TILES
        ? 'The selection is too large for multi-nucleus segmentation; ' +
            'please use a smaller drag or Segment whole slide'
        : `This image would require ${total.toLocaleString()} fields, ` +
            `above the ${maximumTiles.toLocaleString()}-field safety limit`,
    )
  }

  const axisTiles = (
    extent: number,
    size: number,
    count: number,
  ): NucleusTileAxis[] => {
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
  return { xs, ys, total }
}

function* nucleusTiles(
  box: PromptBox,
  grid: NucleusTileGrid,
): Generator<NucleusTile> {
  for (const y of grid.ys) {
    for (const x of grid.xs) {
      yield {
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
      }
    }
  }
}

function buildNucleusTiles(
  box: PromptBox,
  tileSize: { width: number; height: number },
): NucleusTile[] {
  const grid = buildNucleusTileGrid(box, tileSize, MAX_NUCLEUS_TILES)
  return Array.from(nucleusTiles(box, grid))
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

export function planWholeSlideNucleusSegmentation(
  loader: readonly unknown[],
  metadata: unknown,
): WholeSlideNucleusSegmentationPlan {
  const imageSize = smartSegmentationImageSize(loader)
  const requestedField = nucleusAutomaticFieldSizePx(metadata)
  const fieldWidth = Math.max(
    2,
    Math.min(imageSize.width, Math.ceil(requestedField.width)),
  )
  const fieldHeight = Math.max(
    2,
    Math.min(imageSize.height, Math.ceil(requestedField.height)),
  )
  const box: PromptBox = {
    minX: 0,
    minY: 0,
    maxX: imageSize.width,
    maxY: imageSize.height,
  }
  const grid = buildNucleusTileGrid(
    box,
    { width: fieldWidth, height: fieldHeight },
    MAX_WHOLE_SLIDE_NUCLEUS_TILES,
  )
  return {
    ...imageSize,
    fieldWidth,
    fieldHeight,
    totalFields: grid.total,
  }
}

function isEmptyImageField(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.includes('no intensity variation') ||
      error.message.includes('no finite pixels'))
  )
}

/**
 * Streams automatic nucleus segmentation over level 0 one bounded field at a
 * time. Results leave this function after each field instead of accumulating
 * as editable annotation objects, so inference memory remains independent of
 * slide dimensions and output memory stays in the caller's compact format.
 */
export async function executeWholeSlideNucleusSegmentation({
  loader,
  metadata,
  channelIndex,
  modelId,
  requestId,
  signal,
  onStatus,
  onInstances,
}: ExecuteWholeSlideNucleusSegmentationArgs): Promise<ExecuteWholeSlideNucleusSegmentationResult> {
  const plan = planWholeSlideNucleusSegmentation(loader, metadata)
  const box: PromptBox = {
    minX: 0,
    minY: 0,
    maxX: plan.width,
    maxY: plan.height,
  }
  const grid = buildNucleusTileGrid(
    box,
    { width: plan.fieldWidth, height: plan.fieldHeight },
    MAX_WHOLE_SLIDE_NUCLEUS_TILES,
  )
  const started = performance.now()
  let instanceCount = 0
  let completedFields = 0
  let device = ''
  let lastProvenance: SmartSegmentationProvenance | null = null

  try {
    let index = 0
    for (const tile of nucleusTiles(box, grid)) {
      throwIfAborted(signal)
      const fieldNumber = index + 1
      const fieldProgress = index / grid.total
      onStatus?.({
        message: `Segmenting whole slide (field ${fieldNumber.toLocaleString()}/${grid.total.toLocaleString()})...`,
        progress: fieldProgress,
      })
      const inferenceBox = tile.inferenceBox
      const center: AnnotationPoint = [
        (inferenceBox.minX + inferenceBox.maxX) / 2,
        (inferenceBox.minY + inferenceBox.maxY) / 2,
      ]

      try {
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
          namePrefix: 'Nucleus',
          retainWorkingMemory: true,
          allowEmpty: true,
          acceptImageBoundaryResult: true,
          ownership: tile,
          onStatus: (status) => {
            onStatus?.({
              message:
                `Whole slide ${fieldNumber.toLocaleString()}/${grid.total.toLocaleString()}: ` +
                status.message,
              progress: fieldProgress,
            })
          },
        })
        throwIfAborted(signal)
        lastProvenance = result.commit.provenance
        onInstances(result.commit.instances, result.commit.provenance)
        instanceCount += result.commit.instances.length
        device = result.device || device
      } catch (error) {
        if (!isEmptyImageField(error)) throw error
      }

      completedFields = fieldNumber
      onStatus?.({
        message:
          `Segmenting whole slide (${completedFields.toLocaleString()}/${grid.total.toLocaleString()} fields, ` +
          `${instanceCount.toLocaleString()} nuclei)...`,
        progress: completedFields / grid.total,
      })
      index += 1
    }

    const totalMs = performance.now() - started
    const provenance: SmartSegmentationProvenance = {
      mode: 'nucleus',
      channelIndex,
      channelName: channelName(metadata, channelIndex),
      prompt: 'box',
      box: { ...box },
      model: lastProvenance?.model ?? modelId,
      score: lastProvenance?.score ?? 0,
      generationTimeMs: totalMs,
      cropAttempts: completedFields,
    }
    console.info(
      `[smart-segmentation] whole-slide timings ${JSON.stringify({
        channelIndex,
        fields: completedFields,
        instances: instanceCount,
        totalMs,
        device: device || 'unknown',
      })}`,
    )
    return {
      instanceCount,
      fieldCount: completedFields,
      device: device || 'unknown',
      totalMs,
      message:
        `${instanceCount.toLocaleString()} nuclei across ` +
        `${completedFields.toLocaleString()} fields in ${(totalMs / 1000).toFixed(1)} s`,
      provenance,
    }
  } finally {
    // Whole-slide fields intentionally keep the allocator warm. Release once
    // after completion, failure, or cancellation so interactive idle memory
    // returns to the normal model-only baseline.
    try {
      await releaseSmartSegmentationWorkingMemory()
    } catch (error) {
      console.warn('Could not release smart-segmentation working memory', error)
    }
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
