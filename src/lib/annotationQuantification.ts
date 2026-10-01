import type {
  AnnotationPoint,
  AnnotationChannelStats,
  AnnotationGeometryStats,
} from '../types'
import { getDomainMax } from './contrast'
import type { ChannelHistogram } from './histogram'

type TileShape = {
  imageWidth: number
  imageHeight: number
  tileWidth: number
  tileHeight: number
}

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

type ChannelAccumulator = {
  channelIndex: number
  channelName: string
  count: number
  min: number
  max: number
  sum: number
  histogram: Uint32Array | null
  values: number[] | null
}

export type AnnotationQuantificationResult = {
  geometry: AnnotationGeometryStats
  centroid: { x: number; y: number } | null
  channels: AnnotationChannelStats[]
  elapsedMs: number
}

type AnnotationPixel = {
  localX: number
  localY: number
}

function isAbortError(error: unknown) {
  return (
    error === '__vivSignalAborted' ||
    (error instanceof DOMException && error.name === 'AbortError')
  )
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException('Annotation quantification aborted', 'AbortError')
  }
}

function normalizePixelType(pixelType: string | undefined): string {
  return (pixelType ?? '').toLowerCase()
}

function isFloatPixelType(pixelType: string | undefined): boolean {
  const t = normalizePixelType(pixelType)
  return t === 'float' || t === 'double' || t === 'float32' || t === 'float64'
}

function isIntegerPixelType(pixelType: string | undefined): boolean {
  return !isFloatPixelType(pixelType)
}

function getIntegerDomain(pixelType: string | undefined): number {
  return getDomainMax(normalizePixelType(pixelType))
}

function getLevelShape(level: PixelLevel): TileShape {
  const labels: string[] = level.labels ?? []
  const shape: number[] = level.shape ?? []
  const xIdx = labels.indexOf('x')
  const yIdx = labels.indexOf('y')
  const rawTileSize = level.tileSize ?? 512
  const imageWidth = shape[xIdx]
  const imageHeight = shape[yIdx]
  if (!Number.isFinite(imageWidth) || !Number.isFinite(imageHeight)) {
    throw new Error('Level-0 loader is missing x/y shape metadata')
  }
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

export function computeAnnotationGeometry(points: AnnotationPoint[]): AnnotationGeometryStats {
  if (points.length === 0) {
    return {
      area: 0,
      perimeter: 0,
      bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
      vertexCount: 0,
      pixelCount: 0,
    }
  }
  let twiceArea = 0
  let perimeter = 0
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    const q = points[(i + 1) % points.length]
    twiceArea += p[0] * q[1] - q[0] * p[1]
    perimeter += Math.hypot(q[0] - p[0], q[1] - p[1])
    if (p[0] < minX) minX = p[0]
    if (p[1] < minY) minY = p[1]
    if (p[0] > maxX) maxX = p[0]
    if (p[1] > maxY) maxY = p[1]
  }
  return {
    area: Math.abs(twiceArea) / 2,
    perimeter,
    bbox: {
      minX,
      minY,
      maxX,
      maxY,
      width: maxX - minX,
      height: maxY - minY,
    },
    vertexCount: points.length,
    pixelCount: 0,
  }
}

export function isPointInAnnotationPolygon(
  x: number,
  y: number,
  polygon: AnnotationPoint[],
): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0]
    const yi = polygon[i][1]
    const xj = polygon[j][0]
    const yj = polygon[j][1]
    const intersects =
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi) + xi
    if (intersects) inside = !inside
  }
  return inside
}

function makeAccumulator(
  channelIndex: number,
  channelName: string,
  integerPixels: boolean,
  integerDomain: number,
): ChannelAccumulator {
  return {
    channelIndex,
    channelName,
    count: 0,
    min: Infinity,
    max: -Infinity,
    sum: 0,
    histogram: integerPixels ? new Uint32Array(integerDomain + 1) : null,
    values: integerPixels ? null : [],
  }
}

function addValue(acc: ChannelAccumulator, value: number) {
  acc.count++
  if (value < acc.min) acc.min = value
  if (value > acc.max) acc.max = value
  acc.sum += value
  if (acc.histogram) {
    const idx = Math.max(0, Math.min(acc.histogram.length - 1, Math.round(value)))
    acc.histogram[idx]++
  } else {
    acc.values?.push(value)
  }
}

function medianFromHistogram(histogram: Uint32Array, count: number): number {
  if (count === 0) return Number.NaN
  const leftRank = Math.floor((count - 1) / 2)
  const rightRank = Math.floor(count / 2)
  let seen = 0
  let left: number | null = null
  let right: number | null = null
  for (let value = 0; value < histogram.length; value++) {
    seen += histogram[value]
    if (left === null && seen > leftRank) left = value
    if (seen > rightRank) {
      right = value
      break
    }
  }
  return ((left ?? 0) + (right ?? left ?? 0)) / 2
}

