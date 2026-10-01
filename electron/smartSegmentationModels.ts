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
import { totalmem } from 'node:os'
import path from 'node:path'
import { smartSegmentationSidecarPath } from './smartSegmentationSidecar'

type SmartSegmentationModelType = 'vit_b' | 'vit_l' | 'vit_h' | 'vit_t'
type SmartSegmentationRecommendationLevel =
  | 'recommended'
  | 'compatible'
  | 'caution'

export type SmartSegmentationHardwareProfile = {
  systemMemoryGb: number
  acceleration: 'apple-silicon-gpu' | 'renderer-gpu' | 'cpu'
  summary: string
}

export type SmartSegmentationModelRecommendation = {
  level: SmartSegmentationRecommendationLevel
  label: string
  detail: string
}

export type SmartSegmentationModel = {
  id: string
  name: string
  modelType: SmartSegmentationModelType
  source: 'download' | 'custom'
  available: boolean
  description?: string
  recommendation: SmartSegmentationModelRecommendation
  downloadUrl?: string
}

export type ResolvedSmartSegmentationModel = {
  id: string
  name: string
  modelType: SmartSegmentationModelType
  path: string
  decoderPath?: string
  allowUnsafeCheckpoint: boolean
}

type CustomModelRecord = {
  id: string
  name: string
  modelType: SmartSegmentationModelType
  fileName: string
  sha256: string
  hasDecoder?: boolean
  importedAt: string
}

type ModelManifest = {
  url: string
  officialXxh128: string
  sha256: string
  downloadedAt: string
}

type BuiltInSmartSegmentationModel = {
  id: string
  name: string
  modelType: SmartSegmentationModelType
  fileName: string
  url: string
  officialXxh128: string
  decoder?: {
    fileName: string
    url: string
    officialXxh128: string
  }
  description: string
}

