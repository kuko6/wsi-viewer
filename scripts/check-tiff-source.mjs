// Run: node scripts/check-tiff-source.mjs
// No Electron, image fixture, or test runner needed.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { GeoTIFF, writeArrayBuffer } from 'geotiff'

const code = await readFile(
  new URL('../src/lib/imageLoaders/tiffSource.ts', import.meta.url),
  'utf8',
)
const compiled = ts.transpileModule(code, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const { createTiffSource } = await import(
  `data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`
)
function deferred() {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

const originalFetch = globalThis.fetch
let bytes = Uint8Array.from({ length: 256 }, (_, i) => i)
let gate = null
let mode = 'normal'
const requests = []
globalThis.fetch = async (_url, { headers, signal }) => {
  signal.throwIfAborted()
  const range = new Headers(headers).get('Range')
  const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(range)
  const offset = Number(first)
  const end = Math.min(Number(last), bytes.length - 1)
  requests.push(range)
  if (gate?.offset === offset) {
    const pending = gate
    pending.started.resolve()
    await pending.finished.promise
  }
  signal.throwIfAborted()
  if (mode === 'http-error') return new Response(null, { status: 503 })
  if (mode === 'full-file') return new Response(bytes, { status: 200 })
  const payload = bytes.slice(offset, end + 1)
  return new Response(mode === 'truncated' ? payload.slice(1) : payload, {
    status: 206,
    headers: {
      'Content-Range': `bytes ${mode === 'wrong-range' ? offset + 1 : offset}-${end}/${bytes.length}`,
    },
  })
}

try {
  const source = createTiffSource('viv-file://fixture/image.tif', 16)
  const read = async (offset, length, signal) =>
    new Uint8Array((await source.fetch([{ offset, length }], signal))[0])
  const expectBytes = async (offset, length) => {
    const expected = new Uint8Array(length)
    expected.set(bytes.slice(offset, offset + length))
    assert.deepEqual(await read(offset, length), expected)
  }

  // Exact 8/64 KiB-style boundaries, zero-byte reads, and EOF padding.
  await expectBytes(0, 8)
  await expectBytes(8, 8)
  await expectBytes(250, 16)
  const beforeEmpty = requests.length
  await expectBytes(0, 0)
  assert.equal(requests.length, beforeEmpty)

  // A decoder detaches its buffer; the next cached read must remain intact.
  await expectBytes(0, 8)
  const beforeCached = requests.length
  const transfer = (await source.fetch([{ offset: 0, length: 8 }]))[0]
  structuredClone(transfer, { transfer: [transfer] })
  assert.equal(transfer.byteLength, 0)
  await expectBytes(0, 8)
  assert.equal(requests.length, beforeCached)

  // Reproduced failure in GeoTIFF 2.1: cached block needed by a slow read is
  // evicted by other reads, then another fetch clears the shared eviction map.
  gate = { offset: 128, started: deferred(), finished: deferred() }
  const pending = source.fetch([{ offset: 0, length: 8 }, { offset: 128, length: 8 }])
  await gate.started.promise
  await expectBytes(16, 16)
  await expectBytes(48, 8)
  gate.finished.resolve()
  const result = await pending
  assert.deepEqual(new Uint8Array(result[0]), bytes.slice(0, 8))
  assert.deepEqual(new Uint8Array(result[1]), bytes.slice(128, 136))
  gate = null
  const beforeEvicted = requests.length
  await expectBytes(0, 8)
  assert.equal(requests.length, beforeEvicted + 1, 'LRU must evict old ranges')
  await expectBytes(64, 64)
  const beforeOversized = requests.length
  await expectBytes(64, 64)
  assert.equal(requests.length, beforeOversized + 1, 'oversized reads must not be retained')

  // Cancelling one tile must not cancel another read of the same range.
  gate = { offset: 192, started: deferred(), finished: deferred() }
  const controller = new AbortController()
  const cancelled = source.fetch([{ offset: 192, length: 8 }], controller.signal)
  const rejectsAbort = assert.rejects(cancelled, { name: 'AbortError' })
  const surviving = source.fetch([{ offset: 192, length: 8 }])
  await gate.started.promise
  controller.abort()
  gate.finished.resolve()
  await rejectsAbort
  assert.deepEqual(new Uint8Array((await surviving)[0]), bytes.slice(192, 200))
  gate = null

  for (const failure of ['http-error', 'full-file', 'wrong-range', 'truncated']) {
    mode = failure
    await assert.rejects(read(220, 8), /TIFF/)
  }
  mode = 'normal'
  await expectBytes(220, 8) // failures never poison a cache entry
  await assert.rejects(read(-1, 8), /Invalid TIFF byte range/)

  gate = { offset: 232, started: deferred(), finished: deferred() }
  const closing = assert.rejects(read(232, 8), { name: 'AbortError' })
  await gate.started.promise
  source.close()
  gate.finished.resolve()
  await closing
  await assert.rejects(read(220, 8), { name: 'AbortError' })
  gate = null

  // Real GeoTIFF parser/reader, including initial 1024-byte read past EOF.
  bytes = new Uint8Array(writeArrayBuffer(new Uint8Array([1, 2, 3, 4]), {
    width: 2, height: 2, BitsPerSample: [8], SamplesPerPixel: 1,
  }))
  const tiff = await GeoTIFF.fromSource(createTiffSource('viv-file://fixture/small.tif', 16))
  try {
    const image = await tiff.getImage()
    assert.deepEqual(Array.from((await image.readRasters())[0]), [1, 2, 3, 4])
  } finally {
    tiff.close()
  }
  console.log('TIFF source checks passed: eviction, boundaries, transfer, cancellation, HTTP errors, real TIFF')
} finally {
  globalThis.fetch = originalFetch
}
