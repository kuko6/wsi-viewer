import type { LocalResourceRegistration } from './localResources'

export type ImageDirectoryEntry = {
  kind: 'file' | 'zarr'
  id: string
  name: string
  relativePath: string
}

export type ImageDirectoryListing = {
  id: string
  name: string
  entries: ImageDirectoryEntry[]
  truncated: boolean
}

export type ImageDirectoryDragPayload = {
  directoryId: string
  entryId: string
}

export const IMAGE_DIRECTORY_ENTRY_DRAG_MIME =
  'application/x-viv-image-directory-entry'

export function encodeImageDirectoryDragPayload(
  payload: ImageDirectoryDragPayload,
): string {
  return JSON.stringify(payload)
}

export function decodeImageDirectoryDragPayload(
  value: string,
): ImageDirectoryDragPayload | null {
  try {
    const parsed = JSON.parse(value) as Partial<ImageDirectoryDragPayload>
    return typeof parsed.directoryId === 'string' &&
      typeof parsed.entryId === 'string'
      ? { directoryId: parsed.directoryId, entryId: parsed.entryId }
      : null
  } catch {
    return null
  }
}

function access() {
  if (!window.imageDirectory) {
    throw new Error('Image folder browsing is not available in this window')
  }
  return window.imageDirectory
}

export function pickImageDirectory(): Promise<ImageDirectoryListing | null> {
  return access().pick()
}

export function openImageDirectoryEntry(
  directoryId: string,
  entryId: string,
): Promise<LocalResourceRegistration> {
  return access().openEntry(directoryId, entryId)
}

export function closeImageDirectory(directoryId: string): Promise<void> {
  return access().close(directoryId)
}
