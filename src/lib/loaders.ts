import {
  registerDroppedResource,
  releaseLocalResource,
} from './localResources'
import { loadBitmap } from './imageLoaders/bitmap'
import {
  isOpenSlideImageName,
  loadOpenSlide,
} from './imageLoaders/openSlide'
import { loadLocalOmeZarr } from './imageLoaders/omeZarr'
import { loadTiff } from './imageLoaders/tiff'
import type { ImageSource } from './imageLoaders/types'
import { sourceName } from './imageLoaders/utils'

export type { ImageSource } from './imageLoaders/types'
export { isOpenSlideImageName } from './imageLoaders/openSlide'

type ImageKind = 'bitmap' | 'zarr' | 'openslide' | 'tiff'

function extensionKind(name: string): ImageKind {
  const lower = name.toLowerCase()
  if (
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg')
  ) {
    return 'bitmap'
  }
  if (
    lower.endsWith('.ome.zarr') ||
    lower.endsWith('.zarr')
  ) {
    return 'zarr'
  }
  if (isOpenSlideImageName(lower)) return 'openslide'
  return 'tiff'
}

function attachRegistrationRelease(
  loader: unknown[],
  registrationId: string,
) {
  const disposableLoader = loader as typeof loader & {
    dispose?: () => void | Promise<void>
  }
  const previousDispose = disposableLoader.dispose
  let released = false
  Object.defineProperty(disposableLoader, 'dispose', {
    configurable: true,
    value() {
      previousDispose?.call(disposableLoader)
      if (released) return
      released = true
      releaseLocalResource(registrationId)
    },
  })
}

async function loadResolvedImage(source: ImageSource) {
  const kind = extensionKind(sourceName(source))
  if (kind === 'bitmap') return loadBitmap(source)
  if (kind === 'zarr') {
    if (source instanceof File || source.kind !== 'zarr') {
      throw new Error(
        'OME-Zarr must be opened as a local dataset directory',
      )
    }
    return loadLocalOmeZarr(source)
  }
  if (kind === 'openslide') {
    if (source instanceof File || source.kind !== 'file') {
      throw new Error(
        'OpenSlide images must be opened from local disk',
      )
    }
    return loadOpenSlide(source)
  }
  return loadTiff(source)
}

export async function loadImage(source: ImageSource) {
  const registered =
    source instanceof File
      ? await registerDroppedResource(source)
      : source
  const resolvedSource = registered ?? source
  try {
    const result = await loadResolvedImage(resolvedSource)
    if (registered) {
      attachRegistrationRelease(result.data, registered.id)
    }
    return result
  } catch (error) {
    if (registered) releaseLocalResource(registered.id)
    throw error
  }
}
