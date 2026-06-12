import { app, ipcMain } from 'electron'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import path from 'node:path'

type OpenSlideInfo = {
  handleId: string
  levelDimensions: [number, number][]
  levelDownsamples: number[]
  mppX?: number
  mppY?: number
  vendor?: string
}

type SidecarResponse = {
  ok: boolean
  error?: string
  payloadLength?: number
  result?: unknown
}

type PendingRequest = {
  resolve: (value: { response: SidecarResponse; payload: Buffer }) => void
  reject: (error: Error) => void
  timeout: ReturnType<typeof setTimeout>
}

const MAX_HEADER_BYTES = 1024 * 1024
const MAX_TILE_BYTES = 3 * 256 * 256
const SIDECAR_REQUEST_TIMEOUT_MS = 2 * 60 * 1000

// Keep this list aligned with src/lib/loaders.ts. TIFF stays on Viv's
// metadata-preserving reader; these distinct OpenSlide extensions always use
// the native sidecar. Some formats use companion files, which OpenSlide
// resolves relative to the selected index file.
export const OPENSLIDE_EXTENSIONS = [
  'avs',
  'bif',
  'czi',
  'dcm',
  'mrxs',
  'ndpi',
  'scn',
  'svs',
  'svslide',
  'vms',
  'vmu',
] as const

function isOpenSlidePath(filePath: string): boolean {
  const lower = filePath.toLowerCase()
  return OPENSLIDE_EXTENSIONS.some((extension) =>
    lower.endsWith(`.${extension}`),
  )
}

function executablePath(): string {
  const configured = process.env.OPENSLIDE_SIDECAR
  if (configured) return configured
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'open-slide', 'open-slide')
  }
  return path.join(
    process.env.APP_ROOT ?? app.getAppPath(),
    'sidecar',
    'dist',
    'open-slide',
    'open-slide',
  )
}

class OpenSlideManager {
  private child: ChildProcessWithoutNullStreams | null = null
  private buffer = Buffer.alloc(0)
  private pending: PendingRequest | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private handles = new Set<string>()

