import {
  app,
  BrowserWindow,
  dialog,
  net,
  type WebContents,
} from 'electron'
import { spawn } from 'node:child_process'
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
import { smartSegmentationSidecarPath } from './smartSegmentationSidecar'

type SmartSegmentationModelType = 'vit_b' | 'vit_l' | 'vit_h'

export type SmartSegmentationModel = {
  id: string
  name: string
  modelType: SmartSegmentationModelType
  source: 'download' | 'custom'
  available: boolean
  downloadUrl?: string
}

export type ResolvedSmartSegmentationModel = {
  id: string
  name: string
  modelType: SmartSegmentationModelType
  path: string
  allowUnsafeCheckpoint: boolean
}

type CustomModelRecord = {
  id: string
  name: string
  modelType: SmartSegmentationModelType
  fileName: string
  sha256: string
  importedAt: string
}

type ModelManifest = {
  url: string
  officialXxh128: string
  sha256: string
  downloadedAt: string
}

export type SmartSegmentationModelStatus = {
  stage:
    | 'awaiting-model-consent'
    | 'downloading-model'
    | 'verifying-model'
  message: string
  progress?: number
}

type ReportModelStatus = (
  sender: WebContents,
  requestId: string,
  status: SmartSegmentationModelStatus,
) => void

const DEFAULT_MODEL_ID = 'builtin:vit_b_lm'
const DEFAULT_MODEL_NAME = 'MicroSAM ViT-B LM'
const MODEL_FILE_NAME = 'vit_b_lm-1.2.pt'
const MODEL_URL =
  'https://uk1s3.embassy.ebi.ac.uk/public-datasets/bioimage.io/' +
  'diplomatic-bug/1.2/files/vit_b.pt'
// micro-sam's registry pins xxh128 rather than SHA-256. Verify that
// authoritative hash once, then persist SHA-256 for later launches.
const MODEL_OFFICIAL_XXH128 = 'fe9252a29f3f4ea53c15a06de471e186'
const MODEL_TOOL_TIMEOUT_MS = 2 * 60 * 1000

const verifiedCustomModels = new Set<string>()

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
      const readResult = await handle.read(
        buffer,
        0,
        buffer.length,
        position,
      )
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

function isModelType(
  value: unknown,
): value is SmartSegmentationModelType {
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

async function writeCustomModels(
  models: CustomModelRecord[],
): Promise<void> {
  const paths = modelPaths()
  await mkdir(paths.directory, { recursive: true })
  await writeFile(paths.customLibrary, JSON.stringify(models, null, 2))
}

function customModelPath(record: CustomModelRecord): string {
  return path.join(modelPaths().customDirectory, record.fileName)
}

export async function listSmartSegmentationModels(): Promise<
  SmartSegmentationModel[]
> {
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
    ...await Promise.all(
      customModels.map(async (record) => ({
        id: record.id,
        name: record.name,
        modelType: record.modelType,
        source: 'custom' as const,
        available: await fileExists(customModelPath(record)),
      })),
    ),
  ]
}

function inspectModel(
  filePath: string,
): Promise<SmartSegmentationModelType> {
  const executable = smartSegmentationSidecarPath()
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
      reject(
        new Error('Smart-segmentation model inspection timed out'),
      )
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
      if (code !== 0) {
        reject(new Error(stderr.trim() || 'Model inspection failed'))
        return
      }
      try {
        const parsed = JSON.parse(stdout) as { modelType?: unknown }
        if (!isModelType(parsed.modelType)) {
          throw new Error(
            'The sidecar returned an unsupported model type',
          )
        }
        resolve(parsed.modelType)
      } catch (error) {
        reject(
          error instanceof Error
            ? error
            : new Error('Model inspection failed'),
        )
      }
    })
  })
}

