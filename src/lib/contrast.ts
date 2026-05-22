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

// Pull a low-res raster for each channel and derive an initial contrast
// window from the 1st / 99.9th percentiles.
export async function estimateContrastLimits(
  loader: any[],
  sizeC: number,
  domainMax: number,
): Promise<[number, number][]> {
  const lowest = loader[loader.length - 1]
  const out: [number, number][] = []
  for (let c = 0; c < sizeC; c++) {
    try {
      const raster = await lowest.getRaster({ selection: { t: 0, c, z: 0 } })
      out.push(percentileRange(raster.data, 0.01, 0.999))
    } catch (e) {
      console.warn(`auto-contrast failed for channel ${c}:`, e)
      out.push([0, domainMax])
    }
  }
  return out
}

export function getDomainMax(pixelType: string): number {
  if (pixelType === 'uint8') return 255
  if (pixelType === 'uint16') return 65535
  if (pixelType === 'float' || pixelType === 'double') return 1
  return 65535
}