function medianFromValues(values: number[] | null, count: number): number {
  if (!values || count === 0) return Number.NaN
  values.sort((a, b) => a - b)
  const mid = Math.floor(count / 2)
  return count % 2 === 1 ? values[mid] : (values[mid - 1] + values[mid]) / 2
}

function finalizeAccumulator(acc: ChannelAccumulator): AnnotationChannelStats {
  return {
    channelIndex: acc.channelIndex,
    channelName: acc.channelName,
    count: acc.count,
    min: acc.count > 0 ? acc.min : Number.NaN,
    max: acc.count > 0 ? acc.max : Number.NaN,
    mean: acc.count > 0 ? acc.sum / acc.count : Number.NaN,
    median: acc.histogram
      ? medianFromHistogram(acc.histogram, acc.count)
      : medianFromValues(acc.values, acc.count),
  }
}

function getAnnotationTileRange(args: {
  level: PixelLevel
  points: AnnotationPoint[]
}): {
  geometry: AnnotationGeometryStats
  shape: TileShape
  startX: number
  startY: number
  endX: number
  endY: number
  firstTileX: number
  lastTileX: number
  firstTileY: number
  lastTileY: number
} {
  const { level, points } = args
  const shape = getLevelShape(level)
  const geometry = computeAnnotationGeometry(points)
  const bbox = geometry.bbox
  const startX = Math.max(0, Math.floor(bbox.minX))
  const startY = Math.max(0, Math.floor(bbox.minY))
  const endX = Math.min(shape.imageWidth, Math.ceil(bbox.maxX))
  const endY = Math.min(shape.imageHeight, Math.ceil(bbox.maxY))
  return {
    geometry,
    shape,
    startX,
    startY,
    endX,
    endY,
    firstTileX: Math.floor(startX / shape.tileWidth),
    lastTileX: Math.floor((endX - 1) / shape.tileWidth),
    firstTileY: Math.floor(startY / shape.tileHeight),
    lastTileY: Math.floor((endY - 1) / shape.tileHeight),
  }
}

function getInsidePixelsForTile(args: {
  points: AnnotationPoint[]
  shape: TileShape
  tx: number
  ty: number
  startX: number
  startY: number
  endX: number
  endY: number
}): AnnotationPixel[] {
  const { points, shape, tx, ty, startX, startY, endX, endY } = args
  const originX = tx * shape.tileWidth
  const originY = ty * shape.tileHeight
  const localStartX = Math.max(startX - originX, 0)
  const localStartY = Math.max(startY - originY, 0)
  const localEndX = Math.min(
    endX - originX,
    shape.tileWidth,
    shape.imageWidth - originX,
  )
  const localEndY = Math.min(
    endY - originY,
    shape.tileHeight,
    shape.imageHeight - originY,
  )
  if (localEndX <= localStartX || localEndY <= localStartY) return []

  const pixels: AnnotationPixel[] = []
  for (let y = localStartY; y < localEndY; y++) {
    const imageY = originY + y
    for (let x = localStartX; x < localEndX; x++) {
      const imageX = originX + x
      if (isPointInAnnotationPolygon(imageX + 0.5, imageY + 0.5, points)) {
        pixels.push({ localX: x, localY: y })
      }
    }
  }
  return pixels
}

export async function computeAnnotationHistogramForChannel(args: {
  loader: PixelLevel[]
  points: AnnotationPoint[]
  channelIndex: number
  domainMax: number
  binCount: number
  integerDomain: boolean
  signal?: AbortSignal
  onProgress?: (doneTiles: number, totalTiles: number) => void
}): Promise<ChannelHistogram> {
  const {
    loader,
    points,
    channelIndex,
    domainMax,
    binCount,
    integerDomain,
    signal,
    onProgress,
  } = args
  if (points.length < 3) {
    throw new Error('Annotation needs at least three vertices')
  }
  const level = loader[0]
  if (!level) throw new Error('Image has no level-0 loader')
  const range = getAnnotationTileRange({ level, points })
  const { shape, startX, startY, endX, endY } = range

  const bins = new Uint32Array(binCount)
  const span = integerDomain ? domainMax + 1 : domainMax
  const binWidth = span > 0 ? span / binCount : 1
  const scale = 1 / binWidth
  const last = binCount - 1
  let total = 0

  if (endX <= startX || endY <= startY) {
    onProgress?.(1, 1)
    return { bins, binCount, domainMax, binWidth, total }
  }

  const tileCount =
    (range.lastTileX - range.firstTileX + 1) *
    (range.lastTileY - range.firstTileY + 1)
  const totalTiles = Math.max(1, tileCount)
  let doneTiles = 0

  for (let ty = range.firstTileY; ty <= range.lastTileY; ty++) {
    for (let tx = range.firstTileX; tx <= range.lastTileX; tx++) {
      throwIfAborted(signal)
      const insidePixels = getInsidePixelsForTile({
        points,
        shape,
        tx,
        ty,
        startX,
        startY,
        endX,
        endY,
      })
      if (insidePixels.length === 0) {
        doneTiles++
        onProgress?.(doneTiles, totalTiles)
        continue
      }

      let tile: PixelTile
      try {
        tile = await level.getTile({
          x: tx,
          y: ty,
          selection: { t: 0, c: channelIndex, z: 0 },
          signal,
        })
      } catch (error) {
        if (signal?.aborted || isAbortError(error)) throw error
        throw new Error(
          `Annotation tile (${tx},${ty}) read failed for channel ${channelIndex}`,
        )
      }
      throwIfAborted(signal)
      const data = tile.data
      const tileDataWidth = tile.width ?? shape.tileWidth
      const tileDataHeight = tile.height ?? shape.tileHeight
      for (const pixel of insidePixels) {
        if (pixel.localX >= tileDataWidth || pixel.localY >= tileDataHeight) {
          continue
        }
        const v = data[pixel.localY * tileDataWidth + pixel.localX]
        let bin = (v * scale) | 0
        if (bin < 0) bin = 0
        else if (bin > last) bin = last
        bins[bin]++
        total++
      }
      doneTiles++
      onProgress?.(doneTiles, totalTiles)
    }
  }

  return { bins, binCount, domainMax, binWidth, total }
}