export async function importSmartSegmentationModel(
  sender: WebContents,
): Promise<{
  models: SmartSegmentationModel[]
  selectedModelId: string | null
}> {
  const executable = smartSegmentationSidecarPath()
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
    return {
      models: await listSmartSegmentationModels(),
      selectedModelId: null,
    }
  }

  const sourcePath = result.filePaths[0]
  const modelType = await inspectModel(sourcePath)
  const sha256 = await sha256File(sourcePath)
  const id = `custom:${sha256}`
  const existing = await readCustomModels()
  const duplicate = existing.find((record) => record.id === id)
  if (duplicate) {
    return {
      models: await listSmartSegmentationModels(),
      selectedModelId: duplicate.id,
    }
  }

  const paths = modelPaths()
  await mkdir(paths.customDirectory, { recursive: true })
  const extension =
    path.extname(sourcePath).toLowerCase() === '.pth' ? '.pth' : '.pt'
  const fileName = `${sha256}${extension}`
  const destination = path.join(paths.customDirectory, fileName)
  await copyFile(sourcePath, destination)
  if ((await sha256File(destination)) !== sha256) {
    await unlinkIfPresent(destination)
    throw new Error(
      'The imported model changed while it was being copied',
    )
  }
  const sourceName = path.basename(
    sourcePath,
    path.extname(sourcePath),
  )
  const record: CustomModelRecord = {
    id,
    name: sourceName || `Custom ${modelType.toUpperCase()}`,
    modelType,
    fileName,
    sha256,
    importedAt: new Date().toISOString(),
  }
  await writeCustomModels([...existing, record])
  return {
    models: await listSmartSegmentationModels(),
    selectedModelId: id,
  }
}

async function readModelManifest(
  filePath: string,
): Promise<ModelManifest | null> {
  try {
    const parsed = JSON.parse(
      await readFile(filePath, 'utf8'),
    ) as ModelManifest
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
  const executable = smartSegmentationSidecarPath()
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
      reject(
        new Error(
          'Smart-segmentation model verification timed out',
        ),
      )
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
      if (code === 0) {
        resolve()
      } else {
        reject(
          new Error(
            stderr.trim() || 'Model checksum verification failed',
          ),
        )
      }
    })
  })
}

