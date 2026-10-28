import type { MinimalDisplayType } from '../useMinimalChannels'

const DISPLAY_TYPE_LABELS = {
  uint8: '8-bit',
  uint16: '16-bit',
  float32: '32-bit (float)',
} as const

function sourceDisplayType(
  sourcePixelType: string,
): Exclude<MinimalDisplayType, 'source'> | null {
  if (sourcePixelType === 'uint8') return 'uint8'
  if (sourcePixelType === 'uint16') return 'uint16'
  if (sourcePixelType === 'float' || sourcePixelType === 'float32') {
    return 'float32'
  }
  return null
}

export type DisplayTypeOption = { value: MinimalDisplayType; label: string }

// The view-only pixel types a split can display. The source representation
// is labelled in place ("16-bit (source)") rather than listed twice.
export function displayTypeOptions(sourcePixelType: string): DisplayTypeOption[] {
  const sourceType = sourceDisplayType(sourcePixelType)
  return [
    {
      value: 'source',
      label: sourceType
        ? `${DISPLAY_TYPE_LABELS[sourceType]} (source)`
        : `Original (${sourcePixelType})`,
    },
    ...(['uint8', 'uint16', 'float32'] as const)
      .filter((type) => type !== sourceType)
      .map((type) => ({ value: type, label: DISPLAY_TYPE_LABELS[type] })),
  ]
}
