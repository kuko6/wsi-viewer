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

function isAbortError(error: unknown) {
  return (
    error === '__vivSignalAborted' ||
    (error instanceof DOMException && error.name === 'AbortError')
  )
}

// Pull a low-res raster for each channel and derive an initial contrast
// window from the 1st / 99.9th percentiles. Takes just the lowest pyramid
// level rather than the full loader array — V8 keeps async-function
// parameters alive across awaits, so passing the whole array would pin every
// pyramid level (and through them the GeoTIFF source) for the entire 18-channel
// loop, even after the user closes the image. The abort signal stops the
// remaining channel reads immediately on image close/replace.
export async function estimateContrastLimits(
  lowest: any,
  sizeC: number,
  domainMax: number,
  signal?: AbortSignal,
): Promise<[number, number][]> {
  const out: [number, number][] = []
  for (let c = 0; c < sizeC; c++) {
    if (signal?.aborted) throw new DOMException('Contrast estimation aborted', 'AbortError')
    try {
      const raster = await lowest.getRaster({ selection: { t: 0, c, z: 0 }, signal })
      if (signal?.aborted) throw new DOMException('Contrast estimation aborted', 'AbortError')
      out.push(percentileRange(raster.data, 0.01, 0.999))
    } catch (e) {
      if (signal?.aborted || isAbortError(e)) throw e
      console.warn(`auto-contrast failed for channel ${c}:`, e)
      out.push([0, domainMax])
    }
  }
  return out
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