export async function quantifyAnnotation(args: {
  loader: PixelLevel[]
  points: AnnotationPoint[]
  visibleChannels: number[]
  channelNames: string[]
  pixelType: string | undefined
  signal?: AbortSignal
}): Promise<AnnotationQuantificationResult> {
  const { loader, points, visibleChannels, channelNames, pixelType, signal } = args
  const started = performance.now()
  if (points.length < 3) {
    throw new Error('Annotation needs at least three vertices')
  }
  const level = loader[0]
  if (!level) throw new Error('Image has no level-0 loader')
  const range = getAnnotationTileRange({ level, points })
  const { geometry, shape, startX, startY, endX, endY } = range
  const integerPixels = isIntegerPixelType(pixelType)
  const integerDomain = getIntegerDomain(pixelType)
  const accumulators = visibleChannels.map((c) =>
    makeAccumulator(c, channelNames[c] ?? `Channel ${c}`, integerPixels, integerDomain),
  )

  if (endX <= startX || endY <= startY) {
    return {
      geometry,
      centroid: null,
      channels: accumulators.map(finalizeAccumulator),
      elapsedMs: performance.now() - started,
    }
  }

  let pixelCount = 0
  let centroidXSum = 0
  let centroidYSum = 0
  let lastYield = performance.now()

  for (let ty = range.firstTileY; ty <= range.lastTileY; ty++) {
    for (let tx = range.firstTileX; tx <= range.lastTileX; tx++) {
      // Large hand-drawn regions may span many tiles, including tiles with
      // no pixels inside the polygon. Yield even when no channels are active
      // so navigation and cancellation can still run during geometry work.
      if (performance.now() - lastYield >= 16) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0))
        lastYield = performance.now()
      }
      throwIfAborted(signal)
      const insidePixels = getInsidePixelsForTile({
        points,
        shape,
        tx,
        ty,
        startX,
        startY,
        endX,
        endY,
      })
      if (insidePixels.length === 0) continue
      pixelCount += insidePixels.length
      for (const pixel of insidePixels) {
        centroidXSum += tx * shape.tileWidth + pixel.localX + 0.5
        centroidYSum += ty * shape.tileHeight + pixel.localY + 0.5
      }

      for (const acc of accumulators) {
        throwIfAborted(signal)
        let tile
        try {
          tile = await level.getTile({
            x: tx,
            y: ty,
            selection: { t: 0, c: acc.channelIndex, z: 0 },
            signal,
          })
        } catch (error) {
          if (signal?.aborted || isAbortError(error)) throw error
          throw new Error(
            `Annotation tile (${tx},${ty}) read failed for channel ${acc.channelIndex}`,
          )
        }
        throwIfAborted(signal)
        const data = tile.data as ArrayLike<number>
        const tileDataWidth = tile.width ?? shape.tileWidth
        const tileDataHeight = tile.height ?? shape.tileHeight
        for (const pixel of insidePixels) {
          if (pixel.localX >= tileDataWidth || pixel.localY >= tileDataHeight) {
            continue
          }
          addValue(acc, data[pixel.localY * tileDataWidth + pixel.localX])
        }
      }
    }
  }

  return {
    geometry: { ...geometry, pixelCount },
    centroid: pixelCount > 0
      ? { x: centroidXSum / pixelCount, y: centroidYSum / pixelCount }
      : null,
    channels: accumulators.map(finalizeAccumulator),
    elapsedMs: performance.now() - started,
  }
}
