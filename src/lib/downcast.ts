// In-memory display-type conversion. Wraps each pyramid level so getTile /
// getRaster return the requested typed array with the per-channel contrast
// window mapped to the target type's display domain. The underlying loader is
// untouched — we never mutate it, just produce a wrapper array that mirrors
// its structure (shape, labels, tileSize, meta) and forwards everything else.
//
// Callers snapshot the contrast windows when conversion is selected. The
// rendering path then uses the chosen uint8, uint16, or float32 type and its
// canonical display domain. Returning to the source unwraps the loader; every
// conversion is reversible because wrappers reference the source rather than
// copying or mutating it.

type LoaderLevel = {
  shape: number[]
  labels: string[]
  dtype: string
  tileSize?: number
  meta?: unknown
  getTile: (args: any) => Promise<{ data: ArrayLike<number>; width: number; height: number }>
  getRaster: (args: any) => Promise<{ data: ArrayLike<number>; width: number; height: number }>
  [key: string]: unknown
}

export type DowncastWindow = {
  min: number
  max: number
}

export type DisplayPixelType = 'uint8' | 'uint16' | 'float32'

const DISPLAY_TYPE_INFO = {
  uint8: { dtype: 'Uint8', domainMax: 255 },
  uint16: { dtype: 'Uint16', domainMax: 65535 },
  float32: { dtype: 'Float32', domainMax: 1 },
} as const

export function displayPixelTypeDomainMax(type: DisplayPixelType): number {
  return DISPLAY_TYPE_INFO[type].domainMax
}

// `windows[c]` is the contrast window for channel c at the moment of toggle.
// Channels outside the array (or `null`) get a passthrough scale [0, max].
export function buildDowncastLoader(
  original: any[],
  windows: (DowncastWindow | null)[],
): any[] {
  return buildDisplayTypeLoader(original, windows, 'uint8')
}

export function buildDisplayTypeLoader<T>(
  original: T[],
  windows: (DowncastWindow | null)[],
  targetType: DisplayPixelType,
): T[] {
  // Look up the channel axis once per level; OME/Multi loaders both expose
  // .labels in the same shape (['t','c','z','y','x']).
  return original.map((level) =>
    wrapLevel(level as unknown as LoaderLevel, windows, targetType) as T,
  )
}

function wrapLevel(
  level: LoaderLevel,
  windows: (DowncastWindow | null)[],
  targetType: DisplayPixelType,
): LoaderLevel {
  const target = DISPLAY_TYPE_INFO[targetType]
  const convert = (
    raw: { data: ArrayLike<number>; width: number; height: number },
    channelIdx: number,
  ) => {
    const win = windows[channelIdx] ?? null
    const min = win ? win.min : 0
    const max = win ? win.max : target.domainMax
    const span = max - min
    const out =
      targetType === 'uint8'
        ? new Uint8Array(raw.data.length)
        : targetType === 'uint16'
          ? new Uint16Array(raw.data.length)
          : new Float32Array(raw.data.length)
    if (span <= 0) {
      // Degenerate window — emit black so the channel doesn't render as a
      // solid color from undefined arithmetic.
      return { data: out, width: raw.width, height: raw.height }
    }
    const scale = target.domainMax / span
    // Pull the source data once into a fast path; ArrayLike covers TypedArray.
    const src = raw.data as unknown as { length: number; [i: number]: number }
    for (let i = 0; i < src.length; i++) {
      let v = (src[i] - min) * scale
      if (v < 0) v = 0
      else if (v > target.domainMax) v = target.domainMax
      out[i] = v
    }
    return { data: out, width: raw.width, height: raw.height }
  }

  // Build a fresh object that mirrors the source level's surface but with
  // overridden getters and dtype. We forward all other properties so the
  // loader's own caches/state stay reachable for the original code path.
  const wrapper = Object.create(level) as LoaderLevel
  Object.defineProperty(wrapper, 'dtype', {
    value: target.dtype,
    enumerable: true,
  })
  Object.defineProperty(wrapper, 'getTile', {
    value: async (args: any) => {
      const channelIdx = args?.selection?.c ?? 0
      const raw = await level.getTile(args)
      return convert(raw, channelIdx)
    },
    enumerable: true,
  })
  Object.defineProperty(wrapper, 'getRaster', {
    value: async (args: any) => {
      const channelIdx = args?.selection?.c ?? 0
      const raw = await level.getRaster(args)
      return convert(raw, channelIdx)
    },
    enumerable: true,
  })
  return wrapper
}
