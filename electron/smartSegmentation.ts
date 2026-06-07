import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  net,
  type WebContents,
} from 'electron'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'

type SmartSegmentationDtype =
  | 'uint8'
  | 'int8'
  | 'uint16'
  | 'int16'
  | 'uint32'
  | 'int32'
  | 'float32'
  | 'float64'

type SmartSegmentationRequest = {
  requestId: string
  mode: 'nucleus' | 'cluster'
  channelIndex: number
  width: number
  height: number
  dtype: SmartSegmentationDtype
  clickX: number
  clickY: number
  sourceScaleX: number
  sourceScaleY: number
  attempt: number
  pixels: unknown
}

type SidecarReady = {
  type: 'ready'
  device: string
  model: string
  modelLoadMs: number
}

type SidecarResult = {
  type: 'result'
  polygon: [number, number][]
  score: number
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

type SidecarError = {
  type: 'error'
  message: string
}

type SidecarMessage = SidecarReady | SidecarResult | SidecarError

type ModelManifest = {
  url: string
  officialXxh128: string
  sha256: string
  downloadedAt: string
}

const MODEL_FILE_NAME = 'vit_b_lm-1.2.pt'
const MODEL_URL =
  'https://uk1s3.embassy.ebi.ac.uk/public-datasets/bioimage.io/' +
  'diplomatic-bug/1.2/files/vit_b.pt'
// micro-sam's official model registry pins xxh128 rather than SHA-256. We
// verify that authoritative hash on the first download, then persist a
// cryptographic SHA-256 and require it on every subsequent launch.
const MODEL_OFFICIAL_XXH128 = 'fe9252a29f3f4ea53c15a06de471e186'
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024

const DTYPE_BYTES: Record<SmartSegmentationDtype, number> = {
  uint8: 1,
  int8: 1,
  uint16: 2,
  int16: 2,
  uint32: 4,
  int32: 4,
  float32: 4,
  float64: 8,
}

function sidecarExecutablePath(): string {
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

function modelPaths() {
  const directory = path.join(app.getPath('userData'), 'models')
  return {
    directory,
    model: path.join(directory, MODEL_FILE_NAME),
    temporary: path.join(directory, `${MODEL_FILE_NAME}.download`),
    manifest: path.join(directory, `${MODEL_FILE_NAME}.json`),
  }
}

function sendStatus(
  sender: WebContents,
  requestId: string,
  status: {
    stage:
      | 'queued'
      | 'awaiting-model-consent'
      | 'downloading-model'
      | 'verifying-model'
      | 'loading-model'
      | 'running-inference'
    message: string
    progress?: number
  },
) {
  if (sender.isDestroyed()) return
  sender.send('smart-segmentation:status', {
    requestId,
    ...status,
  })
}

async function confirmModelDownload(
  sender: WebContents,
  requestId: string,
): Promise<void> {
  if (sender.isDestroyed()) {
    throw new Error('Model download was canceled because the window was closed')
  }
  sendStatus(sender, requestId, {
    stage: 'awaiting-model-consent',
    message: 'Waiting for model download confirmation...',
  })
  const options: Electron.MessageBoxOptions = {
    type: 'question',
    title: 'Download Smart Segmentation Model?',
    message: 'Smart Segment requires the vit_b_lm model weights.',
    detail:
      "The model will be downloaded once and stored in this app's data directory.\n\n" +
      `Download source:\n${MODEL_URL}\n\n` +
      'Do you want to download it now?',
    buttons: ['Download Model', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  }
  const parent = BrowserWindow.fromWebContents(sender)
  const result = parent
    ? await dialog.showMessageBox(parent, options)
    : await dialog.showMessageBox(options)
  if (result.response !== 0) {
    throw new Error('Smart-segmentation model download was canceled')
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath)
    return true
  } catch {
    return false
  }
}

async function unlinkIfPresent(filePath: string) {
  try {
    await unlink(filePath)
  } catch {
    // Missing or already cleaned up.
  }
}

async function sha256File(filePath: string): Promise<string> {
  const handle = await open(filePath, 'r')
  const hash = createHash('sha256')
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  try {
    let position = 0
    let bytesRead = buffer.length
    while (bytesRead > 0) {
      const readResult = await handle.read(buffer, 0, buffer.length, position)
      bytesRead = readResult.bytesRead
      if (bytesRead === 0) break
      hash.update(buffer.subarray(0, bytesRead))
      position += bytesRead
    }
  } finally {
    await handle.close()
  }
  return hash.digest('hex')
}

async function readModelManifest(filePath: string): Promise<ModelManifest | null> {
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8')) as ModelManifest
    if (
      parsed.url !== MODEL_URL ||
      parsed.officialXxh128 !== MODEL_OFFICIAL_XXH128 ||
      !/^[a-f0-9]{64}$/.test(parsed.sha256)
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function verifyOfficialModelHash(filePath: string): Promise<void> {
  const executable = sidecarExecutablePath()
  return new Promise((resolve, reject) => {
    const child = spawn(
      executable,
      [
        '--verify-model',
        filePath,
        '--expected-xxh128',
        MODEL_OFFICIAL_XXH128,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    )
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (error) => {
      reject(
        new Error(
          `Smart-segmentation sidecar is unavailable at ${executable}: ${error.message}`,
        ),
      )
    })
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(stderr.trim() || 'Model checksum verification failed'))
    })
  })
}

async function downloadModel(
  sender: WebContents,
  requestId: string,
  temporaryPath: string,
): Promise<string> {
  const response = await net.fetch(MODEL_URL, { redirect: 'follow' })
  if (!response.ok || !response.body) {
    throw new Error(`Model download failed with HTTP ${response.status}`)
  }
  const total = Number(response.headers.get('content-length')) || 0
  const reader = response.body.getReader()
  const handle = await open(temporaryPath, 'w')
  const hash = createHash('sha256')
  let received = 0
  try {
    let done = false
    while (!done) {
      const readResult = await reader.read()
      done = readResult.done
      if (done) break
      if (!readResult.value) {
        throw new Error('Model download returned an empty stream chunk')
      }
      const chunk = Buffer.from(readResult.value)
      await handle.write(chunk)
      hash.update(chunk)
      received += chunk.length
      sendStatus(sender, requestId, {
        stage: 'downloading-model',
        message: total > 0
          ? `Downloading smart-segmentation model (${Math.round(received / 1048576)} / ${Math.round(total / 1048576)} MB)...`
          : `Downloading smart-segmentation model (${Math.round(received / 1048576)} MB)...`,
        progress: total > 0 ? Math.min(1, received / total) : undefined,
      })
    }
  } finally {
    await handle.close()
  }
  if (total > 0 && received !== total) {
    throw new Error(
      `Model download was incomplete (${received} of ${total} bytes)`,
    )
  }
  return hash.digest('hex')
}

async function ensureModel(
  sender: WebContents,
  requestId: string,
): Promise<string> {
  const executable = sidecarExecutablePath()
  if (!(await fileExists(executable))) {
    throw new Error(
      `Smart-segmentation runtime is unavailable at ${executable}. ` +
      'Run "npm run build:sidecar" before using this feature.',
    )
  }

  const paths = modelPaths()
  await mkdir(paths.directory, { recursive: true })
  const manifest = await readModelManifest(paths.manifest)
  if (await fileExists(paths.model)) {
    sendStatus(sender, requestId, {
      stage: 'verifying-model',
      message: 'Verifying cached smart-segmentation model...',
    })
    if (manifest && await sha256File(paths.model) === manifest.sha256) {
      return paths.model
    }
    try {
      await verifyOfficialModelHash(paths.model)
      const sha256 = await sha256File(paths.model)
      await writeFile(paths.manifest, JSON.stringify({
        url: MODEL_URL,
        officialXxh128: MODEL_OFFICIAL_XXH128,
        sha256,
        downloadedAt: new Date().toISOString(),
      } satisfies ModelManifest, null, 2))
      return paths.model
    } catch {
      await unlinkIfPresent(paths.model)
      await unlinkIfPresent(paths.manifest)
    }
  }

  await unlinkIfPresent(paths.temporary)
  await confirmModelDownload(sender, requestId)
  sendStatus(sender, requestId, {
    stage: 'downloading-model',
    message: 'Downloading smart-segmentation model...',
    progress: 0,
  })
  try {
    const sha256 = await downloadModel(sender, requestId, paths.temporary)
    sendStatus(sender, requestId, {
      stage: 'verifying-model',
      message: 'Verifying downloaded model...',
    })
    await verifyOfficialModelHash(paths.temporary)
    await rename(paths.temporary, paths.model)
    await writeFile(paths.manifest, JSON.stringify({
      url: MODEL_URL,
      officialXxh128: MODEL_OFFICIAL_XXH128,
      sha256,
      downloadedAt: new Date().toISOString(),
    } satisfies ModelManifest, null, 2))
    return paths.model
  } catch (error) {
    await unlinkIfPresent(paths.temporary)
    throw error
  }
}

function requestPixelBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value
  if (value instanceof ArrayBuffer) return Buffer.from(value)
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  }
  throw new Error('Smart segmentation received an invalid pixel buffer')
}

