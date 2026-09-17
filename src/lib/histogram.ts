import { percentileRange } from './contrast'

// Per-channel intensity histograms. Built from the lowest pyramid level so we
// pay one tile of work regardless of slide size — same sampling strategy as
// the auto-contrast estimator. Bins are equal-width over [0, domainMax]; for
// uint8 + 256 bins each bin corresponds to a single value.

const DEFAULT_BIN_COUNT = 256
const SAMPLE_TARGET = 200_000

export type ChannelHistogram = {
  bins: Uint32Array // length == binCount
  binCount: number
  domainMax: number
  // Width of one bin in raw pixel units. For integer types we widen the span
  // by 1 (e.g. uint8: span=256, binCount=256 → binWidth=1) so each integer
  // value maps cleanly to a bin and CSV pixel_value values come out as integers.
  binWidth: number
  total: number // pixels actually counted (after stride sampling)
}

export function computeHistogram(
  data: ArrayLike<number>,
  domainMax: number,
  binCount: number = DEFAULT_BIN_COUNT,
  integerDomain: boolean = true,
): ChannelHistogram {
  const bins = new Uint32Array(binCount)
  const N = data.length
  const span = integerDomain ? domainMax + 1 : domainMax
  const binWidth = span > 0 ? span / binCount : 1
  if (N === 0 || domainMax <= 0) {
    return { bins, binCount, domainMax, binWidth, total: 0 }
  }
  const stride = Math.max(1, Math.floor(N / SAMPLE_TARGET))
  // Multiply by (1 / binWidth) instead of dividing per-pixel.
  const scale = 1 / binWidth
  const last = binCount - 1
  let total = 0
  for (let i = 0; i < N; i += stride) {
    const v = data[i]
    let bin = (v * scale) | 0
    if (bin < 0) bin = 0
    else if (bin > last) bin = last
    bins[bin]++
    total++
  }
  return { bins, binCount, domainMax, binWidth, total }
}

export type ChannelAnalysis = {
  contrastLimits: [number, number]
  histogram: ChannelHistogram
}

type RasterSource = {
  getRaster: (args: {
    selection: { t: number; c: number; z: number }
    signal?: AbortSignal
  }) => Promise<{ data: ArrayLike<number> }>
}

export async function analyzeChannel(
  lowest: unknown,
  channelIndex: number,
  domainMax: number,
  integerDomain: boolean,
  estimateContrast: boolean,
  signal?: AbortSignal,
): Promise<ChannelAnalysis> {
  if (signal?.aborted) {
    throw new DOMException('Channel analysis aborted', 'AbortError')
  }
  const raster = await (lowest as RasterSource).getRaster({
    selection: { t: 0, c: channelIndex, z: 0 },
    signal,
  })
  if (signal?.aborted) {
    throw new DOMException('Channel analysis aborted', 'AbortError')
  }
  return {
    contrastLimits: estimateContrast
      ? percentileRange(raster.data, 0.01, 0.999)
      : [0, domainMax],
    histogram: computeHistogram(
      raster.data,
      domainMax,
      DEFAULT_BIN_COUNT,
      integerDomain,
    ),
  }
}

export async function computeHistogramForChannel(
  lowest: unknown,
  channelIndex: number,
  domainMax: number,
  binCount: number = DEFAULT_BIN_COUNT,
  integerDomain: boolean = true,
  signal?: AbortSignal,
): Promise<ChannelHistogram> {
  if (signal?.aborted) {
    throw new DOMException('Histogram computation aborted', 'AbortError')
  }
  const raster = await (lowest as RasterSource).getRaster({
    selection: { t: 0, c: channelIndex, z: 0 },
    signal,
  })
  if (signal?.aborted) {
    throw new DOMException('Histogram computation aborted', 'AbortError')
  }
  return computeHistogram(
    raster.data,
    domainMax,
    binCount,
    integerDomain,
  )
}

function isAbortError(error: unknown) {
  return (
    error === '__vivSignalAborted' ||
    (error instanceof DOMException && error.name === 'AbortError')
  )
}