type BuiltInModelArtifact = {
  role: 'encoder' | 'decoder'
  name: string
  fileName: string
  url: string
  officialXxh128: string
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

const DEFAULT_MODEL_ID = 'builtin:vit_t_lm'
// micro-sam's registry pins xxh128 rather than SHA-256. Verify that
// authoritative hash once, then persist SHA-256 for later launches.
const BUILT_IN_MODELS: readonly BuiltInSmartSegmentationModel[] = [
  {
    id: DEFAULT_MODEL_ID,
    name: 'MicroSAM ViT-T LM',
    modelType: 'vit_t',
    fileName: 'vit_t_lm-1.1.pt',
    url:
      'https://uk1s3.embassy.ebi.ac.uk/public-datasets/bioimage.io/' +
      'faithful-chicken/1.1/files/vit_t.pt',
    officialXxh128: '72ec5074774761a6e5c05a08942f981e',
    decoder: {
      fileName: 'vit_t_lm_decoder-1.1.pt',
      url:
        'https://uk1s3.embassy.ebi.ac.uk/public-datasets/bioimage.io/' +
        'faithful-chicken/1.1/files/vit_t_decoder.pt',
      officialXxh128: '3e914a5f397b0312cdd36813031f8823',
    },
    description:
      'Tiny fast microscopy-tuned model. Lowest latency and memory; slight accuracy trade-off.',
  },
  {
    id: 'builtin:vit_b_lm',
    name: 'MicroSAM ViT-B LM',
    modelType: 'vit_b',
    fileName: 'vit_b_lm-1.2.pt',
    url:
      'https://uk1s3.embassy.ebi.ac.uk/public-datasets/bioimage.io/' +
      'diplomatic-bug/1.2/files/vit_b.pt',
    officialXxh128: 'fe9252a29f3f4ea53c15a06de471e186',
    decoder: {
      fileName: 'vit_b_lm_decoder-1.2.pt',
      url:
        'https://uk1s3.embassy.ebi.ac.uk/public-datasets/bioimage.io/' +
        'diplomatic-bug/1.2/files/vit_b_decoder.pt',
      officialXxh128: '708b15ac620e235f90bb38612c4929ba',
    },
    description:
      'Microscopy-tuned generalist model. Balanced accuracy and memory use.',
  },
  {
    id: 'builtin:vit_l_lm',
    name: 'MicroSAM ViT-L LM',
    modelType: 'vit_l',
    fileName: 'vit_l_lm-1.2.pt',
    url:
      'https://uk1s3.embassy.ebi.ac.uk/public-datasets/bioimage.io/' +
      'idealistic-rat/1.2/files/vit_l.pt',
    officialXxh128: '017f20677997d628426dec80a8018f9d',
    decoder: {
      fileName: 'vit_l_lm_decoder-1.2.pt',
      url:
        'https://uk1s3.embassy.ebi.ac.uk/public-datasets/bioimage.io/' +
        'idealistic-rat/1.2/files/vit_l_decoder.pt',
      officialXxh128: '2faeafa03819dfe03e7c46a44aaac64a',
    },
    description:
      'Larger microscopy-tuned model. Uses more unified memory and loads slower.',
  },
  {
    id: 'builtin:sam_vit_h',
    name: 'SAM ViT-H',
    modelType: 'vit_h',
    fileName: 'sam_vit_h_4b8939.pth',
    url:
      'https://dl.fbaipublicfiles.com/segment_anything/' +
      'sam_vit_h_4b8939.pth',
    officialXxh128: '97698fac30bd929c2e6d8d8cc15933c2',
    description:
      'Largest generic SAM checkpoint. Not microscopy-tuned; use only on high-memory systems.',
  },
]
const MODEL_TOOL_TIMEOUT_MS = 2 * 60 * 1000
const BYTES_PER_GIB = 1024 ** 3

const verifiedCustomModels = new Set<string>()
const verifiedBuiltInArtifacts = new Map<string, string>()
const defaultModel = BUILT_IN_MODELS[0]

function getGpuFeatureStatus(): Record<string, string> {
  try {
    return app.getGPUFeatureStatus() as unknown as Record<string, string>
  } catch {
    return {}
  }
}

function rendererGpuAvailable(): boolean {
  const status = getGpuFeatureStatus()
  return ['gpu_compositing', 'webgl', 'webgl2'].some((key) => {
    const value = status[key]
    return (
      value !== undefined &&
      value !== 'disabled' &&
      value !== 'unavailable' &&
      value !== 'off'
    )
  })
}

export function getSmartSegmentationHardwareProfile(): SmartSegmentationHardwareProfile {
  const systemMemoryGb = Math.max(
    1,
    Math.round(totalmem() / BYTES_PER_GIB),
  )
  const appleSilicon =
    process.platform === 'darwin' && process.arch === 'arm64'
  const acceleration = appleSilicon
    ? 'apple-silicon-gpu'
    : rendererGpuAvailable()
      ? 'renderer-gpu'
      : 'cpu'
  const gpuSummary =
    acceleration === 'apple-silicon-gpu'
      ? 'Apple Silicon GPU acceleration expected'
      : acceleration === 'renderer-gpu'
        ? 'renderer GPU features enabled; model runtime may still fall back to CPU'
        : 'GPU acceleration not detected; CPU fallback likely'

  return {
    systemMemoryGb,
    acceleration,
    summary: `${systemMemoryGb} GB system RAM; ${gpuSummary}`,
  }
}

function modelRecommendation(
  modelType: SmartSegmentationModelType,
  hardware: SmartSegmentationHardwareProfile,
): SmartSegmentationModelRecommendation {
  const hasMps = hardware.acceleration === 'apple-silicon-gpu'
  const memoryGb = hardware.systemMemoryGb

  if (modelType === 'vit_t') {
    if (hasMps) {
      return {
        level: 'recommended',
        label: 'Fastest option',
        detail:
          'Tiny encoder: lowest latency and memory. Try this first for large selections.',
      }
    }
    return {
      level: 'caution',
      label: 'Use with caution',
      detail:
        'Fastest supported model, but tuned expecting GPU acceleration.',
    }
  }

  if (modelType === 'vit_b') {
    if (memoryGb < 8) {
      return {
        level: 'caution',
        label: 'Lower-memory SAM option',
        detail:
          'Prefer ViT-T on low-memory systems; close other apps before trying this.',
      }
    }
    return {
      level: 'compatible',
      label: 'Balanced accuracy option',
      detail: hasMps
        ? 'Try this if ViT-T misses objects and you can spare more unified memory.'
        : 'More accurate than ViT-T on some images, but slower without GPU acceleration.',
    }
  }

  if (modelType === 'vit_l') {
    if (hasMps && memoryGb >= 24) {
      return {
        level: 'compatible',
        label: 'Higher-memory option',
        detail:
          'Try this if ViT-B misses objects and you can spare more unified memory.',
      }
    }
    return {
      level: 'caution',
      label: 'Use with caution',
      detail:
        'Usually a better fit for 24 GB or more with GPU acceleration.',
    }
  }

  if (hasMps && memoryGb >= 48) {
    return {
      level: 'compatible',
      label: 'Highest-memory option',
      detail:
        'Reserve this for high-memory GPU systems where accuracy matters more than latency.',
    }
  }
  return {
    level: 'caution',
    label: 'Not recommended for this computer',
    detail:
      'ViT-H is very memory-heavy; prefer ViT-B unless this machine has much more RAM.',
  }
}

function modelPaths() {
  const directory = path.join(app.getPath('userData'), 'models')
  return {
    directory,
    customDirectory: path.join(directory, 'custom'),
    customLibrary: path.join(directory, 'custom-models.json'),
  }
}

function builtInModelArtifacts(
  model: BuiltInSmartSegmentationModel,
): BuiltInModelArtifact[] {
  const artifacts: BuiltInModelArtifact[] = [
    {
      role: 'encoder',
      name: model.name,
      fileName: model.fileName,
      url: model.url,
      officialXxh128: model.officialXxh128,
    },
  ]
  if (model.decoder) {
    artifacts.push({
      role: 'decoder',
      name: `${model.name} automatic-instance decoder`,
      ...model.decoder,
    })
  }
  return artifacts
}

function builtInArtifactPaths(artifact: BuiltInModelArtifact) {
  const paths = modelPaths()
  return {
    file: path.join(paths.directory, artifact.fileName),
    temporary: path.join(paths.directory, `${artifact.fileName}.download`),
    manifest: path.join(paths.directory, `${artifact.fileName}.json`),
  }
}

function findBuiltInModel(
  modelId: string,
): BuiltInSmartSegmentationModel | null {
  return BUILT_IN_MODELS.find((model) => model.id === modelId) ?? null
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
  return (
    value === 'vit_b' ||
    value === 'vit_l' ||
    value === 'vit_h' ||
    value === 'vit_t'
  )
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
        (candidate.hasDecoder === undefined ||
          typeof candidate.hasDecoder === 'boolean') &&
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
  const customModels = await readCustomModels()
  const hardware = getSmartSegmentationHardwareProfile()
  return [
    ...await Promise.all(
      BUILT_IN_MODELS.map(async (model) => ({
        id: model.id,
        name: model.name,
        modelType: model.modelType,
        source: 'download' as const,
        available: (
          await Promise.all(
            builtInModelArtifacts(model).map((artifact) =>
              fileExists(builtInArtifactPaths(artifact).file),
            ),
          )
        ).every(Boolean),
        description: model.description,
        recommendation: modelRecommendation(model.modelType, hardware),
        downloadUrl: model.url,
      })),
    ),
    ...await Promise.all(
      customModels.map(async (record) => ({
        id: record.id,
        name: record.name,
        modelType: record.modelType,
        source: 'custom' as const,
        available: await fileExists(customModelPath(record)),
        recommendation: modelRecommendation(record.modelType, hardware),
      })),
    ),
  ]
}

function inspectModel(
  filePath: string,
): Promise<{
  modelType: SmartSegmentationModelType
  hasDecoder: boolean
}> {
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
        const parsed = JSON.parse(stdout) as {
          modelType?: unknown
          hasDecoder?: unknown
        }
        if (!isModelType(parsed.modelType)) {
          throw new Error(
            'The sidecar returned an unsupported model type',
          )
        }
        resolve({
          modelType: parsed.modelType,
          hasDecoder: parsed.hasDecoder === true,
        })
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
  const { modelType, hasDecoder } = await inspectModel(sourcePath)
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
    hasDecoder,
    importedAt: new Date().toISOString(),
  }
  await writeCustomModels([...existing, record])
  return {
    models: await listSmartSegmentationModels(),
    selectedModelId: id,
  }
}

