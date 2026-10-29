type ByteRange = { offset: number; length: number }

// GeoTIFF 2.1's BlockedSource clears a shared eviction buffer while other reads
// still need it, and reads one block too far at exact block boundaries. Using
// GeoTIFF.fromSource keeps its TIFF parsing/decoding but bypasses that cache.
// Each request owns its bytes; eviction only removes completed cache entries.
export function createTiffSource(
  url: string,
  cacheLimitBytes = 16 * 1024 * 1024,
) {
  const cache = new Map<string, ArrayBuffer>()
  let cacheBytes = 0
  const lifetime = new AbortController()

  const read = async ({ offset, length }: ByteRange, signal: AbortSignal) => {
    signal.throwIfAborted()
    if (
      !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(length) || length < 0 ||
      !Number.isSafeInteger(offset + length)
    ) {
      throw new Error('Invalid TIFF byte range')
    }
    if (length === 0) return new ArrayBuffer(0)
    const key = `${offset}:${length}`
    let bytes = cache.get(key)
    if (bytes) {
      cache.delete(key)
      cache.set(key, bytes)
    } else {
      const response = await fetch(url, {
        headers: { Range: `bytes=${offset}-${offset + length - 1}` },
        signal,
      })
      // Never accept a full-file response: a missing Range implementation
      // must not quietly load a whole WSI into memory.
      if (response.status !== 206) {
        await response.body?.cancel()
        throw new Error(`TIFF range read failed (HTTP ${response.status})`)
      }
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
        response.headers.get('Content-Range') ?? '',
      )
      const total = Number(range?.[3])
      const end = Math.min(offset + length, total) - 1
      if (
        !range || !Number.isSafeInteger(total) || total <= offset ||
        Number(range[1]) !== offset || Number(range[2]) !== end
      ) {
        await response.body?.cancel()
        throw new Error('Invalid TIFF Content-Range response')
      }
      bytes = await response.arrayBuffer()
      signal.throwIfAborted()
      if (bytes.byteLength !== end - offset + 1) {
        throw new Error('Truncated TIFF range response')
      }
      if (bytes.byteLength <= cacheLimitBytes) {
        // Concurrent identical reads may both finish. Replace, don't count
        // their common cache key twice. Signals are never shared between reads.
        cacheBytes -= cache.get(key)?.byteLength ?? 0
        cache.delete(key)
        while (cacheBytes + bytes.byteLength > cacheLimitBytes) {
          const oldest = cache.entries().next().value
          if (!oldest) break
          cache.delete(oldest[0])
          cacheBytes -= oldest[1].byteLength
        }
        cache.set(key, bytes)
        cacheBytes += bytes.byteLength
      }
    }
    // Decoder workers transfer/detach their input buffer. Give every caller
    // its own copy, and zero-pad short EOF reads as GeoTIFF's parser expects
    // (its initial header/IFD requests can extend beyond a small file).
    const result = new Uint8Array(length)
    result.set(new Uint8Array(bytes))
    return result.buffer
  }

  return {
    fetch: (ranges: ByteRange[], signal?: AbortSignal) => {
      const readSignal = signal
        ? AbortSignal.any([lifetime.signal, signal])
        : lifetime.signal
      return Promise.all(ranges.map((range) => read(range, readSignal)))
    },
    close: () => {
      lifetime.abort()
      cache.clear()
      cacheBytes = 0
    },
  }
}
