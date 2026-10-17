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
