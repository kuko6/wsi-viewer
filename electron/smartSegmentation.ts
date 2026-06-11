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
  copyFile,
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
  modelId: string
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

type SmartSegmentationModelType = 'vit_b' | 'vit_l' | 'vit_h'

type SmartSegmentationModel = {
  id: string
  name: string
  modelType: SmartSegmentationModelType
  source: 'download' | 'custom'
  available: boolean
  downloadUrl?: string
}

type CustomModelRecord = {
  id: string
  name: string
  modelType: SmartSegmentationModelType
  fileName: string
  sha256: string
  importedAt: string
}

type ResolvedModel = {
  id: string
  name: string
  modelType: SmartSegmentationModelType
  path: string
}

const DEFAULT_MODEL_ID = 'builtin:vit_b_lm'
const DEFAULT_MODEL_NAME = 'MicroSAM ViT-B LM'
const MODEL_FILE_NAME = 'vit_b_lm-1.2.pt'
const MODEL_URL =
  'https://uk1s3.embassy.ebi.ac.uk/public-datasets/bioimage.io/' +
  'diplomatic-bug/1.2/files/vit_b.pt'
// micro-sam's official model registry pins xxh128 rather than SHA-256. We
// verify that authoritative hash on the first download, then persist a
// cryptographic SHA-256 and require it on every subsequent launch.
const MODEL_OFFICIAL_XXH128 = 'fe9252a29f3f4ea53c15a06de471e186'
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
const MODEL_TOOL_TIMEOUT_MS = 2 * 60 * 1000
const SIDECAR_START_TIMEOUT_MS = 3 * 60 * 1000
const SEGMENTATION_TIMEOUT_MS = 2 * 60 * 1000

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
    customDirectory: path.join(directory, 'custom'),
    customLibrary: path.join(directory, 'custom-models.json'),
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

function isModelType(value: unknown): value is SmartSegmentationModelType {
  return value === 'vit_b' || value === 'vit_l' || value === 'vit_h'
}

async function readCustomModels(): Promise<CustomModelRecord[]> {
  try {
    const parsed = JSON.parse(
      await readFile(modelPaths().customLibrary, 'utf8'),
    ) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((record): record is CustomModelRecord => {
      if (!record || typeof record !== 'object') return false
      const candidate = record as Partial<CustomModelRecord>
      return (
        typeof candidate.id === 'string' &&
        candidate.id.startsWith('custom:') &&
        typeof candidate.name === 'string' &&
        isModelType(candidate.modelType) &&
        typeof candidate.fileName === 'string' &&
        path.basename(candidate.fileName) === candidate.fileName &&
        typeof candidate.sha256 === 'string' &&
        /^[a-f0-9]{64}$/.test(candidate.sha256) &&
        typeof candidate.importedAt === 'string'
      )
    })
  } catch {
    return []
  }
}

async function writeCustomModels(models: CustomModelRecord[]): Promise<void> {
  const paths = modelPaths()
  await mkdir(paths.directory, { recursive: true })
  await writeFile(paths.customLibrary, JSON.stringify(models, null, 2))
}

function customModelPath(record: CustomModelRecord): string {
  return path.join(modelPaths().customDirectory, record.fileName)
}

async function listModels(): Promise<SmartSegmentationModel[]> {
  const paths = modelPaths()
  const customModels = await readCustomModels()
  return [
    {
      id: DEFAULT_MODEL_ID,
      name: DEFAULT_MODEL_NAME,
      modelType: 'vit_b',
      source: 'download',
      available: await fileExists(paths.model),
      downloadUrl: MODEL_URL,
    },
    ...await Promise.all(customModels.map(async (record) => ({
      id: record.id,
      name: record.name,
      modelType: record.modelType,
      source: 'custom' as const,
      available: await fileExists(customModelPath(record)),
    }))),
  ]
}

function inspectModel(filePath: string): Promise<SmartSegmentationModelType> {
  const executable = sidecarExecutablePath()
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['--inspect-model', filePath], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      child.kill()
      reject(new Error('Smart-segmentation model inspection timed out'))
    }, MODEL_TOOL_TIMEOUT_MS)
    child.on('error', (error) => {
      clearTimeout(timeout)
      reject(new Error(
        `Smart-segmentation sidecar is unavailable at ${executable}: ${error.message}`,
      ))
    })
    child.on('exit', (code) => {
      clearTimeout(timeout)
      if (timedOut) return
      if (code !== 0) {
        reject(new Error(stderr.trim() || 'Model inspection failed'))
        return
      }
      try {
        const parsed = JSON.parse(stdout) as { modelType?: unknown }
        if (!isModelType(parsed.modelType)) {
          throw new Error('The sidecar returned an unsupported model type')
        }
        resolve(parsed.modelType)
      } catch (error) {
        reject(error instanceof Error ? error : new Error('Model inspection failed'))
      }
    })
  })
}