function validateRequest(request: SmartSegmentationRequest, pixels: Buffer) {
  if (!request.requestId || typeof request.requestId !== 'string') {
    throw new Error('Smart segmentation request is missing an id')
  }
  if (request.mode !== 'nucleus' && request.mode !== 'cluster') {
    throw new Error('Smart segmentation target mode is invalid')
  }
  if (!Number.isInteger(request.channelIndex) || request.channelIndex < 0) {
    throw new Error('Smart segmentation channel is invalid')
  }
  if (
    !Number.isInteger(request.attempt) ||
    request.attempt < 0 ||
    request.attempt > 2
  ) {
    throw new Error('Smart segmentation crop attempt is invalid')
  }
  if (
    !Number.isInteger(request.width) ||
    !Number.isInteger(request.height) ||
    request.width < 2 ||
    request.height < 2 ||
    request.width > 1024 ||
    request.height > 1024
  ) {
    throw new Error('Smart segmentation crop dimensions are invalid')
  }
  const bytesPerPixel = DTYPE_BYTES[request.dtype]
  if (!bytesPerPixel) throw new Error('Smart segmentation pixel dtype is invalid')
  const expectedBytes = request.width * request.height * bytesPerPixel
  if (pixels.byteLength !== expectedBytes) {
    throw new Error(
      `Smart segmentation pixel buffer has ${pixels.byteLength} bytes; expected ${expectedBytes}`,
    )
  }
  if (
    !Number.isFinite(request.clickX) ||
    !Number.isFinite(request.clickY) ||
    request.clickX < 0 ||
    request.clickY < 0 ||
    request.clickX >= request.width ||
    request.clickY >= request.height
  ) {
    throw new Error('Smart segmentation click is outside the crop')
  }
  if (
    !Number.isFinite(request.sourceScaleX) ||
    !Number.isFinite(request.sourceScaleY) ||
    request.sourceScaleX <= 0 ||
    request.sourceScaleY <= 0
  ) {
    throw new Error('Smart segmentation crop scale is invalid')
  }
}

