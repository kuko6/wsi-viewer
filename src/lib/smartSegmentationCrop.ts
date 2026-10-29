import type {
  AnnotationPoint,
  SmartSegmentationMode,
} from '../types'
import type {
  SmartSegmentationDtype,
} from './smartSegmentation'
import { physicalPixelSizeMicrons } from './physicalUnits'

type PixelTile = {
  data: ArrayLike<number>
  width?: number
  height?: number
}

type PixelLevel = {
  labels?: string[]
  shape?: number[]
  tileSize?: number | [number, number]
  getTile: (args: {
    x: number
    y: number
    selection: { t: number; c: number; z: number }
    signal?: AbortSignal
  }) => Promise<PixelTile>
}

type ImageMetadata = Parameters<typeof physicalPixelSizeMicrons>[0]

export type SmartSegmentationPromptBox = {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

type TypedPixels =
  | Uint8Array
  | Int8Array
  | Uint16Array
  | Int16Array
  | Uint32Array
  | Int32Array
  | Float32Array
  | Float64Array

export type SmartSegmentationCrop = {
  pixels: ArrayBuffer
  dtype: SmartSegmentationDtype
  width: number
  height: number
  originX: number
  originY: number
  clickX: number
  clickY: number
  sourceScaleX: number
  sourceScaleY: number
  promptBox?: SmartSegmentationPromptBox
  reachedImageBoundary: boolean
}

const MAX_MODEL_INPUT_SIZE = 1024
const MAX_SOURCE_CROP_SIZE = 4096
const MAX_CONCURRENT_TILE_READS = 8
const MODE_FIELD_MICRONS: Record<SmartSegmentationMode, number> = {
  nucleus: 128,
  cluster: 1000,
}

const MODE_FALLBACK_PIXELS: Record<SmartSegmentationMode, number> = {
  nucleus: 512,
  cluster: 2048,
}

const NUCLEUS_AUTOMATIC_FIELD_MICRONS = 256
const NUCLEUS_AUTOMATIC_FALLBACK_PIXELS = 1024

/**
 * Nucleus-mode drag tiling: automatic instance segmentation benefits from a
 * wider field than a single click while still keeping nuclei large in SAM's
 * fixed 1024² encoder input. This is deliberately separate from the smaller
 * single-object crop size.
 */
export function nucleusAutomaticFieldSizePx(metadata: unknown): {
  width: number
  height: number
} {
  const pixelSizeX = physicalPixelSizeMicrons(metadata, 'X')
  const pixelSizeY = physicalPixelSizeMicrons(metadata, 'Y')
  return {
    width: pixelSizeX
      ? NUCLEUS_AUTOMATIC_FIELD_MICRONS / pixelSizeX
      : NUCLEUS_AUTOMATIC_FALLBACK_PIXELS,
    height: pixelSizeY
      ? NUCLEUS_AUTOMATIC_FIELD_MICRONS / pixelSizeY
      : NUCLEUS_AUTOMATIC_FALLBACK_PIXELS,
  }
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException('Smart segmentation crop extraction aborted', 'AbortError')
  }
}

function levelShape(level: PixelLevel) {
  const labels = level.labels ?? []
  const shape = level.shape ?? []
  const xIndex = labels.indexOf('x')
  const yIndex = labels.indexOf('y')
  const imageWidth = shape[xIndex]
  const imageHeight = shape[yIndex]
  if (!Number.isFinite(imageWidth) || !Number.isFinite(imageHeight)) {
    throw new Error('Level-0 loader is missing x/y shape metadata')
  }
  const rawTileSize = level.tileSize ?? 512
  const tileWidth = Array.isArray(rawTileSize) ? rawTileSize[0] : rawTileSize
  const tileHeight = Array.isArray(rawTileSize)
    ? rawTileSize[1] ?? rawTileSize[0]
    : rawTileSize
  return {
    imageWidth,
    imageHeight,
    tileWidth: Number.isFinite(tileWidth) && tileWidth > 0 ? tileWidth : 512,
    tileHeight: Number.isFinite(tileHeight) && tileHeight > 0 ? tileHeight : 512,
  }
}

