import { ipcMain, type WebContents } from 'electron'
import {
  downloadSmartSegmentationModel,
  getSmartSegmentationHardwareProfile,
  importSmartSegmentationModel,
  listSmartSegmentationModels,
  removeSmartSegmentationModel,
  resolveCachedDefaultSmartSegmentationModel,
  resolveSmartSegmentationModel,
  type SmartSegmentationModelStatus,
} from './smartSegmentationModels'
import {
  SmartSegmentationSidecar,
  type SidecarSegmentRequest,
} from './smartSegmentationSidecar'

type SmartSegmentationDtype =
  | 'uint8'
  | 'int8'
  | 'uint16'
  | 'int16'
  | 'uint32'
  | 'int32'
  | 'float32'
  | 'float64'

type SmartSegmentationRequest = SidecarSegmentRequest & {
  modelId: string
  dtype: SmartSegmentationDtype
  pixels: unknown
}

type SmartSegmentationStatus = SmartSegmentationModelStatus | {
  stage: 'queued' | 'loading-model' | 'running-inference'
  message: string
  progress?: number
}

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

const sidecar = new SmartSegmentationSidecar()
let queue: Promise<void> = Promise.resolve()
let preparationPromise: Promise<void> | null = null
let modelRequested = false
let shuttingDown = false

function sendStatus(
  sender: WebContents,
  requestId: string,
  status: SmartSegmentationStatus,
) {
  if (sender.isDestroyed()) return
  sender.send('smart-segmentation:status', {
    requestId,
    ...status,
  })
}

function requestPixelBuffer(value: unknown): Buffer {
  if (Buffer.isBuffer(value)) return value
  if (value instanceof ArrayBuffer) return Buffer.from(value)
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(
      value.buffer,
      value.byteOffset,
      value.byteLength,
    )
  }
  throw new Error(
    'Smart segmentation received an invalid pixel buffer',
  )
}

function validateRequest(
  request: SmartSegmentationRequest,
  pixels: Buffer,
) {
  if (!request.requestId || typeof request.requestId !== 'string') {
    throw new Error('Smart segmentation request is missing an id')
  }
  if (!request.modelId || typeof request.modelId !== 'string') {
    throw new Error('Smart segmentation request is missing a model')
  }
  if (request.mode !== 'nucleus' && request.mode !== 'cluster') {
    throw new Error('Smart segmentation target mode is invalid')
  }
  if (
    !Number.isInteger(request.channelIndex) ||
    request.channelIndex < 0
  ) {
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
    throw new Error(
      'Smart segmentation crop dimensions are invalid',
    )
  }
  const bytesPerPixel = DTYPE_BYTES[request.dtype]
  if (!bytesPerPixel) {
    throw new Error('Smart segmentation pixel dtype is invalid')
  }
  const expectedBytes =
    request.width * request.height * bytesPerPixel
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
    throw new Error(
      'Smart segmentation click is outside the crop',
    )
  }
  const hasBox =
    request.boxX0 !== undefined ||
    request.boxY0 !== undefined ||
    request.boxX1 !== undefined ||
    request.boxY1 !== undefined
  if (hasBox) {
    const { boxX0, boxY0, boxX1, boxY1 } = request
    if (
      typeof boxX0 !== 'number' ||
      typeof boxY0 !== 'number' ||
      typeof boxX1 !== 'number' ||
      typeof boxY1 !== 'number' ||
      !Number.isFinite(boxX0) ||
      !Number.isFinite(boxY0) ||
      !Number.isFinite(boxX1) ||
      !Number.isFinite(boxY1) ||
      boxX0 < 0 ||
      boxY0 < 0 ||
      boxX1 >= request.width ||
      boxY1 >= request.height ||
      boxX1 <= boxX0 ||
      boxY1 <= boxY0
    ) {
      throw new Error(
        'Smart segmentation box is outside the crop',
      )
    }
  }
  if (
    !Number.isFinite(request.sourceScaleX) ||
    !Number.isFinite(request.sourceScaleY) ||
    request.sourceScaleX <= 0 ||
    request.sourceScaleY <= 0
  ) {
    throw new Error('Smart segmentation crop scale is invalid')
  }
  if (
    request.retainWorkingMemory !== undefined &&
    typeof request.retainWorkingMemory !== 'boolean'
  ) {
    throw new Error('Smart segmentation memory policy is invalid')
  }
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const result = queue.then(task, task)
  queue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

