import { app } from 'electron'
import {
  spawn,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process'
import path from 'node:path'
import type { ResolvedSmartSegmentationModel } from './smartSegmentationModels'

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
const SIDECAR_PROTOCOL_VERSION = 3
const SIDECAR_START_TIMEOUT_MS = 3 * 60 * 1000
const SEGMENTATION_TIMEOUT_MS = 2 * 60 * 1000

export type SidecarSegmentRequest = {
  requestId: string
  mode: 'nucleus' | 'cluster'
  channelIndex: number
  width: number
  height: number
  dtype: string
  clickX: number
  clickY: number
  boxX0?: number
  boxY0?: number
  boxX1?: number
  boxY1?: number
  sourceScaleX: number
  sourceScaleY: number
  attempt: number
  retainWorkingMemory?: boolean
}

export type SidecarReady = {
  type: 'ready'
  protocolVersion: number
  device: string
  model: string
  modelLoadMs: number
  automaticMethod: 'ais' | 'amg'
}

export type SidecarResult = {
  type: 'result'
  /** Single-object path (point prompt or cluster mode). */
  polygon?: [number, number][]
  score?: number
  /** Multi-nucleus path (nucleus mode with a dragged box). */
  polygons?: { polygon: [number, number][]; score: number }[]
  automaticMethod?: 'ais' | 'amg'
  model: string
  device: string
  needsLargerCrop: boolean
  timings: {
    normalizeMs: number
    embeddingMs: number
    inferenceMs: number
    postprocessMs: number
    totalMs: number
  }
}

type SidecarWorkingMemoryReleased = {
  type: 'working-memory-released'
}

type SidecarError = {
  type: 'error'
  message: string
}

type SidecarResponse = SidecarResult | SidecarWorkingMemoryReleased
type SidecarMessage = SidecarReady | SidecarResponse | SidecarError

export function smartSegmentationSidecarPath(): string {
  const configured = process.env.SMART_SEGMENTATION_SIDECAR
  if (configured) return configured
  if (app.isPackaged) {
    return path.join(
      process.resourcesPath,
      'smart-segmentation',
      'smart-segmentation',
    )
  }
  return path.join(
    process.env.APP_ROOT ?? app.getAppPath(),
    'sidecar',
    'dist',
    'smart-segmentation',
    'smart-segmentation',
  )
}

export class SmartSegmentationSidecar {
  private process: ChildProcessWithoutNullStreams | null = null
  private modelId: string | null = null
  private startPromise: Promise<SidecarReady> | null = null
  private stdout = Buffer.alloc(0)
  private readyResolve: ((message: SidecarReady) => void) | null = null
  private readyReject: ((error: Error) => void) | null = null
  private responseResolve: ((message: SidecarResponse) => void) | null = null
  private responseReject: ((error: Error) => void) | null = null
  private readyTimeout: ReturnType<typeof setTimeout> | null = null
  private responseTimeout: ReturnType<typeof setTimeout> | null = null

  async start(
    model: ResolvedSmartSegmentationModel,
  ): Promise<SidecarReady> {
    if (
      this.process &&
      this.startPromise &&
      this.modelId === model.id
    ) {
      return this.startPromise
    }
    if (this.process) this.dispose()

    const executable = smartSegmentationSidecarPath()
    this.startPromise = new Promise<SidecarReady>((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject
    })
    const args = [
      '--model',
      model.path,
      '--model-type',
      model.modelType,
      '--model-name',
      model.name,
    ]
    if (model.decoderPath) {
      args.push('--decoder', model.decoderPath)
    }
    // Only the checksum-pinned built-in preset may use PyTorch's legacy
    // pickle loader. User checkpoints must remain weights_only=True.
    if (model.allowUnsafeCheckpoint) {
      args.push('--allow-unsafe-checkpoint')
    }
    const child = spawn(executable, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.process = child
    this.modelId = model.id
    this.readyTimeout = setTimeout(() => {
      this.failProcess(
        child,
        new Error(`Loading ${model.name} timed out`),
      )
    }, SIDECAR_START_TIMEOUT_MS)
    child.stdout.on('data', (chunk: Buffer) => {
      this.consumeStdout(chunk)
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      console.warn(`[smart-segmentation] ${chunk.trimEnd()}`)
    })
    child.on('error', (error) => {
      this.failProcess(
        child,
        new Error(
          `Smart-segmentation sidecar is unavailable at ${executable}: ${error.message}`,
        ),
      )
    })
    child.on('exit', (code, signal) => {
      this.failProcess(
        child,
        new Error(
          `Smart-segmentation sidecar exited (${
            signal ?? code ?? 'unknown'
          })`,
        ),
      )
    })
    return this.startPromise
  }

  async segment(
    request: SidecarSegmentRequest,
    pixels: Buffer,
  ): Promise<SidecarResult> {
    const response = await this.sendRequest(
      {
        type: 'segment',
        requestId: request.requestId,
        mode: request.mode,
        channelIndex: request.channelIndex,
        width: request.width,
        height: request.height,
        dtype: request.dtype,
        clickX: request.clickX,
        clickY: request.clickY,
        boxX0: request.boxX0,
        boxY0: request.boxY0,
        boxX1: request.boxX1,
        boxY1: request.boxY1,
        sourceScaleX: request.sourceScaleX,
        sourceScaleY: request.sourceScaleY,
        attempt: request.attempt,
        retainWorkingMemory: request.retainWorkingMemory ?? false,
        payloadLength: pixels.byteLength,
      },
      pixels,
      'Smart-segmentation inference timed out',
    )
    if (response.type !== 'result') {
      throw new Error('Smart-segmentation sidecar returned an invalid result')
    }
    return response
  }

  async releaseWorkingMemory(): Promise<void> {
    if (!this.process || !this.startPromise) return
    const response = await this.sendRequest(
      { type: 'release-working-memory', payloadLength: 0 },
      Buffer.alloc(0),
      'Releasing smart-segmentation working memory timed out',
    )
    if (response.type !== 'working-memory-released') {
      throw new Error(
        'Smart-segmentation sidecar did not acknowledge memory release',
      )
    }
  }

  dispose() {
    const child = this.process
    const error = new Error('Smart-segmentation sidecar was stopped')
    this.readyReject?.(error)
    this.responseReject?.(error)
    this.clearTimeouts()
    this.readyResolve = null
    this.readyReject = null
    this.responseResolve = null
    this.responseReject = null
    this.process = null
    this.modelId = null
    this.startPromise = null
    this.stdout = Buffer.alloc(0)
    if (child) {
      child.removeAllListeners()
      child.stdout.removeAllListeners()
      child.stderr.removeAllListeners()
      child.kill()
    }
  }

  private consumeStdout(chunk: Buffer) {
    this.stdout = Buffer.concat([this.stdout, chunk])
    while (this.stdout.byteLength >= 4) {
      const length = this.stdout.readUInt32BE(0)
      if (length <= 0 || length > MAX_RESPONSE_BYTES) {
        if (this.process) {
          this.failProcess(
            this.process,
            new Error(
              'Smart-segmentation sidecar protocol was corrupted',
            ),
          )
        }
        return
      }
      if (this.stdout.byteLength < length + 4) return
      const body = this.stdout.subarray(4, length + 4)
      this.stdout = this.stdout.subarray(length + 4)
      let message: SidecarMessage
      try {
        message = JSON.parse(body.toString('utf8')) as SidecarMessage
      } catch {
        if (this.process) {
          this.failProcess(
            this.process,
            new Error(
              'Smart-segmentation sidecar returned invalid JSON',
            ),
          )
        }
        return
      }
      this.handleMessage(message)
    }
  }

  private async sendRequest(
    headerValue: Record<string, unknown>,
    payload: Buffer,
    timeoutMessage: string,
  ): Promise<SidecarResponse> {
    if (!this.process || !this.startPromise) {
      throw new Error('Smart-segmentation sidecar has not been started')
    }
    await this.startPromise
    if (this.responseResolve) {
      throw new Error(
        'Smart-segmentation sidecar received concurrent requests',
      )
    }
    const child = this.process
    if (!child) {
      throw new Error(
        'Smart-segmentation sidecar stopped before request',
      )
    }
    const response = new Promise<SidecarResponse>((resolve, reject) => {
      this.responseResolve = resolve
      this.responseReject = reject
    })
    const header = Buffer.from(JSON.stringify(headerValue), 'utf8')
    const length = Buffer.allocUnsafe(4)
    length.writeUInt32BE(header.byteLength)
    this.responseTimeout = setTimeout(() => {
      this.failProcess(child, new Error(timeoutMessage))
    }, SEGMENTATION_TIMEOUT_MS)
    child.stdin.write(
      Buffer.concat([length, header, payload]),
      (error) => {
        if (error && this.process === child) {
          this.failProcess(child, error)
        }
      },
    )
    return response
  }

  private handleMessage(message: SidecarMessage) {
    if (message.type === 'ready') {
      if (message.protocolVersion !== SIDECAR_PROTOCOL_VERSION) {
        if (this.process) {
          this.failProcess(
            this.process,
            new Error(
              'Smart-segmentation sidecar is out of date; rebuild it with "npm run build:sidecar"',
            ),
          )
        }
        return
      }
      if (this.readyTimeout) clearTimeout(this.readyTimeout)
      this.readyTimeout = null
      this.readyResolve?.(message)
      this.readyResolve = null
      this.readyReject = null
      return
    }
    if (message.type === 'error') {
      if (this.responseTimeout) clearTimeout(this.responseTimeout)
      this.responseTimeout = null
      this.responseReject?.(new Error(message.message))
      this.responseResolve = null
      this.responseReject = null
      return
    }
    if (this.responseTimeout) clearTimeout(this.responseTimeout)
    this.responseTimeout = null
    this.responseResolve?.(message)
    this.responseResolve = null
    this.responseReject = null
  }

  private failProcess(
    child: ChildProcessWithoutNullStreams,
    error: Error,
  ) {
    if (this.process !== child) return
    this.clearTimeouts()
    this.readyReject?.(error)
    this.responseReject?.(error)
    this.readyResolve = null
    this.readyReject = null
    this.responseResolve = null
    this.responseReject = null
    this.process = null
    this.modelId = null
    this.startPromise = null
    this.stdout = Buffer.alloc(0)
    child.removeAllListeners()
    child.stdout.removeAllListeners()
    child.stderr.removeAllListeners()
    if (!child.killed) child.kill()
  }

  private clearTimeouts() {
    if (this.readyTimeout) clearTimeout(this.readyTimeout)
    if (this.responseTimeout) clearTimeout(this.responseTimeout)
    this.readyTimeout = null
    this.responseTimeout = null
  }
}
