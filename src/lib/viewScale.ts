import { physicalPixelSizeMicrons } from './physicalUnits'

export type ViewScaleBar = {
  label: string
  width: number
}

const TARGET_WIDTH = 110

function niceLengthAtMost(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1
  const power = Math.pow(10, Math.floor(Math.log10(value)))
  const normalized = value / power
  const multiplier = normalized >= 5 ? 5 : normalized >= 2 ? 2 : 1
  return multiplier * power
}

function formatPhysicalLength(microns: number): string {
  if (microns >= 1000) return `${microns / 1000} mm`
  return `${microns} µm`
}

function formatPixelLength(pixels: number): string {
  const rounded = pixels >= 100
    ? Math.round(pixels)
    : Math.round(pixels * 10) / 10
  return `${rounded} px`
}

export function calculateViewScaleBar(
  zoom: number,
  metadata: unknown,
): ViewScaleBar {
  const screenPixelsPerImagePixel = Math.pow(2, zoom)
  const imagePixelsAtTarget = TARGET_WIDTH / screenPixelsPerImagePixel
  const micronsPerPixel = physicalPixelSizeMicrons(metadata, 'X')

  if (micronsPerPixel) {
    const lengthMicrons = niceLengthAtMost(imagePixelsAtTarget * micronsPerPixel)
    const lengthPixels = lengthMicrons / micronsPerPixel
    return {
      label:
        `${formatPhysicalLength(lengthMicrons)} (${formatPixelLength(lengthPixels)})`,
      width: lengthPixels * screenPixelsPerImagePixel,
    }
  }

  const lengthPixels = niceLengthAtMost(imagePixelsAtTarget)
  return {
    label: `${lengthPixels} px`,
    width: lengthPixels * screenPixelsPerImagePixel,
  }
}