async function downloadModel(
  sender: WebContents,
  requestId: string,
  temporaryPath: string,
  reportStatus: ReportModelStatus,
): Promise<string> {
  const response = await net.fetch(MODEL_URL, { redirect: 'follow' })
  if (!response.ok || !response.body) {
    throw new Error(
      `Model download failed with HTTP ${response.status}`,
    )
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
        throw new Error(
          'Model download returned an empty stream chunk',
        )
      }
      const chunk = Buffer.from(readResult.value)
      await handle.write(chunk)
      hash.update(chunk)
      received += chunk.length
      reportStatus(sender, requestId, {
        stage: 'downloading-model',
        message:
          total > 0
            ? `Downloading smart-segmentation model (${Math.round(
                received / 1048576,
              )} / ${Math.round(total / 1048576)} MB)...`
            : `Downloading smart-segmentation model (${Math.round(
                received / 1048576,
              )} MB)...`,
        progress:
          total > 0 ? Math.min(1, received / total) : undefined,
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

async function confirmModelDownload(
  sender: WebContents,
  requestId: string,
  reportStatus: ReportModelStatus,
): Promise<void> {
  if (sender.isDestroyed()) {
    throw new Error(
      'Model download was canceled because the window was closed',
    )
  }
  reportStatus(sender, requestId, {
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
    throw new Error(
      'Smart-segmentation model download was canceled',
    )
  }
}

async function ensureDefaultModel(
  sender: WebContents,
  requestId: string,
  reportStatus: ReportModelStatus,
): Promise<ResolvedSmartSegmentationModel> {
  const executable = smartSegmentationSidecarPath()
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
    reportStatus(sender, requestId, {
      stage: 'verifying-model',
      message: 'Verifying cached smart-segmentation model...',
    })
    if (
      manifest &&
      (await sha256File(paths.model)) === manifest.sha256
    ) {
      return {
        id: DEFAULT_MODEL_ID,
        name: DEFAULT_MODEL_NAME,
        modelType: 'vit_b',
        path: paths.model,
        allowUnsafeCheckpoint: true,
      }
    }
    try {
      await verifyOfficialModelHash(paths.model)
      const sha256 = await sha256File(paths.model)
      await writeFile(
        paths.manifest,
        JSON.stringify(
          {
            url: MODEL_URL,
            officialXxh128: MODEL_OFFICIAL_XXH128,
            sha256,
            downloadedAt: new Date().toISOString(),
          } satisfies ModelManifest,
          null,
          2,
        ),
      )
      return {
        id: DEFAULT_MODEL_ID,
        name: DEFAULT_MODEL_NAME,
        modelType: 'vit_b',
        path: paths.model,
        allowUnsafeCheckpoint: true,
      }
    } catch {
      await unlinkIfPresent(paths.model)
      await unlinkIfPresent(paths.manifest)
    }
  }

  await unlinkIfPresent(paths.temporary)
  await confirmModelDownload(sender, requestId, reportStatus)
  reportStatus(sender, requestId, {
    stage: 'downloading-model',
    message: 'Downloading smart-segmentation model...',
    progress: 0,
  })
  try {
    const sha256 = await downloadModel(
      sender,
      requestId,
      paths.temporary,
      reportStatus,
    )
    reportStatus(sender, requestId, {
      stage: 'verifying-model',
      message: 'Verifying downloaded model...',
    })
    await verifyOfficialModelHash(paths.temporary)
    await rename(paths.temporary, paths.model)
    await writeFile(
      paths.manifest,
      JSON.stringify(
        {
          url: MODEL_URL,
          officialXxh128: MODEL_OFFICIAL_XXH128,
          sha256,
          downloadedAt: new Date().toISOString(),
        } satisfies ModelManifest,
        null,
        2,
      ),
    )
    return {
      id: DEFAULT_MODEL_ID,
      name: DEFAULT_MODEL_NAME,
      modelType: 'vit_b',
      path: paths.model,
      allowUnsafeCheckpoint: true,
    }
  } catch (error) {
    await unlinkIfPresent(paths.temporary)
    throw error
  }
}

export async function resolveSmartSegmentationModel(
  sender: WebContents,
  requestId: string,
  modelId: string,
  reportStatus: ReportModelStatus,
): Promise<ResolvedSmartSegmentationModel> {
  if (!modelId || modelId === DEFAULT_MODEL_ID) {
    return ensureDefaultModel(sender, requestId, reportStatus)
  }
  const record = (await readCustomModels()).find(
    (candidate) => candidate.id === modelId,
  )
  if (!record) {
    throw new Error(
      'The selected smart-segmentation model is no longer available',
    )
  }
  const modelPath = customModelPath(record)
  if (!(await fileExists(modelPath))) {
    throw new Error(`The model file for "${record.name}" is missing`)
  }
  if (!verifiedCustomModels.has(record.id)) {
    reportStatus(sender, requestId, {
      stage: 'verifying-model',
      message: `Verifying ${record.name}...`,
    })
    if ((await sha256File(modelPath)) !== record.sha256) {
      throw new Error(
        `The model file for "${record.name}" failed checksum verification`,
      )
    }
    verifiedCustomModels.add(record.id)
  }
  return {
    id: record.id,
    name: record.name,
    modelType: record.modelType,
    path: modelPath,
    allowUnsafeCheckpoint: false,
  }
}

export async function removeSmartSegmentationModel(
  modelId: string,
): Promise<{
  models: SmartSegmentationModel[]
  removed: boolean
}> {
  if (!modelId.startsWith('custom:')) {
    throw new Error(
      'The built-in smart-segmentation model cannot be removed',
    )
  }
  const models = await readCustomModels()
  const record = models.find((candidate) => candidate.id === modelId)
  if (!record) {
    return {
      models: await listSmartSegmentationModels(),
      removed: false,
    }
  }
  await unlinkIfPresent(customModelPath(record))
  await writeCustomModels(
    models.filter((candidate) => candidate.id !== modelId),
  )
  verifiedCustomModels.delete(modelId)
  return {
    models: await listSmartSegmentationModels(),
    removed: true,
  }
}