export function prepareSmartSegmentation(): Promise<void> {
  if (preparationPromise) return preparationPromise
  if (shuttingDown || modelRequested) return Promise.resolve()
  // Share the request queue and persistent worker: an early click waits for
  // this startup instead of spawning a second process or overlapping model use.
  preparationPromise = enqueue(async () => {
    if (shuttingDown || modelRequested) return
    const started = performance.now()
    const model = await resolveCachedDefaultSmartSegmentationModel()
    // Verification is asynchronous; a click or quit may have arrived meanwhile.
    if (!model || shuttingDown || modelRequested) return
    const ready = await sidecar.start(model)
    console.info('[smart-segmentation] background preparation ready', {
      device: ready.device,
      model: ready.model,
      startupMs: performance.now() - started,
      modelLoadMs: ready.modelLoadMs,
      automaticMethod: ready.automaticMethod,
    })
  }).catch((error: unknown) => {
    // Preparation is best-effort. Normal use retains its consent/download path
    // and can retry a worker that failed during startup.
    if (!shuttingDown) {
      console.warn('[smart-segmentation] background preparation failed', error)
    }
  })
  return preparationPromise
}

export function registerSmartSegmentationIpc() {
  ipcMain.removeHandler('smart-segmentation:list-models')
  ipcMain.removeHandler('smart-segmentation:hardware')
  ipcMain.removeHandler('smart-segmentation:download-model')
  ipcMain.removeHandler('smart-segmentation:import-model')
  ipcMain.removeHandler('smart-segmentation:remove-model')
  ipcMain.removeHandler('smart-segmentation:segment')
  ipcMain.removeHandler('smart-segmentation:release-working-memory')
  ipcMain.handle('smart-segmentation:list-models', () =>
    listSmartSegmentationModels(),
  )
  ipcMain.handle('smart-segmentation:hardware', () =>
    getSmartSegmentationHardwareProfile(),
  )
  ipcMain.handle(
    'smart-segmentation:download-model',
    (event, modelId: unknown, requestId: unknown) =>
      enqueue(async () => {
        if (typeof modelId !== 'string' || typeof requestId !== 'string') {
          throw new Error(
            'Invalid smart-segmentation model download request',
          )
        }
        return downloadSmartSegmentationModel(
          event.sender,
          modelId,
          requestId,
          sendStatus,
        )
      }),
  )
  ipcMain.handle('smart-segmentation:import-model', (event) =>
    enqueue(() => importSmartSegmentationModel(event.sender)),
  )
  ipcMain.handle(
    'smart-segmentation:release-working-memory',
    () => enqueue(() => sidecar.releaseWorkingMemory()),
  )
  ipcMain.handle(
    'smart-segmentation:remove-model',
    (_event, modelId: unknown) =>
      enqueue(async () => {
        if (typeof modelId !== 'string') {
          throw new Error(
            'Invalid smart-segmentation model id',
          )
        }
        const result = await removeSmartSegmentationModel(modelId)
        if (result.removed) sidecar.dispose()
        return result.models
      }),
  )
  ipcMain.handle(
    'smart-segmentation:segment',
    (event, request: SmartSegmentationRequest) => {
      modelRequested = true
      sendStatus(event.sender, request.requestId, {
        stage: 'queued',
        message: 'Queued for smart segmentation...',
      })
      return enqueue(async () => {
        const pixels = requestPixelBuffer(request.pixels)
        validateRequest(request, pixels)
        const model = await resolveSmartSegmentationModel(
          event.sender,
          request.requestId,
          request.modelId,
          sendStatus,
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
          automaticMethod: ready.automaticMethod,
        })
        sendStatus(event.sender, request.requestId, {
          stage: 'running-inference',
          message:
            request.mode === 'nucleus' && request.boxX0 !== undefined
              ? 'Segmenting nuclei in the selected area...'
              : 'Segmenting clicked object...',
        })
        const result = await sidecar.segment(request, pixels)
        return {
          polygon: result.polygon,
          score: result.score,
          polygons: result.polygons,
          model: result.model,
          device: result.device,
          automaticMethod: result.automaticMethod,
          needsLargerCrop: result.needsLargerCrop,
          timings: result.timings,
        }
      })
    },
  )
}

export function disposeSmartSegmentation() {
  shuttingDown = true
  sidecar.dispose()
}
