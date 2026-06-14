import type { LocalResourceRegistration } from '../localResources'

export type ImageSource = File | LocalResourceRegistration

export type PixelTile = {
  data: Uint8Array
  width: number
  height: number
}

export type OmeChannel = {
  Name?: string
  Color?: [number, number, number, number?]
}

export type OmePixels = {
  Channels?: OmeChannel[]
  SizeC?: number
  Type?: string
  [key: string]: unknown
}

export type OmeLikeMetadata = {
  Pixels?: OmePixels
  [key: string]: unknown
}
