import openJpegFactory from '@cornerstonejs/codec-openjpeg/decodewasmjs'
import openJpegWasmUrl from '@cornerstonejs/codec-openjpeg/decodewasm?url'

interface TiffFileDirectory {
  BitsPerSample?: number[]
  PlanarConfiguration?: number
  SamplesPerPixel?: number
}

let openJpegPromise: ReturnType<typeof openJpegFactory> | null = null

function getOpenJpeg() {
  if (!openJpegPromise) {
    openJpegPromise = openJpegFactory({
      locateFile: (path) =>
        path.endsWith('.wasm') ? openJpegWasmUrl : path,
      // OpenJPEG reports header progress through stdout for every tile.
      // Keep routine codec chatter out of the renderer console.
      print: () => undefined,
    })
  }
  return openJpegPromise
}

export default class Jpeg2000Decoder {
  async decode(
    fileDirectory: TiffFileDirectory,
    buffer: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    const openJpeg = await getOpenJpeg()
    const decoder = new openJpeg.J2KDecoder()

    try {
      decoder
        .getEncodedBuffer(buffer.byteLength)
        .set(new Uint8Array(buffer))
      decoder.decode()

      const frameInfo = decoder.getFrameInfo()
      const bitsPerSample = fileDirectory.BitsPerSample?.[0]
      const samplesPerTile =
        fileDirectory.PlanarConfiguration === 2
          ? 1
          : (fileDirectory.SamplesPerPixel ?? 1)

      if (
        frameInfo.width <= 0 ||
        frameInfo.height <= 0 ||
        frameInfo.componentCount !== samplesPerTile ||
        (bitsPerSample !== undefined &&
          frameInfo.bitsPerSample !== bitsPerSample)
      ) {
        throw new Error(
          `JPEG 2000 tile metadata does not match TIFF tags ` +
            `(decoded ${frameInfo.width}x${frameInfo.height}, ` +
            `${frameInfo.componentCount} components, ` +
            `${frameInfo.bitsPerSample} bits)`,
        )
      }

      const decoded = decoder.getDecodedBuffer()
      const expectedLength =
        frameInfo.width *
        frameInfo.height *
        frameInfo.componentCount *
        Math.ceil(frameInfo.bitsPerSample / 8)
      if (decoded.byteLength !== expectedLength) {
        throw new Error(
          `JPEG 2000 decoder returned ${decoded.byteLength} bytes; ` +
            `expected ${expectedLength}`,
        )
      }

      return (decoded.buffer as ArrayBuffer).slice(
        decoded.byteOffset,
        decoded.byteOffset + decoded.byteLength,
      )
    } finally {
      decoder.delete()
    }
  }
}
