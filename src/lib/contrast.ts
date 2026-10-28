// Sample a typed-array raster and return [low, high] percentile values.
// Sub-samples for speed on large rasters.
export function percentileRange(
  data: ArrayLike<number>,
  loPct: number,
  hiPct: number,
): [number, number] {
  const N = data.length
  if (N === 0) return [0, 1]
  const TARGET = 50000
  const stride = Math.max(1, Math.floor(N / TARGET))
  const samples: number[] = []
  for (let i = 0; i < N; i += stride) samples.push(data[i])
  samples.sort((a, b) => a - b)
  const lo = samples[Math.max(0, Math.floor(samples.length * loPct))]
  const hi = samples[Math.min(samples.length - 1, Math.floor(samples.length * hiPct))]
  return [lo, Math.max(hi, lo + 1)]
}

export function getDomainMax(pixelType: string): number {
  const normalized = pixelType.toLowerCase()
  if (normalized === 'uint8') return 255
  if (normalized === 'uint16') return 65535
  if (
    normalized === 'float' ||
    normalized === 'double' ||
    normalized === 'float32' ||
    normalized === 'float64'
  ) {
    return 1
  }
  return 65535
}
