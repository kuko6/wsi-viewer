import type {
  AnnotationPoint,
  SmartSegmentationMode,
} from '../types'
import type {
  SmartSegmentationDtype,
} from './smartSegmentation'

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

type ImageMetadata = {
  Pixels?: {
    PhysicalSizeX?: unknown
    PhysicalSizeXUnit?: unknown
    PhysicalSizeY?: unknown
    PhysicalSizeYUnit?: unknown
  }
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
  clickX?: number
  clickY?: number
  sourceScaleX: number
  sourceScaleY: number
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

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException('Smart segmentation crop extraction aborted', 'AbortError')
  }
}

function unitToMicrons(value: number, unit: unknown): number | null {
  if (!Number.isFinite(value) || value <= 0) return null
  const normalized = typeof unit === 'string'
    ? unit.trim().toLowerCase().replace('μ', 'µ')
    : 'µm'
  if (
    normalized === 'µm' ||
    normalized === 'um' ||
    normalized === 'micrometer' ||
    normalized === 'micrometre'
  ) {
    return value
  }
  if (normalized === 'nm' || normalized === 'nanometer' || normalized === 'nanometre') {
    return value / 1000
  }
  if (normalized === 'mm' || normalized === 'millimeter' || normalized === 'millimetre') {
    return value * 1000
  }
  return null
}

function physicalPixelSizeMicrons(
  metadata: ImageMetadata | null | undefined,
  axis: 'X' | 'Y',
): number | null {
  const pixels = metadata?.Pixels
  const raw = Number(pixels?.[`PhysicalSize${axis}`])
  return unitToMicrons(raw, pixels?.[`PhysicalSize${axis}Unit`])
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

type SmartSegmentationCropRequest = {
  loader: readonly unknown[]
  metadata: ImageMetadata | null | undefined
  channelIndex: number
  signal?: AbortSignal
} & (
  | {
      point: AnnotationPoint
      mode: SmartSegmentationMode
      attempt: number
    }
  | {
      bounds: {
        minX: number
        minY: number
        maxX: number
        maxY: number
      }
    }
)

export async function extractSmartSegmentationCrop(
  args: SmartSegmentationCropRequest,
): Promise<SmartSegmentationCrop> {
  const { loader, metadata, channelIndex, signal } = args
  const level = loader[0] as PixelLevel | undefined
  if (!level) throw new Error('Image has no level-0 loader')
  const shape = levelShape(level)
  let point: AnnotationPoint | null = null
  let startX: number
  let startY: number
  let endX: number
  let endY: number
  if ('bounds' in args) {
    startX = Math.max(0, Math.floor(Math.min(args.bounds.minX, args.bounds.maxX)))
    startY = Math.max(0, Math.floor(Math.min(args.bounds.minY, args.bounds.maxY)))
    endX = Math.min(
      shape.imageWidth,
      Math.ceil(Math.max(args.bounds.minX, args.bounds.maxX)),
    )
    endY = Math.min(
      shape.imageHeight,
      Math.ceil(Math.max(args.bounds.minY, args.bounds.maxY)),
    )
    if (
      endX - startX > MAX_SOURCE_CROP_SIZE ||
      endY - startY > MAX_SOURCE_CROP_SIZE
    ) {
      throw new Error(
        `Smart-segmentation areas are limited to ${MAX_SOURCE_CROP_SIZE} x ` +
        `${MAX_SOURCE_CROP_SIZE} source pixels`,
      )
    }
  } else {
    const { mode, attempt } = args
    point = args.point
    const multiplier = Math.pow(2, attempt)
    const pixelSizeX = physicalPixelSizeMicrons(metadata, 'X')
    const pixelSizeY = physicalPixelSizeMicrons(metadata, 'Y')
    const fallback = MODE_FALLBACK_PIXELS[mode] * multiplier
    const fieldMicrons = MODE_FIELD_MICRONS[mode] * multiplier
    // Keep level-0 extraction bounded as well as model inference. A 4096-square
    // uint16 crop is already 32 MiB before the 1024-pixel model downsample.
    const desiredWidth = Math.min(
      MAX_SOURCE_CROP_SIZE,
      pixelSizeX ? fieldMicrons / pixelSizeX : fallback,
    )
    const desiredHeight = Math.min(
      MAX_SOURCE_CROP_SIZE,
      pixelSizeY ? fieldMicrons / pixelSizeY : fallback,
    )
    startX = Math.max(0, Math.floor(point[0] - desiredWidth / 2))
    startY = Math.max(0, Math.floor(point[1] - desiredHeight / 2))
    endX = Math.min(shape.imageWidth, Math.ceil(point[0] + desiredWidth / 2))
    endY = Math.min(shape.imageHeight, Math.ceil(point[1] + desiredHeight / 2))
  }
  const width = endX - startX
  const height = endY - startY
  if (width <= 1 || height <= 1) {
    throw new Error(
      point
        ? 'The clicked point is outside the image'
        : 'The selected smart-segmentation area is outside the image',
    )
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
    ...(point
      ? {
          clickX: (point[0] - startX) / sourceScaleX,
          clickY: (point[1] - startY) / sourceScaleY,
        }
      : {}),
    sourceScaleX,
    sourceScaleY,
    reachedImageBoundary:
      startX === 0 ||
      startY === 0 ||
      endX === shape.imageWidth ||
      endY === shape.imageHeight,
  }
}