async function importCustomModel(sender: WebContents): Promise<{
  models: SmartSegmentationModel[]
  selectedModelId: string | null
}> {
  const executable = sidecarExecutablePath()
  if (!(await fileExists(executable))) {
    throw new Error(
      `Smart-segmentation runtime is unavailable at ${executable}. ` +
      'Run "npm run build:sidecar" before importing a model.',
    )
  }
  const parent = BrowserWindow.fromWebContents(sender)
  const options: Electron.OpenDialogOptions = {
    title: 'Add Smart Segmentation Model',
    properties: ['openFile'],
    filters: [
      { name: 'SAM checkpoints', extensions: ['pt', 'pth'] },
      { name: 'All files', extensions: ['*'] },
    ],
  }
  const result = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) {
    return { models: await listModels(), selectedModelId: null }
  }

  const sourcePath = result.filePaths[0]
  const modelType = await inspectModel(sourcePath)
  const sha256 = await sha256File(sourcePath)
  const id = `custom:${sha256}`
  const existing = await readCustomModels()
  const duplicate = existing.find((record) => record.id === id)
  if (duplicate) {
    return { models: await listModels(), selectedModelId: duplicate.id }
  }

  const paths = modelPaths()
  await mkdir(paths.customDirectory, { recursive: true })
  const extension = path.extname(sourcePath).toLowerCase() === '.pth' ? '.pth' : '.pt'
  const fileName = `${sha256}${extension}`
  const destination = path.join(paths.customDirectory, fileName)
  await copyFile(sourcePath, destination)
  if (await sha256File(destination) !== sha256) {
    await unlinkIfPresent(destination)
    throw new Error('The imported model changed while it was being copied')
  }
  const sourceName = path.basename(sourcePath, path.extname(sourcePath))
  const record: CustomModelRecord = {
    id,
    name: sourceName || `Custom ${modelType.toUpperCase()}`,
    modelType,
    fileName,
    sha256,
    importedAt: new Date().toISOString(),
  }
  await writeCustomModels([...existing, record])
  return { models: await listModels(), selectedModelId: id }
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
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      child.kill()
      reject(new Error('Smart-segmentation model verification timed out'))
    }, MODEL_TOOL_TIMEOUT_MS)
    child.on('error', (error) => {
      clearTimeout(timeout)
      reject(
        new Error(
          `Smart-segmentation sidecar is unavailable at ${executable}: ${error.message}`,
        ),
      )
    })
    child.on('exit', (code) => {
      clearTimeout(timeout)
      if (timedOut) return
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

async function ensureDefaultModel(
  sender: WebContents,
  requestId: string,
): Promise<ResolvedModel> {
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
      return {
        id: DEFAULT_MODEL_ID,
        name: DEFAULT_MODEL_NAME,
        modelType: 'vit_b',
        path: paths.model,
      }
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
      return {
        id: DEFAULT_MODEL_ID,
        name: DEFAULT_MODEL_NAME,
        modelType: 'vit_b',
        path: paths.model,
      }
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
    return {
      id: DEFAULT_MODEL_ID,
      name: DEFAULT_MODEL_NAME,
      modelType: 'vit_b',
      path: paths.model,
    }
  } catch (error) {
    await unlinkIfPresent(paths.temporary)
    throw error
  }
}

const verifiedCustomModels = new Set<string>()

async function ensureModel(
  sender: WebContents,
  requestId: string,
  modelId: string,
): Promise<ResolvedModel> {
  if (!modelId || modelId === DEFAULT_MODEL_ID) {
    return ensureDefaultModel(sender, requestId)
  }
  const record = (await readCustomModels()).find(
    (candidate) => candidate.id === modelId,
  )
  if (!record) {
    throw new Error('The selected smart-segmentation model is no longer available')
  }
  const modelPath = customModelPath(record)
  if (!(await fileExists(modelPath))) {
    throw new Error(`The model file for "${record.name}" is missing`)
  }
  if (!verifiedCustomModels.has(record.id)) {
    sendStatus(sender, requestId, {
      stage: 'verifying-model',
      message: `Verifying ${record.name}...`,
    })
    if (await sha256File(modelPath) !== record.sha256) {
      throw new Error(`The model file for "${record.name}" failed checksum verification`)
    }
    verifiedCustomModels.add(record.id)
  }
  return {
    id: record.id,
    name: record.name,
    modelType: record.modelType,
    path: modelPath,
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
  if (!request.modelId || typeof request.modelId !== 'string') {
    throw new Error('Smart segmentation request is missing a model')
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
  private modelId: string | null = null
  private startPromise: Promise<SidecarReady> | null = null
  private stdout = Buffer.alloc(0)
  private readyResolve: ((message: SidecarReady) => void) | null = null
  private readyReject: ((error: Error) => void) | null = null
  private responseResolve: ((message: SidecarResult) => void) | null = null
  private responseReject: ((error: Error) => void) | null = null
  private readyTimeout: ReturnType<typeof setTimeout> | null = null
  private responseTimeout: ReturnType<typeof setTimeout> | null = null

  async start(model: ResolvedModel): Promise<SidecarReady> {
    if (this.process && this.startPromise && this.modelId === model.id) {
      return this.startPromise
    }
    if (this.process) this.dispose()
    const executable = sidecarExecutablePath()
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
    // Only the official, checksum-pinned preset may use PyTorch's legacy
    // pickle loader. User-supplied checkpoints must pass weights_only=True.
    if (model.id === DEFAULT_MODEL_ID) args.push('--allow-unsafe-checkpoint')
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
    child.stdout.on('data', (chunk: Buffer) => this.consumeStdout(chunk))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      console.warn(`[smart-segmentation] ${chunk.trimEnd()}`)
    })
    child.on('error', (error) => this.failProcess(child,
      new Error(
        `Smart-segmentation sidecar is unavailable at ${executable}: ${error.message}`,
      ),
    ))
    child.on('exit', (code, signal) => this.failProcess(child,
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
    const child = this.process
    if (!child) {
      throw new Error('Smart-segmentation sidecar stopped before inference')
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
    this.responseTimeout = setTimeout(() => {
      this.failProcess(
        child,
        new Error('Smart-segmentation inference timed out'),
      )
    }, SEGMENTATION_TIMEOUT_MS)
    child.stdin.write(Buffer.concat([length, header, pixels]), (error) => {
      if (error && this.process === child) {
        this.failProcess(child, error)
      }
    })
    return response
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
            new Error('Smart-segmentation sidecar protocol was corrupted'),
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
            new Error('Smart-segmentation sidecar returned invalid JSON'),
          )
        }
        return
      }
      this.handleMessage(message)
    }
  }

  private handleMessage(message: SidecarMessage) {
    if (message.type === 'ready') {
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

const sidecar = new SidecarClient()
let queue: Promise<void> = Promise.resolve()

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task, task)
  queue = result.then(() => undefined, () => undefined)
  return result
}

async function removeCustomModel(modelId: string): Promise<SmartSegmentationModel[]> {
  if (!modelId.startsWith('custom:')) {
    throw new Error('The built-in smart-segmentation model cannot be removed')
  }
  const models = await readCustomModels()
  const record = models.find((candidate) => candidate.id === modelId)
  if (!record) return listModels()
  await unlinkIfPresent(customModelPath(record))
  await writeCustomModels(models.filter((candidate) => candidate.id !== modelId))
  verifiedCustomModels.delete(modelId)
  sidecar.dispose()
  return listModels()
}

export function registerSmartSegmentationIpc() {
  ipcMain.removeHandler('smart-segmentation:list-models')
  ipcMain.removeHandler('smart-segmentation:import-model')
  ipcMain.removeHandler('smart-segmentation:remove-model')
  ipcMain.removeHandler('smart-segmentation:segment')
  ipcMain.handle('smart-segmentation:list-models', () => listModels())
  ipcMain.handle(
    'smart-segmentation:import-model',
    (event) => enqueue(() => importCustomModel(event.sender)),
  )
  ipcMain.handle(
    'smart-segmentation:remove-model',
    (_event, modelId: unknown) => enqueue(() => {
      if (typeof modelId !== 'string') {
        throw new Error('Invalid smart-segmentation model id')
      }
      return removeCustomModel(modelId)
    }),
  )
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
        const model = await ensureModel(
          event.sender,
          request.requestId,
          request.modelId,
        )
        sendStatus(event.sender, request.requestId, {
          stage: 'loading-model',
          message: `Loading ${model.name}...`,
        })
        const ready = await sidecar.start(model)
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