export function smartSegmentationImageSize(
  loader: readonly unknown[],
): { width: number; height: number } {
  const level = loader[0] as PixelLevel | undefined
  if (!level) throw new Error('Image has no level-0 loader')
  const shape = levelShape(level)
  return { width: shape.imageWidth, height: shape.imageHeight }
}

function typedPixelsFromSample(
  sample: ArrayLike<number>,
  length: number,
): { pixels: TypedPixels; dtype: SmartSegmentationDtype } {
  if (sample instanceof Uint8Array || sample instanceof Uint8ClampedArray) {
    return { pixels: new Uint8Array(length), dtype: 'uint8' }
  }
  if (sample instanceof Int8Array) {
    return { pixels: new Int8Array(length), dtype: 'int8' }
  }
  if (sample instanceof Uint16Array) {
    return { pixels: new Uint16Array(length), dtype: 'uint16' }
  }
  if (sample instanceof Int16Array) {
    return { pixels: new Int16Array(length), dtype: 'int16' }
  }
  if (sample instanceof Uint32Array) {
    return { pixels: new Uint32Array(length), dtype: 'uint32' }
  }
  if (sample instanceof Int32Array) {
    return { pixels: new Int32Array(length), dtype: 'int32' }
  }
  if (sample instanceof Float64Array) {
    return { pixels: new Float64Array(length), dtype: 'float64' }
  }
  return { pixels: new Float32Array(length), dtype: 'float32' }
}

function resizePixels(
  source: TypedPixels,
  sourceWidth: number,
  sourceHeight: number,
  targetWidth: number,
  targetHeight: number,
): TypedPixels {
  const output = typedPixelsFromSample(source, targetWidth * targetHeight).pixels
  const scaleX = sourceWidth / targetWidth
  const scaleY = sourceHeight / targetHeight
  for (let targetY = 0; targetY < targetHeight; targetY++) {
    const sourceY = Math.min(
      sourceHeight - 1,
      Math.max(0, (targetY + 0.5) * scaleY - 0.5),
    )
    const y0 = Math.floor(sourceY)
    const y1 = Math.min(sourceHeight - 1, y0 + 1)
    const fy = sourceY - y0
    for (let targetX = 0; targetX < targetWidth; targetX++) {
      const sourceX = Math.min(
        sourceWidth - 1,
        Math.max(0, (targetX + 0.5) * scaleX - 0.5),
      )
      const x0 = Math.floor(sourceX)
      const x1 = Math.min(sourceWidth - 1, x0 + 1)
      const fx = sourceX - x0
      const top =
        source[y0 * sourceWidth + x0] * (1 - fx) +
        source[y0 * sourceWidth + x1] * fx
      const bottom =
        source[y1 * sourceWidth + x0] * (1 - fx) +
        source[y1 * sourceWidth + x1] * fx
      output[targetY * targetWidth + targetX] =
        top * (1 - fy) + bottom * fy
    }
  }
  return output
}

