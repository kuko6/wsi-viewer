type ImageMetadata = {
  Pixels?: {
    PhysicalSizeX?: unknown
    PhysicalSizeXUnit?: unknown
    PhysicalSizeY?: unknown
    PhysicalSizeYUnit?: unknown
  }
}

function unitToMicrons(value: number, unit: unknown): number | null {
  if (!Number.isFinite(value) || value <= 0) return null
  const normalized = typeof unit === 'string'
    ? unit.trim().toLowerCase().replace('μ', 'µ')
    : 'µm'
  if (
    normalized === 'µm' ||
    normalized === 'um' ||
    normalized === 'micrometer' ||
    normalized === 'micrometre'
  ) {
    return value
  }
  if (
    normalized === 'nm' ||
    normalized === 'nanometer' ||
    normalized === 'nanometre'
  ) {
    return value / 1000
  }
  if (
    normalized === 'mm' ||
    normalized === 'millimeter' ||
    normalized === 'millimetre'
  ) {
    return value * 1000
  }
  return null
}

export function physicalPixelSizeMicrons(
  metadata: unknown,
  axis: 'X' | 'Y',
): number | null {
  const pixels = (metadata as ImageMetadata | null | undefined)?.Pixels
  const raw = Number(pixels?.[`PhysicalSize${axis}`])
  return unitToMicrons(raw, pixels?.[`PhysicalSize${axis}Unit`])
}
