export type LocalFileRegistration = {
  kind: 'file'
  id: string
  url: string
  name: string
}

export type LocalZarrRegistration = {
  kind: 'zarr'
  id: string
  url: string
  name: string
}

export type LocalResourceRegistration =
  | LocalFileRegistration
  | LocalZarrRegistration

export async function registerDroppedResource(
  file: File,
): Promise<LocalResourceRegistration | null> {
  return window.localFileAccess?.register(file) ?? null
}

export function releaseLocalResource(id: string) {
  void window.localFileAccess?.release(id)
}
