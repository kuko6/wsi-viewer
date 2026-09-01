import type {
  AnnotationPoint,
  SmartSegmentationMode,
} from '../types'

// TinyViT model: lowest latency and memory on supported hardware; the
// catalog keeps ViT-B/L/H selectable for accuracy-critical work.
export const DEFAULT_SMART_SEGMENTATION_MODEL_ID = 'builtin:vit_t_lm'

export type SmartSegmentationStage =
  | 'queued'
  | 'awaiting-model-consent'
  | 'downloading-model'
  | 'verifying-model'
  | 'loading-model'
  | 'running-inference'

export type SmartSegmentationStatus = {
  requestId: string
  stage: SmartSegmentationStage
  message: string
  progress?: number
}

export type SmartSegmentationRequest = {
  requestId: string
  modelId: string
  mode: SmartSegmentationMode
  channelIndex: number
  width: number
  height: number
  dtype: SmartSegmentationDtype
  clickX: number
  clickY: number
  boxX0?: number
  boxY0?: number
  boxX1?: number
  boxY1?: number
  sourceScaleX: number
  sourceScaleY: number
  attempt: number
  /** Keep the model allocator warm until an explicit batch release. */
  retainWorkingMemory?: boolean
  pixels: ArrayBuffer
}

export type SmartSegmentationModel = {
  id: string
  name: string
  modelType: 'vit_b' | 'vit_l' | 'vit_h' | 'vit_t'
  source: 'download' | 'custom'
  available: boolean
  description?: string
  recommendation: {
    level: 'recommended' | 'compatible' | 'caution'
    label: string
    detail: string
  }
  downloadUrl?: string
}

export type SmartSegmentationHardwareProfile = {
  systemMemoryGb: number
  acceleration: 'apple-silicon-gpu' | 'renderer-gpu' | 'cpu'
  summary: string
}

export type SmartSegmentationModelImportResult = {
  models: SmartSegmentationModel[]
  selectedModelId: string | null
}

export type SmartSegmentationModelDownloadResult = {
  models: SmartSegmentationModel[]
  selectedModelId: string
}

export type SmartSegmentationResponse = {
  /** Single-object path (point prompt or cluster mode). */
  polygon?: AnnotationPoint[]
  score?: number
  /** Multi-nucleus path (nucleus mode with a dragged box). */
  polygons?: { polygon: AnnotationPoint[]; score: number }[]
  model: string
  device: string
  automaticMethod?: 'ais' | 'amg'
  needsLargerCrop: boolean
  timings: {
    normalizeMs: number
    embeddingMs: number
    inferenceMs: number
    postprocessMs: number
    totalMs: number
  }
}

export type SmartSegmentationDtype =
  | 'uint8'
  | 'int8'
  | 'uint16'
  | 'int16'
  | 'uint32'
  | 'int32'
  | 'float32'
  | 'float64'

const statusTarget = new EventTarget()
const busyTarget = new EventTarget()
const modelTarget = new EventTarget()
const ipc = typeof window !== 'undefined' ? window.ipcRenderer : undefined
let globallyBusy = false

ipc?.on(
  'smart-segmentation:status',
  (status: SmartSegmentationStatus) => {
    statusTarget.dispatchEvent(
      new CustomEvent<SmartSegmentationStatus>('status', { detail: status }),
    )
  },
)

export function onSmartSegmentationStatus(
  handler: (status: SmartSegmentationStatus) => void,
): () => void {
  const listener = (event: Event) => {
    handler((event as CustomEvent<SmartSegmentationStatus>).detail)
  }
  statusTarget.addEventListener('status', listener)
  return () => statusTarget.removeEventListener('status', listener)
}

export function acquireSmartSegmentationLock(): boolean {
  if (globallyBusy) return false
  globallyBusy = true
  busyTarget.dispatchEvent(new CustomEvent<boolean>('busy', { detail: true }))
  return true
}

export function releaseSmartSegmentationLock() {
  if (!globallyBusy) return
  globallyBusy = false
  busyTarget.dispatchEvent(new CustomEvent<boolean>('busy', { detail: false }))
}

export function onSmartSegmentationBusyChange(
  handler: (busy: boolean) => void,
): () => void {
  handler(globallyBusy)
  const listener = (event: Event) => {
    handler((event as CustomEvent<boolean>).detail)
  }
  busyTarget.addEventListener('busy', listener)
  return () => busyTarget.removeEventListener('busy', listener)
}

export async function requestSmartSegmentation(
  request: SmartSegmentationRequest,
): Promise<SmartSegmentationResponse> {
  if (!ipc) {
    throw new Error('Smart segmentation is available only in Electron')
  }
  return ipc.invoke<SmartSegmentationResponse>(
    'smart-segmentation:segment',
    request,
  )
}

export async function releaseSmartSegmentationWorkingMemory(): Promise<void> {
  if (!ipc) return
  await ipc.invoke('smart-segmentation:release-working-memory')
}

export async function listSmartSegmentationModels(): Promise<
  SmartSegmentationModel[]
> {
  if (!ipc) return []
  return ipc.invoke<SmartSegmentationModel[]>('smart-segmentation:list-models')
}

export async function getSmartSegmentationHardware(): Promise<SmartSegmentationHardwareProfile | null> {
  if (!ipc) return null
  return ipc.invoke<SmartSegmentationHardwareProfile>(
    'smart-segmentation:hardware',
  )
}

export function onSmartSegmentationModelsChange(
  handler: (models: SmartSegmentationModel[]) => void,
): () => void {
  const listener = (event: Event) => {
    handler((event as CustomEvent<SmartSegmentationModel[]>).detail)
  }
  modelTarget.addEventListener('models', listener)
  return () => modelTarget.removeEventListener('models', listener)
}

export async function importSmartSegmentationModel(): Promise<
  SmartSegmentationModelImportResult
> {
  if (!ipc) {
    throw new Error('Smart segmentation is available only in Electron')
  }
  const result = await ipc.invoke<SmartSegmentationModelImportResult>(
    'smart-segmentation:import-model',
  )
  modelTarget.dispatchEvent(
    new CustomEvent<SmartSegmentationModel[]>('models', {
      detail: result.models,
    }),
  )
  return result
}

export async function downloadSmartSegmentationModel(
  modelId: string,
  requestId: string,
): Promise<SmartSegmentationModelDownloadResult> {
  if (!ipc) {
    throw new Error('Smart segmentation is available only in Electron')
  }
  const result = await ipc.invoke<SmartSegmentationModelDownloadResult>(
    'smart-segmentation:download-model',
    modelId,
    requestId,
  )
  modelTarget.dispatchEvent(
    new CustomEvent<SmartSegmentationModel[]>('models', {
      detail: result.models,
    }),
  )
  return result
}

export async function removeSmartSegmentationModel(
  modelId: string,
): Promise<SmartSegmentationModel[]> {
  if (!ipc) {
    throw new Error('Smart segmentation is available only in Electron')
  }
  const models = await ipc.invoke<SmartSegmentationModel[]>(
    'smart-segmentation:remove-model',
    modelId,
  )
  modelTarget.dispatchEvent(
    new CustomEvent<SmartSegmentationModel[]>('models', { detail: models }),
  )
  return models
}
