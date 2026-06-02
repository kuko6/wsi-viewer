// In-memory uint16 -> uint8 downcast. Wraps each pyramid level so getTile /
// getRaster return Uint8Array data with the per-channel contrast window
// [min, max] mapped to [0, 255]. The underlying loader is untouched — we
// never mutate it, just produce a wrapper array that mirrors its structure
// (shape, labels, tileSize, meta) and forwards everything else.
//
// We snapshot the contrast windows at the moment of toggle. After downcast
// the rendering path is fully uint8 (lower texture VRAM, faster GPU sample),
// and the contrast UI clamps to [0, 255]. Toggling back unwraps to the
// original loader; both states are reversible because the wrapper holds a
// reference to the source loader, not a copy.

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

// `windows[c]` is the contrast window for channel c at the moment of toggle.
// Channels outside the array (or `null`) get a passthrough scale [0, max].
export function buildDowncastLoader(
  original: any[],
  windows: (DowncastWindow | null)[],
): any[] {
  // Look up the channel axis once per level; OME/Multi loaders both expose
  // .labels in the same shape (['t','c','z','y','x']).
  return original.map((level) => wrapLevel(level as LoaderLevel, windows))
}

function wrapLevel(
  level: LoaderLevel,
  windows: (DowncastWindow | null)[],
): LoaderLevel {
  const convert = (
    raw: { data: ArrayLike<number>; width: number; height: number },
    channelIdx: number,
  ) => {
    const win = windows[channelIdx] ?? null
    const min = win ? win.min : 0
    const max = win ? win.max : 255
    const span = max - min;
    const out = new Uint8Array(raw.data.length)
    if (span <= 0) {
      // Degenerate window — emit black so the channel doesn't render as a
      // solid color from undefined arithmetic.
      return { data: out, width: raw.width, height: raw.height }
    }
    const scale = 255 / span
    // Pull the source data once into a fast path; ArrayLike covers TypedArray.
    const src = raw.data as unknown as { length: number; [i: number]: number }
    for (let i = 0; i < src.length; i++) {
      let v = (src[i] - min) * scale
      if (v < 0) v = 0
      else if (v > 255) v = 255
      out[i] = v | 0
    }
    return { data: out, width: raw.width, height: raw.height }
  }

  // Build a fresh object that mirrors the source level's surface but with
  // overridden getters and dtype. We forward all other properties so the
  // loader's own caches/state stay reachable for the original code path.
  const wrapper = Object.create(level) as LoaderLevel
  Object.defineProperty(wrapper, 'dtype', { value: 'Uint8', enumerable: true })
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