// Walks each channel of the lowest pyramid level once and produces a
// histogram. The domain arguments accept either one shared value or one value
// per channel so display-ready RGB channels can retain their canonical byte
// domain inside a wider container. Mirrors estimateContrastLimits so the two
// can be called in parallel without fighting over the same raster fetches (the
// loader caches the latest level internally).
export async function computeHistogramsForChannels(
  lowest: unknown,
  sizeC: number,
  domainMax: number | readonly number[],
  binCount: number = DEFAULT_BIN_COUNT,
  integerDomain: boolean | readonly boolean[] = true,
  signal?: AbortSignal,
): Promise<(ChannelHistogram | null)[]> {
  const out: (ChannelHistogram | null)[] = []
  for (let c = 0; c < sizeC; c++) {
    if (signal?.aborted) {
      throw new DOMException('Histogram computation aborted', 'AbortError')
    }
    try {
      const channelDomainMax =
        typeof domainMax === 'number' ? domainMax : (domainMax[c] ?? 1)
      const channelIntegerDomain =
        typeof integerDomain === 'boolean'
          ? integerDomain
          : (integerDomain[c] ?? true)
      out.push(
        await computeHistogramForChannel(
          lowest,
          c,
          channelDomainMax,
          binCount,
          channelIntegerDomain,
          signal,
        ),
      )
    } catch (e) {
      if (signal?.aborted || isAbortError(e)) throw e
      console.warn(`histogram failed for channel ${c}:`, e)
      out.push(null)
    }
  }
  return out
}

// The first column is the inclusive lower bound of the bin in raw pixel units
// (so it matches the contrast inputs directly). Integer domains yield integer
// bin lows (0,1,2,…,255 for uint8); float domains use fractional widths.
// Callers may label either column with image/channel/annotation context while
// leaving both generic value/count labels out of the copied table.
export function histogramToCsv(
  h: ChannelHistogram,
  countColumnName?: string,
  valueColumnName?: string,
): string {
  const lines: string[] = [`${valueColumnName ?? ''}\t${countColumnName ?? ''}`]
  const width = h.binWidth
  const integer = Number.isInteger(width)
  for (let i = 0; i < h.binCount; i++) {
    const low = i * width
    const lowStr = integer ? String(low) : low.toFixed(4)
    lines.push(`${lowStr}\t${h.bins[i]}`)
  }
  return lines.join('\n')
}

// Walk every tile of the highest-resolution pyramid level (level 0) and bin
// the pixel values. Used for the Copy CSV path so the exported counts reflect
// the full image, not the downsampled preview the strip/modal show. Returns
// progress through `onProgress(done, total)` as each tile lands, and obeys
// the abort signal between tiles for clean cancellation.
export async function computeFullResHistogramForChannel(
  loader: any[],
  channelIndex: number,
  domainMax: number,
  binCount: number = DEFAULT_BIN_COUNT,
  integerDomain: boolean = true,
  signal?: AbortSignal,
  onProgress?: (done: number, total: number) => void,
): Promise<ChannelHistogram> {
  const level = loader[0]
  const labels: string[] = level.labels
  const shape: number[] = level.shape
  const xIdx = labels.indexOf('x')
  const yIdx = labels.indexOf('y')
  const width = shape[xIdx]
  const height = shape[yIdx]
  const tileSize: number = level.tileSize ?? 512

  const bins = new Uint32Array(binCount)
  const span = integerDomain ? domainMax + 1 : domainMax
  const binWidth = span > 0 ? span / binCount : 1
  const scale = 1 / binWidth
  const last = binCount - 1

  const tilesX = Math.ceil(width / tileSize)
  const tilesY = Math.ceil(height / tileSize)
  const totalTiles = tilesX * tilesY
  let totalPixels = 0
  let done = 0

  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      if (signal?.aborted) {
        throw new DOMException('Full-res histogram aborted', 'AbortError')
      }
      let tile
      try {
        tile = await level.getTile({
          x: tx,
          y: ty,
          selection: { t: 0, c: channelIndex, z: 0 },
          signal,
        })
      } catch (e) {
        if (signal?.aborted) throw e
        console.warn(`tile (${tx},${ty}) read failed:`, e)
        done++
        onProgress?.(done, totalTiles)
        continue
      }
      const data = tile.data as ArrayLike<number>
      const len = data.length
      for (let i = 0; i < len; i++) {
        const v = data[i]
        let bin = (v * scale) | 0
        if (bin < 0) bin = 0
        else if (bin > last) bin = last
        bins[bin]++
      }
      totalPixels += len
      done++
      onProgress?.(done, totalTiles)
    }
  }

  return { bins, binCount, domainMax, binWidth, total: totalPixels }
}