class SidecarClient {
  private process: ChildProcessWithoutNullStreams | null = null
  private startPromise: Promise<SidecarReady> | null = null
  private stdout = Buffer.alloc(0)
  private readyResolve: ((message: SidecarReady) => void) | null = null
  private readyReject: ((error: Error) => void) | null = null
  private responseResolve: ((message: SidecarResult) => void) | null = null
  private responseReject: ((error: Error) => void) | null = null

  async start(modelPath: string): Promise<SidecarReady> {
    if (this.process && this.startPromise) return this.startPromise
    const executable = sidecarExecutablePath()
    this.startPromise = new Promise<SidecarReady>((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject
    })
    const child = spawn(executable, ['--model', modelPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.process = child
    child.stdout.on('data', (chunk: Buffer) => this.consumeStdout(chunk))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      console.warn(`[smart-segmentation] ${chunk.trimEnd()}`)
    })
    child.on('error', (error) => this.failProcess(
      new Error(
        `Smart-segmentation sidecar is unavailable at ${executable}: ${error.message}`,
      ),
    ))
    child.on('exit', (code, signal) => this.failProcess(
      new Error(
        `Smart-segmentation sidecar exited (${signal ?? code ?? 'unknown'})`,
      ),
    ))
    return this.startPromise
  }

