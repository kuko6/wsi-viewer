import type { ImageSource } from './types'

export function sourceName(source: ImageSource): string {
  return source.name
}

function decodeMaybeUriComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function basenameFromPathish(value: string): string {
  const decoded = decodeMaybeUriComponent(value)
  return decoded.split(/[\\/]/).pop() || decoded || 'unknown'
}

export function stripImageExtension(fileName: string): string {
  return fileName
    .replace(/\.(?:ome\.)?(?:tiff?|zarr)$/i, '')
    .replace(
      /\.(?:png|jpe?g|avs|bif|czi|dcm|mrxs|ndpi|scn|svs|svslide|vms|vmu)$/i,
      '',
    )
}
