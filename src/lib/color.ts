// Channels whose `Name` matches one of these are assigned the canonical RGB
// colour and a [0, 255] contrast range at load time. Lets plain RGB TIFFs
// (channels named "Red"/"Green"/"Blue") come up showing the right colour
// without the user having to set each channel by hand.
export const NAMED_CHANNEL_COLORS: Record<string, [number, number, number]> = {
  Red: [255, 0, 0],
  Green: [0, 255, 0],
  Blue: [0, 0, 255],
}

// Default channel colors used when the OME metadata doesn't specify one.
export const COLOR_PALETTE: [number, number, number][] = [
  [0, 0, 255],
  [0, 255, 0],
  [255, 0, 255],
  [255, 255, 0],
  [255, 128, 0],
  [0, 255, 255],
  [255, 255, 255],
  [255, 0, 0],
]

export function hexToRgb(hex: string): [number, number, number] {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex)
  if (!result) return [255, 255, 255]
  return [
    Number.parseInt(result[1], 16),
    Number.parseInt(result[2], 16),
    Number.parseInt(result[3], 16),
  ]
}

export function rgbToHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}