  async segment(
    request: SmartSegmentationRequest,
    pixels: Buffer,
  ): Promise<SidecarResult> {
    if (!this.process || !this.startPromise) {
      throw new Error('Smart-segmentation sidecar has not been started')
    }
    await this.startPromise
    if (this.responseResolve) {
      throw new Error('Smart-segmentation sidecar received concurrent requests')
    }
    const response = new Promise<SidecarResult>((resolve, reject) => {
      this.responseResolve = resolve
      this.responseReject = reject
    })
    const header = Buffer.from(JSON.stringify({
      type: 'segment',
      requestId: request.requestId,
      mode: request.mode,
      channelIndex: request.channelIndex,
      width: request.width,
      height: request.height,
      dtype: request.dtype,
      clickX: request.clickX,
      clickY: request.clickY,
      sourceScaleX: request.sourceScaleX,
      sourceScaleY: request.sourceScaleY,
      attempt: request.attempt,
      payloadLength: pixels.byteLength,
    }), 'utf8')
    const length = Buffer.allocUnsafe(4)
    length.writeUInt32BE(header.byteLength)
    this.process.stdin.write(Buffer.concat([length, header, pixels]))
    return response
  }

  dispose() {
    this.process?.kill()
    this.process = null
    this.startPromise = null
  }

  private consumeStdout(chunk: Buffer) {
    this.stdout = Buffer.concat([this.stdout, chunk])
    while (this.stdout.byteLength >= 4) {
      const length = this.stdout.readUInt32BE(0)
      if (length <= 0 || length > MAX_RESPONSE_BYTES) {
        this.failProcess(new Error('Smart-segmentation sidecar protocol was corrupted'))
        return
      }
      if (this.stdout.byteLength < length + 4) return
      const body = this.stdout.subarray(4, length + 4)
      this.stdout = this.stdout.subarray(length + 4)
      let message: SidecarMessage
      try {
        message = JSON.parse(body.toString('utf8')) as SidecarMessage
      } catch {
        this.failProcess(new Error('Smart-segmentation sidecar returned invalid JSON'))
        return
      }
      this.handleMessage(message)
    }
  }

  private handleMessage(message: SidecarMessage) {
    if (message.type === 'ready') {
      this.readyResolve?.(message)
      this.readyResolve = null
      this.readyReject = null
      return
    }
    if (message.type === 'error') {
      this.responseReject?.(new Error(message.message))
      this.responseResolve = null
      this.responseReject = null
      return
    }
    this.responseResolve?.(message)
    this.responseResolve = null
    this.responseReject = null
  }

  private failProcess(error: Error) {
    this.readyReject?.(error)
    this.responseReject?.(error)
    this.readyResolve = null
    this.readyReject = null
    this.responseResolve = null
    this.responseReject = null
    this.process = null
    this.startPromise = null
    this.stdout = Buffer.alloc(0)
  }
}

const sidecar = new SidecarClient()
let queue: Promise<void> = Promise.resolve()

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task, task)
  queue = result.then(() => undefined, () => undefined)
  return result
}

export function registerSmartSegmentationIpc() {
  ipcMain.removeHandler('smart-segmentation:segment')
  ipcMain.handle(
    'smart-segmentation:segment',
    (event, request: SmartSegmentationRequest) => {
      sendStatus(event.sender, request.requestId, {
        stage: 'queued',
        message: 'Queued for smart segmentation...',
      })
      return enqueue(async () => {
        const pixels = requestPixelBuffer(request.pixels)
        validateRequest(request, pixels)
        const modelPath = await ensureModel(event.sender, request.requestId)
        sendStatus(event.sender, request.requestId, {
          stage: 'loading-model',
          message: 'Loading smart-segmentation model...',
        })
        const ready = await sidecar.start(modelPath)
        console.info('[smart-segmentation] runtime ready', {
          device: ready.device,
          model: ready.model,
          modelLoadMs: ready.modelLoadMs,
        })
        sendStatus(event.sender, request.requestId, {
          stage: 'running-inference',
          message: 'Segmenting clicked object...',
        })
        const result = await sidecar.segment(request, pixels)
        return {
          polygon: result.polygon,
          score: result.score,
          model: result.model,
          device: result.device,
          needsLargerCrop: result.needsLargerCrop,
          timings: result.timings,
        }
      })
    },
  )
}

export function disposeSmartSegmentation() {
  sidecar.dispose()
}
