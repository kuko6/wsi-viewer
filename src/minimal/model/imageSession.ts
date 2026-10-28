import { releaseLoaderArray } from '../../lib/imageLifecycle'
import { loadImage, type ImageSource } from '../../lib/loaders'

type LoadedImageResult = Awaited<ReturnType<typeof loadImage>>

export type ImageSession = {
  id: string
  loader: LoadedImageResult['data']
  metadata: unknown
  fileName: string
  loadTime: number
  analysis: {
    signal: AbortSignal
    abort: () => void
  }
}

export async function openImageSession(
  source: ImageSource,
): Promise<ImageSession> {
  const startedAt = performance.now()
  const result = await loadImage(source)
  const analysisController = new AbortController()
  return {
    id: crypto.randomUUID(),
    loader: result.data,
    metadata: result.metadata,
    fileName: source.name,
    loadTime: performance.now() - startedAt,
    analysis: {
      signal: analysisController.signal,
      abort: () => analysisController.abort(),
    },
  }
}

export function disposeImageSession(session: ImageSession) {
  session.analysis.abort()
  releaseLoaderArray(session.loader)
}