  private ensureChild(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed) return this.child
    const child = spawn(executablePath(), [], { stdio: ['pipe', 'pipe', 'pipe'] })
    this.child = child
    this.buffer = Buffer.alloc(0)
    child.stdout.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      this.consumeResponse()
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      console.warn(`[open-slide] ${chunk.trimEnd()}`)
    })
    child.on('error', (error) => {
      const detail =
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? 'OpenSlide runtime is unavailable. Run npm run build:sidecar before opening OpenSlide images.'
          : error.message
      this.failChild(child, new Error(detail))
    })
    child.on('exit', (code, signal) => {
      this.failChild(
        child,
        new Error(`OpenSlide sidecar exited (${signal ?? code ?? 'unknown'})`),
      )
    })
    return child
  }

  private failChild(
    source: ChildProcessWithoutNullStreams,
    error: Error,
  ) {
    if (this.child !== source) return
    const child = this.child
    if (this.pending) clearTimeout(this.pending.timeout)
    this.pending?.reject(error)
    this.pending = null
    this.child = null
    this.buffer = Buffer.alloc(0)
    this.handles.clear()
    if (child && !child.killed) child.kill()
  }

  private consumeResponse() {
    const child = this.child
    if (!child || !this.pending || this.buffer.length < 4) return
    const headerLength = this.buffer.readUInt32BE(0)
    if (headerLength <= 0 || headerLength > MAX_HEADER_BYTES) {
      this.failChild(
        child,
        new Error('OpenSlide sidecar returned an invalid frame'),
      )
      return
    }
    if (this.buffer.length < 4 + headerLength) return
    let response: SidecarResponse
    try {
      response = JSON.parse(
        this.buffer.subarray(4, 4 + headerLength).toString('utf8'),
      ) as SidecarResponse
    } catch {
      this.failChild(
        child,
        new Error('OpenSlide sidecar returned invalid JSON'),
      )
      return
    }
    const payloadLength = response.payloadLength ?? 0
    if (payloadLength < 0 || payloadLength > MAX_TILE_BYTES) {
      this.failChild(
        child,
        new Error('OpenSlide sidecar returned an oversized tile'),
      )
      return
    }
    const frameLength = 4 + headerLength + payloadLength
    if (this.buffer.length < frameLength) return
    const payload = this.buffer.subarray(4 + headerLength, frameLength)
    this.buffer = this.buffer.subarray(frameLength)
    const pending = this.pending
    clearTimeout(pending.timeout)
    this.pending = null
    if (!response.ok) {
      pending.reject(new Error(response.error || 'OpenSlide request failed'))
    } else {
      pending.resolve({ response, payload })
    }
  }

  private request(
    message: Record<string, unknown>,
    guard?: () => void,
  ): Promise<{ response: SidecarResponse; payload: Buffer }> {
    const run = () =>
      new Promise<{ response: SidecarResponse; payload: Buffer }>((resolve, reject) => {
        try {
          guard?.()
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)))
          return
        }
        const child = this.ensureChild()
        const body = Buffer.from(JSON.stringify(message), 'utf8')
        const prefix = Buffer.allocUnsafe(4)
        prefix.writeUInt32BE(body.length)
        const pending: PendingRequest = {
          resolve,
          reject,
          timeout: setTimeout(() => {
            this.failChild(
              child,
              new Error('OpenSlide sidecar request timed out'),
            )
          }, SIDECAR_REQUEST_TIMEOUT_MS),
        }
        this.pending = pending
        child.stdin.write(Buffer.concat([prefix, body]), (error) => {
          if (error && this.pending === pending) {
            this.failChild(child, error)
          }
        })
      })
    const result = this.queue.then(run, run)
    this.queue = result.then(() => undefined, () => undefined)
    return result
  }

  async open(filePath: string): Promise<OpenSlideInfo> {
    if (!path.isAbsolute(filePath)) throw new Error('Slide path must be absolute')
    if (!isOpenSlidePath(filePath)) {
      throw new Error('Unsupported OpenSlide file extension')
    }
    const { response } = await this.request({ type: 'open', path: filePath })
    const info = response.result as OpenSlideInfo
    if (!info?.handleId || !Array.isArray(info.levelDimensions)) {
      throw new Error('OpenSlide sidecar returned incomplete metadata')
    }
    this.handles.add(info.handleId)
    return info
  }

  async close(handleId: string): Promise<void> {
    if (!this.handles.delete(handleId)) return
    try {
      await this.request({ type: 'close', handleId })
    } catch {
      // A crashed sidecar has already released its native slide handles.
    }
  }

  async tile(
    handleId: string,
    level: number,
    x: number,
    y: number,
    request?: Request,
  ): Promise<Buffer> {
    if (!this.handles.has(handleId)) {
      throw new Error('OpenSlide handle is stale or has been closed')
    }
    for (const value of [level, x, y]) {
      if (!Number.isInteger(value) || value < 0) {
        throw new Error('Invalid OpenSlide tile coordinates')
      }
    }
    if (request?.signal.aborted) throw new DOMException('Tile request aborted', 'AbortError')
    const result = await this.request(
      { type: 'tile', handleId, level, x, y },
      () => {
        if (!this.handles.has(handleId)) {
          throw new Error('OpenSlide handle is stale or has been closed')
        }
        if (request?.signal.aborted) {
          throw new DOMException('Tile request aborted', 'AbortError')
        }
      },
    )
    if (request?.signal.aborted) throw new DOMException('Tile request aborted', 'AbortError')
    return result.payload
  }

  dispose() {
    const child = this.child
    this.child = null
    this.handles.clear()
    if (this.pending) clearTimeout(this.pending.timeout)
    this.pending?.reject(new Error('OpenSlide sidecar was stopped'))
    this.pending = null
    if (child && !child.killed) child.kill()
  }
}

const manager = new OpenSlideManager()

export function registerOpenSlideIpc(
  resolveRegisteredFile: (id: string, ownerId: number) => string,
) {
  ipcMain.removeHandler('image:open-slide')
  ipcMain.removeHandler('image:close-slide')
  ipcMain.handle('image:open-slide', (event, registrationId: unknown) => {
    if (typeof registrationId !== 'string') {
      throw new Error('Invalid slide registration')
    }
    return manager.open(resolveRegisteredFile(registrationId, event.sender.id))
  })
  ipcMain.handle('image:close-slide', (_event, handleId: unknown) => {
    if (typeof handleId !== 'string') return
    return manager.close(handleId)
  })
}

export async function handleOpenSlideProtocol(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url)
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    if (parts.length !== 3) return new Response('Invalid tile URL', { status: 400 })
    const [level, x, y] = parts.map(Number)
    const payload = await manager.tile(url.host, level, x, y, request)
    return new Response(new Uint8Array(payload), {
      status: 200,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return new Response(message, { status: 500 })
  }
}

export function disposeOpenSlide() {
  manager.dispose()
}
