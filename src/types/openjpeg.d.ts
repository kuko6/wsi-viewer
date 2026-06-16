declare module '@cornerstonejs/codec-openjpeg/decodewasmjs' {
  interface OpenJpegFrameInfo {
    width: number
    height: number
    bitsPerSample: number
    componentCount: number
    isSigned: boolean
  }

  interface OpenJpegDecoder {
    getEncodedBuffer(length: number): Uint8Array
    getDecodedBuffer(): Uint8ClampedArray
    getFrameInfo(): OpenJpegFrameInfo
    decode(): void
    delete(): void
  }

  interface OpenJpegModule {
    J2KDecoder: new () => OpenJpegDecoder
  }

  interface OpenJpegOptions {
    locateFile?: (path: string, prefix: string) => string
    print?: (...args: unknown[]) => void
    printErr?: (...args: unknown[]) => void
  }

  const factory: (
    options?: OpenJpegOptions,
  ) => Promise<OpenJpegModule>
  export default factory
}
