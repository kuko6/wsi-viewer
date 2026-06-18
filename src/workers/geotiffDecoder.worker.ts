import { addDecoder, getDecoder } from 'geotiff'
import Jpeg2000Decoder from '../lib/imageLoaders/jpeg2000Decoder'

interface DecodeRequest {
  id: number
  fileDirectory: Record<string, unknown>
  buffer: ArrayBuffer
}

interface DecoderWorkerScope {
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<DecodeRequest>) => void,
  ): void
  postMessage(message: unknown, transfer: Transferable[]): void
}

const workerScope = self as unknown as DecoderWorkerScope

// GeoTIFF.js serializes its stock decoder registry into the default workers,
// so renderer-side addDecoder() calls cannot extend them. Register JPEG 2000
// inside this worker while leaving all of GeoTIFF.js's built-in codecs intact.
addDecoder(34712, () => Promise.resolve(Jpeg2000Decoder))

workerScope.addEventListener('message', async (event) => {
  const { id, fileDirectory, buffer } = event.data
  const decoder = await getDecoder(fileDirectory)
  const decoded = await decoder.decode(fileDirectory, buffer)
  workerScope.postMessage({ decoded, id }, [decoded])
})
