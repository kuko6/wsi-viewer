import type { ChannelHistogram } from './histogram'

export type ThresholdMethod =
  | 'manual'
  | 'otsu'
  | 'yen'
  | 'triangle'
  | 'isodata'
  | 'mean'

export const THRESHOLD_METHODS: {
  id: ThresholdMethod
  label: string
  description: string
}[] = [
  { id: 'manual', label: 'Manual', description: 'Choose the cutoff directly.' },
  {
    id: 'otsu',
    label: 'Otsu',
    description: 'Maximizes variance between foreground and background.',
  },
  {
    id: 'yen',
    label: 'Yen',
    description: 'Uses an entropy-based separation criterion.',
  },
  {
    id: 'triangle',
    label: 'Triangle',
    description: 'Finds the greatest distance from the histogram peak-to-tail line.',
  },
  {
    id: 'isodata',
    label: 'IsoData',
    description: 'Iteratively averages the means of the two pixel classes.',
  },
  {
    id: 'mean',
    label: 'Mean',
    description: 'Uses the histogram-weighted mean intensity.',
  },
]

function binCenter(histogram: ChannelHistogram, index: number): number {
  return Math.min(
    histogram.domainMax,
    (index + 0.5) * histogram.binWidth,
  )
}

function firstAndLastNonzero(bins: Uint32Array): [number, number] | null {
  let first = 0
  while (first < bins.length && bins[first] === 0) first++
  if (first === bins.length) return null
  let last = bins.length - 1
  while (last > first && bins[last] === 0) last--
  return [first, last]
}

function thresholdMean(histogram: ChannelHistogram): number {
  let weighted = 0
  let total = 0
  for (let i = 0; i < histogram.binCount; i++) {
    const count = histogram.bins[i]
    weighted += count * binCenter(histogram, i)
    total += count
  }
  return total > 0 ? weighted / total : histogram.domainMax / 2
}

function thresholdOtsu(histogram: ChannelHistogram): number {
  const { bins, binCount } = histogram
  let total = 0
  let weightedTotal = 0
  for (let i = 0; i < binCount; i++) {
    total += bins[i]
    weightedTotal += bins[i] * binCenter(histogram, i)
  }
  if (total === 0) return histogram.domainMax / 2

  let backgroundWeight = 0
  let backgroundWeighted = 0
  let bestIndex = 0
  let bestVariance = -1
  for (let i = 0; i < binCount - 1; i++) {
    const count = bins[i]
    backgroundWeight += count
    backgroundWeighted += count * binCenter(histogram, i)
    const foregroundWeight = total - backgroundWeight
    if (backgroundWeight === 0 || foregroundWeight === 0) continue
    const backgroundMean = backgroundWeighted / backgroundWeight
    const foregroundMean =
      (weightedTotal - backgroundWeighted) / foregroundWeight
    const delta = backgroundMean - foregroundMean
    const variance = backgroundWeight * foregroundWeight * delta * delta
    if (variance > bestVariance) {
      bestVariance = variance
      bestIndex = i
    }
  }
  return binCenter(histogram, bestIndex)
}

function thresholdYen(histogram: ChannelHistogram): number {
  const { bins, binCount, total } = histogram
  if (total === 0) return histogram.domainMax / 2

  const cumulative = new Float64Array(binCount)
  const cumulativeSquares = new Float64Array(binCount)
  const reverseSquares = new Float64Array(binCount)
  let probability = 0
  let squareProbability = 0
  for (let i = 0; i < binCount; i++) {
    const p = bins[i] / total
    probability += p
    squareProbability += p * p
    cumulative[i] = probability
    cumulativeSquares[i] = squareProbability
  }
  squareProbability = 0
  for (let i = binCount - 1; i >= 0; i--) {
    const p = bins[i] / total
    squareProbability += p * p
    reverseSquares[i] = squareProbability
  }

  let bestIndex = 0
  let bestCriterion = Number.NEGATIVE_INFINITY
  for (let i = 0; i < binCount - 1; i++) {
    const classProbability = cumulative[i]
    const product = cumulativeSquares[i] * reverseSquares[i + 1]
    const classProduct = classProbability * (1 - classProbability)
    if (product <= 0 || classProduct <= 0) continue
    const criterion = -Math.log(product) + 2 * Math.log(classProduct)
    if (criterion > bestCriterion) {
      bestCriterion = criterion
      bestIndex = i
    }
  }
  return binCenter(histogram, bestIndex)
}

function thresholdTriangle(histogram: ChannelHistogram): number {
  const { bins, binCount } = histogram
  const bounds = firstAndLastNonzero(bins)
  if (!bounds) return histogram.domainMax / 2
  let low = bounds[0]
  const high = bounds[1]
  if (low === high) return binCenter(histogram, low)

  let peak = low
  for (let i = low + 1; i <= high; i++) {
    if (bins[i] > bins[peak]) peak = i
  }

  const flipped = peak - low < high - peak
  const values = flipped ? Uint32Array.from(bins).reverse() : bins
  if (flipped) {
    const originalHigh = high
    low = binCount - originalHigh - 1
    peak = binCount - peak - 1
  }

  const width = peak - low
  if (width <= 0) return binCenter(histogram, flipped ? binCount - peak - 1 : peak)
  const peakHeight = values[peak]
  const norm = Math.hypot(peakHeight, width)
  const normalizedHeight = peakHeight / norm
  const normalizedWidth = width / norm
  let bestIndex = low
  let bestDistance = Number.NEGATIVE_INFINITY
  for (let i = low; i < peak; i++) {
    const distance =
      normalizedHeight * (i - low) - normalizedWidth * values[i]
    if (distance > bestDistance) {
      bestDistance = distance
      bestIndex = i
    }
  }
  if (flipped) bestIndex = binCount - bestIndex - 1
  return binCenter(histogram, bestIndex)
}

function thresholdIsoData(histogram: ChannelHistogram): number {
  const { bins, binCount } = histogram
  let threshold = thresholdMean(histogram)
  for (let iteration = 0; iteration < 128; iteration++) {
    const split = Math.max(
      0,
      Math.min(binCount - 2, Math.floor(threshold / histogram.binWidth)),
    )
    let lowerCount = 0
    let lowerWeighted = 0
    let upperCount = 0
    let upperWeighted = 0
    for (let i = 0; i < binCount; i++) {
      const count = bins[i]
      if (i <= split) {
        lowerCount += count
        lowerWeighted += count * binCenter(histogram, i)
      } else {
        upperCount += count
        upperWeighted += count * binCenter(histogram, i)
      }
    }
    if (lowerCount === 0 || upperCount === 0) return threshold
    const next =
      (lowerWeighted / lowerCount + upperWeighted / upperCount) / 2
    if (Math.abs(next - threshold) < histogram.binWidth / 2) return next
    threshold = next
  }
  return threshold
}

export function computeAutomaticThreshold(
  histogram: ChannelHistogram,
  method: Exclude<ThresholdMethod, 'manual'>,
): number {
  switch (method) {
    case 'otsu':
      return thresholdOtsu(histogram)
    case 'yen':
      return thresholdYen(histogram)
    case 'triangle':
      return thresholdTriangle(histogram)
    case 'isodata':
      return thresholdIsoData(histogram)
    case 'mean':
      return thresholdMean(histogram)
  }
}