export async function extractSmartSegmentationCrop(args: {
  loader: readonly unknown[]
  metadata: ImageMetadata | null | undefined
  point: AnnotationPoint
  box?: SmartSegmentationPromptBox
  channelIndex: number
  mode: SmartSegmentationMode
  attempt: number
  signal?: AbortSignal
}): Promise<SmartSegmentationCrop> {
  const {
    loader,
    metadata,
    point,
    box,
    channelIndex,
    mode,
    attempt,
    signal,
  } = args
  const level = loader[0] as PixelLevel | undefined
  if (!level) throw new Error('Image has no level-0 loader')
  const shape = levelShape(level)
  const multiplier = Math.pow(2, attempt)
  const pixelSizeX = physicalPixelSizeMicrons(metadata, 'X')
  const pixelSizeY = physicalPixelSizeMicrons(metadata, 'Y')
  const fallback = MODE_FALLBACK_PIXELS[mode] * multiplier
  const fieldMicrons = MODE_FIELD_MICRONS[mode] * multiplier
  const requestedBox =
    box &&
    Number.isFinite(box.minX) &&
    Number.isFinite(box.minY) &&
    Number.isFinite(box.maxX) &&
    Number.isFinite(box.maxY) &&
    box.maxX > box.minX &&
    box.maxY > box.minY
      ? {
          minX: Math.max(0, Math.min(shape.imageWidth, box.minX)),
          minY: Math.max(0, Math.min(shape.imageHeight, box.minY)),
          maxX: Math.max(0, Math.min(shape.imageWidth, box.maxX)),
          maxY: Math.max(0, Math.min(shape.imageHeight, box.maxY)),
        }
      : null
  const promptBox =
    requestedBox &&
    requestedBox.maxX > requestedBox.minX &&
    requestedBox.maxY > requestedBox.minY
      ? requestedBox
      : null
  if (requestedBox && !promptBox) {
    throw new Error('The prompt box is outside the image')
  }
  const promptPoint: AnnotationPoint = promptBox
    ? [
        (promptBox.minX + promptBox.maxX) / 2,
        (promptBox.minY + promptBox.maxY) / 2,
      ]
    : point
  if (
    promptPoint[0] < 0 ||
    promptPoint[0] >= shape.imageWidth ||
    promptPoint[1] < 0 ||
    promptPoint[1] >= shape.imageHeight
  ) {
    throw new Error('The clicked point is outside the image')
  }
  const promptBoxWidth = promptBox ? promptBox.maxX - promptBox.minX : 0
  const promptBoxHeight = promptBox ? promptBox.maxY - promptBox.minY : 0
  // Keep level-0 extraction bounded as well as model inference. A 4096-square
  // uint16 crop is already 32 MiB before the 1024-pixel model downsample.
  const desiredWidth = Math.min(
    MAX_SOURCE_CROP_SIZE,
    Math.max(
      pixelSizeX ? fieldMicrons / pixelSizeX : fallback,
      promptBoxWidth * 1.25,
    ),
  )
  const desiredHeight = Math.min(
    MAX_SOURCE_CROP_SIZE,
    Math.max(
      pixelSizeY ? fieldMicrons / pixelSizeY : fallback,
      promptBoxHeight * 1.25,
    ),
  )
  const cropWidth = Math.min(
    shape.imageWidth,
    Math.max(2, Math.ceil(desiredWidth)),
  )
  const cropHeight = Math.min(
    shape.imageHeight,
    Math.max(2, Math.ceil(desiredHeight)),
  )
  const clampStart = (start: number, size: number, max: number) =>
    Math.max(0, Math.min(max - size, start))

  let startX = clampStart(
    Math.floor(promptPoint[0] - cropWidth / 2),
    cropWidth,
    shape.imageWidth,
  )
  let startY = clampStart(
    Math.floor(promptPoint[1] - cropHeight / 2),
    cropHeight,
    shape.imageHeight,
  )
  if (promptBox) {
    const padX = Math.min(promptBoxWidth * 0.125, desiredWidth * 0.1)
    const padY = Math.min(promptBoxHeight * 0.125, desiredHeight * 0.1)
    const targetMinX = Math.max(0, Math.floor(promptBox.minX - padX))
    const targetMinY = Math.max(0, Math.floor(promptBox.minY - padY))
    const targetMaxX = Math.min(
      shape.imageWidth,
      Math.ceil(promptBox.maxX + padX),
    )
    const targetMaxY = Math.min(
      shape.imageHeight,
      Math.ceil(promptBox.maxY + padY),
    )
    if (startX > targetMinX) {
      startX = targetMinX
    }
    if (startX + cropWidth < targetMaxX) {
      startX = targetMaxX - cropWidth
    }
    if (startY > targetMinY) {
      startY = targetMinY
    }
    if (startY + cropHeight < targetMaxY) {
      startY = targetMaxY - cropHeight
    }
    startX = clampStart(startX, cropWidth, shape.imageWidth)
    startY = clampStart(startY, cropHeight, shape.imageHeight)
  }
  const endX = startX + cropWidth
  const endY = startY + cropHeight
  const width = endX - startX
  const height = endY - startY
  if (width <= 1 || height <= 1) {
    throw new Error('The clicked point is outside the image')
  }

  const firstTileX = Math.floor(startX / shape.tileWidth)
  const lastTileX = Math.floor((endX - 1) / shape.tileWidth)
  const firstTileY = Math.floor(startY / shape.tileHeight)
  const lastTileY = Math.floor((endY - 1) / shape.tileHeight)
  const tileCoordinates: { tx: number; ty: number }[] = []
  for (let ty = firstTileY; ty <= lastTileY; ty++) {
    for (let tx = firstTileX; tx <= lastTileX; tx++) {
      tileCoordinates.push({ tx, ty })
    }
  }
  const tiles: { tx: number; ty: number; tile: PixelTile }[] =
    new Array(tileCoordinates.length)
  let nextTileIndex = 0
  const readWorker = async () => {
    while (nextTileIndex < tileCoordinates.length) {
      throwIfAborted(signal)
      const index = nextTileIndex++
      const { tx, ty } = tileCoordinates[index]
      try {
        const tile = await level.getTile({
          x: tx,
          y: ty,
          selection: { t: 0, c: channelIndex, z: 0 },
          signal,
        })
        tiles[index] = { tx, ty, tile }
      } catch (error) {
        if (signal?.aborted) throw error
        throw new Error(
          `Smart-segmentation tile (${tx},${ty}) read failed for channel ${channelIndex}`,
        )
      }
    }
  }
  throwIfAborted(signal)
  await Promise.all(
    Array.from(
      {
        length: Math.min(MAX_CONCURRENT_TILE_READS, tileCoordinates.length),
      },
      () => readWorker(),
    ),
  )
  throwIfAborted(signal)
  const first = tiles[0]?.tile.data
  if (!first) throw new Error('The image loader returned no crop pixels')
  const output = typedPixelsFromSample(first, width * height)

  for (const { tx, ty, tile } of tiles) {
    throwIfAborted(signal)
    const tileOriginX = tx * shape.tileWidth
    const tileOriginY = ty * shape.tileHeight
    const tileWidth = tile.width ?? Math.min(
      shape.tileWidth,
      shape.imageWidth - tileOriginX,
    )
    const tileHeight = tile.height ?? Math.min(
      shape.tileHeight,
      shape.imageHeight - tileOriginY,
    )
    const copyStartX = Math.max(startX, tileOriginX)
    const copyStartY = Math.max(startY, tileOriginY)
    const copyEndX = Math.min(endX, tileOriginX + tileWidth)
    const copyEndY = Math.min(endY, tileOriginY + tileHeight)
    for (let imageY = copyStartY; imageY < copyEndY; imageY++) {
      const sourceY = imageY - tileOriginY
      const targetY = imageY - startY
      for (let imageX = copyStartX; imageX < copyEndX; imageX++) {
        const sourceX = imageX - tileOriginX
        const targetX = imageX - startX
        output.pixels[targetY * width + targetX] =
          tile.data[sourceY * tileWidth + sourceX]
      }
    }
  }

  const modelScale = Math.min(
    1,
    MAX_MODEL_INPUT_SIZE / Math.max(width, height),
  )
  const modelWidth = Math.max(2, Math.round(width * modelScale))
  const modelHeight = Math.max(2, Math.round(height * modelScale))
  const modelPixels =
    modelWidth === width && modelHeight === height
      ? output.pixels
      : resizePixels(output.pixels, width, height, modelWidth, modelHeight)
  const sourceScaleX = width / modelWidth
  const sourceScaleY = height / modelHeight
  const pixels = modelPixels.buffer.slice(
    modelPixels.byteOffset,
    modelPixels.byteOffset + modelPixels.byteLength,
  ) as ArrayBuffer
  return {
    pixels,
    dtype: output.dtype,
    width: modelWidth,
    height: modelHeight,
    originX: startX,
    originY: startY,
    clickX: (promptPoint[0] - startX) / sourceScaleX,
    clickY: (promptPoint[1] - startY) / sourceScaleY,
    sourceScaleX,
    sourceScaleY,
    promptBox: promptBox ? { ...promptBox } : undefined,
    reachedImageBoundary:
      startX === 0 ||
      startY === 0 ||
      endX === shape.imageWidth ||
      endY === shape.imageHeight,
  }
}