async function readModelManifest(
  artifact: BuiltInModelArtifact,
  filePath: string,
): Promise<ModelManifest | null> {
  try {
    const parsed = JSON.parse(
      await readFile(filePath, 'utf8'),
    ) as ModelManifest
    if (
      parsed.url !== artifact.url ||
      parsed.officialXxh128 !== artifact.officialXxh128 ||
      !/^[a-f0-9]{64}$/.test(parsed.sha256)
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function verifyOfficialModelHash(
  filePath: string,
  expectedXxh128: string,
): Promise<void> {
  const executable = smartSegmentationSidecarPath()
  return new Promise((resolve, reject) => {
    const child = spawn(
      executable,
      [
        '--verify-model',
        filePath,
        '--expected-xxh128',
        expectedXxh128,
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
  artifact: BuiltInModelArtifact,
  temporaryPath: string,
  reportStatus: ReportModelStatus,
): Promise<string> {
  const response = await net.fetch(artifact.url, { redirect: 'follow' })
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
            ? `Downloading ${artifact.name} (${Math.round(
                received / 1048576,
              )} / ${Math.round(total / 1048576)} MB)...`
            : `Downloading ${artifact.name} (${Math.round(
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
  model: BuiltInSmartSegmentationModel,
  artifacts: readonly BuiltInModelArtifact[],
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
  const hardware = getSmartSegmentationHardwareProfile()
  const recommendation = modelRecommendation(model.modelType, hardware)
  const downloadSources = artifacts
    .map((artifact) => artifact.url)
    .join('\n')
  const options: Electron.MessageBoxOptions = {
    type: 'question',
    title: 'Download Smart Segmentation Model?',
    message: 'Smart Segment needs model weights before the first click.',
    detail:
      `Detected hardware: ${hardware.summary}.\n\n` +
      `Selected model: ${model.name}. ` +
      `${recommendation.detail}\n\n` +
      "The model will be downloaded once and stored in this app's data directory.\n\n" +
      `Download sources:\n${downloadSources}\n\n` +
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

async function writeModelManifest(
  artifact: BuiltInModelArtifact,
  manifestPath: string,
  sha256: string,
): Promise<void> {
  await writeFile(
    manifestPath,
    JSON.stringify(
      {
        url: artifact.url,
        officialXxh128: artifact.officialXxh128,
        sha256,
        downloadedAt: new Date().toISOString(),
      } satisfies ModelManifest,
      null,
      2,
    ),
  )
}

async function modelFileFingerprint(filePath: string): Promise<string | null> {
  try {
    const info = await stat(filePath, { bigint: true })
    if (!info.isFile()) return null
    // Include identity and change time so replacing a file or restoring its
    // modification time still invalidates the session's successful checksum.
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
  } catch {
    return null
  }
}

async function validateCachedArtifact(
  artifact: BuiltInModelArtifact,
  reportStatus?: (status: SmartSegmentationModelStatus) => void,
  { repairManifest = true }: { repairManifest?: boolean } = {},
): Promise<boolean> {
  const paths = builtInArtifactPaths(artifact)
  const fingerprint = await modelFileFingerprint(paths.file)
  if (fingerprint === null) {
    verifiedBuiltInArtifacts.delete(paths.file)
    return false
  }
  if (verifiedBuiltInArtifacts.get(paths.file) === fingerprint) return true
  verifiedBuiltInArtifacts.delete(paths.file)
  reportStatus?.({
    stage: 'verifying-model',
    message: `Verifying cached ${artifact.name}...`,
  })
  const manifest = await readModelManifest(artifact, paths.manifest)
  if (manifest && (await sha256File(paths.file)) === manifest.sha256) {
    // Keep the pre-verification fingerprint: a change during hashing must not
    // be remembered as verified under the changed file's metadata.
    verifiedBuiltInArtifacts.set(paths.file, fingerprint)
    return true
  }
  // Background preparation only reads an already-verified installation.
  // Leave repairs, removal of invalid files, and download consent to use-time.
  if (!repairManifest) return false
  try {
    await verifyOfficialModelHash(paths.file, artifact.officialXxh128)
    await writeModelManifest(
      artifact,
      paths.manifest,
      await sha256File(paths.file),
    )
    verifiedBuiltInArtifacts.set(paths.file, fingerprint)
    return true
  } catch {
    await unlinkIfPresent(paths.file)
    await unlinkIfPresent(paths.manifest)
    return false
  }
}

async function downloadBuiltInArtifact(
  sender: WebContents,
  requestId: string,
  artifact: BuiltInModelArtifact,
  reportStatus: ReportModelStatus,
): Promise<void> {
  const paths = builtInArtifactPaths(artifact)
  await unlinkIfPresent(paths.temporary)
  try {
    const sha256 = await downloadModel(
      sender,
      requestId,
      artifact,
      paths.temporary,
      reportStatus,
    )
    reportStatus(sender, requestId, {
      stage: 'verifying-model',
      message: `Verifying ${artifact.name}...`,
    })
    await verifyOfficialModelHash(
      paths.temporary,
      artifact.officialXxh128,
    )
    await rename(paths.temporary, paths.file)
    await writeModelManifest(artifact, paths.manifest, sha256)
  } catch (error) {
    await unlinkIfPresent(paths.temporary)
    throw error
  }
}

async function ensureBuiltInModel(
  sender: WebContents,
  requestId: string,
  model: BuiltInSmartSegmentationModel,
  reportStatus: ReportModelStatus,
  options: { confirmDownload: boolean },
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
  const artifacts = builtInModelArtifacts(model)
  const missing: BuiltInModelArtifact[] = []
  for (const artifact of artifacts) {
    if (
      !(await validateCachedArtifact(
        artifact,
        (status) => reportStatus(sender, requestId, status),
      ))
    ) {
      missing.push(artifact)
    }
  }

  if (missing.length > 0 && options.confirmDownload) {
    await confirmModelDownload(
      sender,
      requestId,
      model,
      missing,
      reportStatus,
    )
  }
  for (const artifact of missing) {
    reportStatus(sender, requestId, {
      stage: 'downloading-model',
      message: `Downloading ${artifact.name}...`,
      progress: 0,
    })
    await downloadBuiltInArtifact(
      sender,
      requestId,
      artifact,
      reportStatus,
    )
  }

  return resolveBuiltInModelPaths(model, artifacts)
}

function resolveBuiltInModelPaths(
  model: BuiltInSmartSegmentationModel,
  artifacts: BuiltInModelArtifact[],
): ResolvedSmartSegmentationModel {
  const encoder = artifacts.find((artifact) => artifact.role === 'encoder')
  const decoder = artifacts.find((artifact) => artifact.role === 'decoder')
  if (!encoder) {
    throw new Error(`Built-in model "${model.name}" has no encoder artifact`)
  }
  return {
    id: model.id,
    name: model.name,
    modelType: model.modelType,
    path: builtInArtifactPaths(encoder).file,
    decoderPath: decoder
      ? builtInArtifactPaths(decoder).file
      : undefined,
    allowUnsafeCheckpoint: true,
  }
}

export async function resolveCachedDefaultSmartSegmentationModel(): Promise<
  ResolvedSmartSegmentationModel | null
> {
  if (!(await fileExists(smartSegmentationSidecarPath()))) return null
  const artifacts = builtInModelArtifacts(defaultModel)
  for (const artifact of artifacts) {
    if (
      !(await validateCachedArtifact(artifact, undefined, { repairManifest: false }))
    ) {
      return null
    }
  }
  return resolveBuiltInModelPaths(defaultModel, artifacts)
}

export async function resolveSmartSegmentationModel(
  sender: WebContents,
  requestId: string,
  modelId: string,
  reportStatus: ReportModelStatus,
): Promise<ResolvedSmartSegmentationModel> {
  const builtInModel =
    findBuiltInModel(modelId || DEFAULT_MODEL_ID) ?? defaultModel
  if (!modelId || builtInModel.id === modelId) {
    return ensureBuiltInModel(
      sender,
      requestId,
      builtInModel,
      reportStatus,
      { confirmDownload: true },
    )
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
    decoderPath: record.hasDecoder ? modelPath : undefined,
    allowUnsafeCheckpoint: false,
  }
}

export async function downloadSmartSegmentationModel(
  sender: WebContents,
  modelId: string,
  requestId: string,
  reportStatus: ReportModelStatus,
): Promise<{
  models: SmartSegmentationModel[]
  selectedModelId: string
}> {
  const model = findBuiltInModel(modelId)
  if (!model) {
    throw new Error('Only built-in Smart Segment models can be downloaded')
  }
  await ensureBuiltInModel(sender, requestId, model, reportStatus, {
    confirmDownload: false,
  })
  return {
    models: await listSmartSegmentationModels(),
    selectedModelId: model.id,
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
