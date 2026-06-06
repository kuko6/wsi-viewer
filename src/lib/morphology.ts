// In-memory grayscale morphology — a *view* filter. Like buildDowncastLoader
// (src/lib/downcast.ts) we wrap each pyramid level so getTile / getRaster run a
// neighborhood min/max (erode/dilate/open/close) or a pointwise threshold over
// the returned tile before it reaches Viv. Only the configured channel is
// transformed; every other channel passes straight through untouched. Unlike
// downcast we keep the source `dtype` — morphology preserves the value range, it
// doesn't rescale.
//
// Because getTile only ever sees a single tile, the neighborhood pass
// replicate-pads at the tile borders, so erode/dilate/open/close leave thin
// seams along the (~256px) tile grid. Acceptable for a basic viewer filter;
// threshold is pointwise and seam-free. A future improvement could fetch
// neighbor-tile halos to make the neighborhood ops seamless.

export type MorphologyOp = 'erode' | 'dilate' | 'open' | 'close' | 'threshold'

export type MorphologyConfig = {
  // Target channel (matched against selection.c); other channels pass through.
  channel: number
  op: MorphologyOp
  // Square structuring-element radius for erode/dilate/open/close (>= 1).
  radius: number
  // Threshold cutoff in display-domain units (threshold op only).
  threshold: number
  // Value written for "on" pixels by threshold (the display domain max, e.g.
  // 255 after downcast, 65535 for uint16, 1 for float).
  domainMax: number
}

type Tile = { data: ArrayLike<number>; width: number; height: number }

type LoaderLevel = {
  getTile: (args: any) => Promise<Tile>
  getRaster: (args: any) => Promise<Tile>
  [key: string]: unknown
}

// Separable box min/max: a square structuring element is the composition of a
// horizontal then a vertical 1-D window, so erosion (min) / dilation (max) over
// the square reduce to two O((2r+1)) passes instead of one O((2r+1)^2) pass.
// Edges replicate the nearest in-tile pixel (window clamps to [0, w-1]/[0, h-1]).
function boxMinMax(
  src: Float64Array,
  w: number,
  h: number,
  r: number,
  isMax: boolean,
): Float64Array {
  const horiz = new Float64Array(w * h)
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      const x0 = x - r < 0 ? 0 : x - r
      const x1 = x + r > w - 1 ? w - 1 : x + r
      let acc = src[row + x0]
      for (let xx = x0 + 1; xx <= x1; xx++) {
        const v = src[row + xx]
        if (isMax ? v > acc : v < acc) acc = v
      }
      horiz[row + x] = acc
    }
  }
  const out = new Float64Array(w * h)
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      const y0 = y - r < 0 ? 0 : y - r
      const y1 = y + r > h - 1 ? h - 1 : y + r
      let acc = horiz[y0 * w + x]
      for (let yy = y0 + 1; yy <= y1; yy++) {
        const v = horiz[yy * w + x]
        if (isMax ? v > acc : v < acc) acc = v
      }
      out[y * w + x] = acc
    }
  }
  return out
}

function applyOp(
  src: Float64Array,
  w: number,
  h: number,
  cfg: MorphologyConfig,
): Float64Array {
  const r = Math.max(1, Math.floor(cfg.radius))
  switch (cfg.op) {
    case 'erode':
      return boxMinMax(src, w, h, r, false)
    case 'dilate':
      return boxMinMax(src, w, h, r, true)
    // open = erode then dilate (removes small bright speckles)
    case 'open':
      return boxMinMax(boxMinMax(src, w, h, r, false), w, h, r, true)
    // close = dilate then erode (fills small dark holes)
    case 'close':
      return boxMinMax(boxMinMax(src, w, h, r, true), w, h, r, false)
    case 'threshold': {
      const out = new Float64Array(w * h)
      const t = cfg.threshold
      const on = cfg.domainMax
      for (let i = 0; i < src.length; i++) out[i] = src[i] >= t ? on : 0
      return out
    }
  }
}

export function buildMorphologyLoader(original: any[], cfg: MorphologyConfig): any[] {
  return original.map((level) => wrapLevel(level as LoaderLevel, cfg))
}

function wrapLevel(level: LoaderLevel, cfg: MorphologyConfig): LoaderLevel {
  const convert = (raw: Tile, channelIdx: number): Tile => {
    if (channelIdx !== cfg.channel) return raw
    const w = raw.width
    const h = raw.height
    // Bail on empty/short tiles (e.g. the one-frame post-swap window) or any
    // tile whose buffer isn't a plain single-sample w*h grid — better to show
    // the untransformed pixels than to corrupt an unexpected layout.
    if (w <= 0 || h <= 0 || raw.data.length !== w * h) return raw
    const srcArr = raw.data
    const src = new Float64Array(srcArr.length)
    for (let i = 0; i < srcArr.length; i++) src[i] = srcArr[i]
    const res = applyOp(src, w, h, cfg)
    // Preserve the source dtype: allocate the same typed-array kind.
    const Ctor = (srcArr as unknown as { constructor: new (n: number) => ArrayLike<number> })
      .constructor
    const out = new Ctor(srcArr.length) as unknown as { [i: number]: number }
    for (let i = 0; i < res.length; i++) out[i] = res[i]
    return { data: out as unknown as ArrayLike<number>, width: w, height: h }
  }

  // Mirror the source level's surface but override the two readers. dtype is
  // forwarded unchanged (Object.create keeps it on the prototype).
  const wrapper = Object.create(level) as LoaderLevel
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
