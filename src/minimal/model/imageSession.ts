import { releaseLoaderArray } from '../../lib/imageLifecycle'
import { loadImage, type ImageSource } from '../../lib/loaders'

type LoadedImageResult = Awaited<ReturnType<typeof loadImage>>

export type ImageSession = {
  id: string
  loader: LoadedImageResult['data']
  metadata: unknown
  fileName: string
  loadTime: number
}

export async function openImageSession(
  source: ImageSource,
): Promise<ImageSession> {
  const startedAt = performance.now()
  const result = await loadImage(source)
  return {
    id: crypto.randomUUID(),
    loader: result.data,
    metadata: result.metadata,
    fileName: source.name,
    loadTime: performance.now() - startedAt,
  }
}

export function disposeImageSession(session: ImageSession) {
  releaseLoaderArray(session.loader)
}
