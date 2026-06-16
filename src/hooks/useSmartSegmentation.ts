import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import type {
  AnnotationPoint,
  LoadedImage,
  SmartSegmentationMode,
  SmartSegmentationProvenance,
} from '../types'
import {
  acquireSmartSegmentationLock,
  DEFAULT_SMART_SEGMENTATION_MODEL_ID,
  downloadSmartSegmentationModel,
  getSmartSegmentationHardware,
  importSmartSegmentationModel,
  listSmartSegmentationModels,
  onSmartSegmentationBusyChange,
  onSmartSegmentationModelsChange,
  onSmartSegmentationStatus,
  releaseSmartSegmentationLock,
  removeSmartSegmentationModel,
  requestSmartSegmentation,
  type SmartSegmentationHardwareProfile,
  type SmartSegmentationModel,
} from '../lib/smartSegmentation'
import { extractSmartSegmentationCrop } from '../lib/smartSegmentationCrop'

const MIN_POLYGON_VERTEX_COUNT = 3

export type SmartSegmentationPrompt = {
  point: AnnotationPoint
  box?: {
    minX: number
    minY: number
    maxX: number
    maxY: number
  }
}

type SmartSegmentationUiState = {
  busy: boolean
  message: string | null
  progress: number | null
  error: string | null
}

type SmartSegmentationModelUiState = {
  modelId: string | null
  message: string | null
  progress: number | null
  error: string | null
}

export type SmartSegmentationCommit = {
  points: AnnotationPoint[]
  namePrefix: string
  provenance: SmartSegmentationProvenance
}

type UseSmartSegmentationArgs = {
  image: LoadedImage | null
  visibleChannelIndices: number[]
  channelCount: number
  onStart: () => void
  onCommit: (result: SmartSegmentationCommit) => void
}

const INITIAL_UI_STATE: SmartSegmentationUiState = {
  busy: false,
  message: null,
  progress: null,
  error: null,
}

const INITIAL_MODEL_UI_STATE: SmartSegmentationModelUiState = {
  modelId: null,
  message: null,
  progress: null,
  error: null,
}

export function useSmartSegmentation({
  image,
  visibleChannelIndices,
  channelCount,
  onStart,
  onCommit,
}: UseSmartSegmentationArgs) {
  const [mode, setMode] = useState<SmartSegmentationMode>('nucleus')
  const [channel, setChannel] = useState(0)
  const [models, setModels] = useState<SmartSegmentationModel[]>([])
  const [hardware, setHardware] =
    useState<SmartSegmentationHardwareProfile | null>(null)
  const [modelId, setModelId] = useState(
    () =>
      localStorage.getItem('smart-segmentation:model-id') ??
      DEFAULT_SMART_SEGMENTATION_MODEL_ID,
  )
  const [modelBusy, setModelBusy] = useState(false)
  const [modelStatus, setModelStatus] =
    useState<SmartSegmentationModelUiState>(INITIAL_MODEL_UI_STATE)
  const [ui, setUi] = useState<SmartSegmentationUiState>(INITIAL_UI_STATE)
  const [globallyBusy, setGloballyBusy] = useState(false)

  const generationRef = useRef(0)
  const requestIdRef = useRef<string | null>(null)
  const modelDownloadRequestIdRef = useRef<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const lastPromptRef = useRef<SmartSegmentationPrompt | null>(null)
  const visibleChannelSignature = visibleChannelIndices.join(',')

  useEffect(() => {
    generationRef.current++
    abortRef.current?.abort()
    abortRef.current = null
    requestIdRef.current = null
    lastPromptRef.current = null
    setUi(INITIAL_UI_STATE)
  }, [image])

  useEffect(() => {
    const generation = generationRef
    const abort = abortRef
    return () => {
      generation.current++
      abort.current?.abort()
    }
  }, [])

  useEffect(() => {
    return onSmartSegmentationStatus((status) => {
      if (status.requestId !== requestIdRef.current) return
      setUi((current) => ({
        ...current,
        message: status.message,
        progress: status.progress ?? null,
      }))
    })
  }, [])

  useEffect(() => {
    return onSmartSegmentationStatus((status) => {
      if (status.requestId !== modelDownloadRequestIdRef.current) return
      setModelStatus((current) => ({
        ...current,
        message: status.message,
        progress: status.progress ?? null,
      }))
    })
  }, [])

  useEffect(
    () => onSmartSegmentationBusyChange(setGloballyBusy),
    [],
  )

  useEffect(() => {
    let active = true
    const updateModels = (nextModels: SmartSegmentationModel[]) => {
      if (!active) return
      setModels(nextModels)
      setModelId((current) => {
        const next = nextModels.some((model) => model.id === current)
          ? current
          : DEFAULT_SMART_SEGMENTATION_MODEL_ID
        localStorage.setItem('smart-segmentation:model-id', next)
        return next
      })
    }
    const unsubscribe = onSmartSegmentationModelsChange(updateModels)
    void getSmartSegmentationHardware()
      .then((nextHardware) => {
        if (active) setHardware(nextHardware)
      })
      .catch(() => {
        if (active) setHardware(null)
      })
    void listSmartSegmentationModels()
      .then(updateModels)
      .catch((error) => {
        if (!active) return
        setUi((current) => ({
          ...current,
          error:
            error instanceof Error
              ? error.message
              : 'Could not load smart-segmentation models',
        }))
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  // A single visible channel is an unambiguous default. Otherwise preserve the
  // user's selection and only clamp it when the image has fewer channels.
  useEffect(() => {
    if (visibleChannelIndices.length === 1) {
      setChannel(visibleChannelIndices[0])
      return
    }
    setChannel((current) =>
      Math.max(0, Math.min(current, Math.max(0, channelCount - 1))),
    )
  }, [channelCount, visibleChannelIndices, visibleChannelSignature])

  const selectModel = useCallback((nextModelId: string) => {
    setModelId(nextModelId)
    localStorage.setItem('smart-segmentation:model-id', nextModelId)
  }, [])

  const addModel = useCallback(async () => {
    setModelBusy(true)
    setModelStatus(INITIAL_MODEL_UI_STATE)
    try {
      const result = await importSmartSegmentationModel()
      setModels(result.models)
      if (result.selectedModelId) {
        selectModel(result.selectedModelId)
      }
      setUi((current) => ({ ...current, error: null }))
    } catch (error) {
      setUi((current) => ({
        ...current,
        error: error instanceof Error ? error.message : 'Could not add model',
      }))
    } finally {
      setModelBusy(false)
    }
  }, [selectModel])

  const downloadModel = useCallback(async (targetModelId: string) => {
    const requestId = crypto.randomUUID()
    modelDownloadRequestIdRef.current = requestId
    setModelBusy(true)
    setModelStatus({
      modelId: targetModelId,
      message: 'Preparing model download...',
      progress: null,
      error: null,
    })
    try {
      const result = await downloadSmartSegmentationModel(
        targetModelId,
        requestId,
      )
      setModels(result.models)
      selectModel(result.selectedModelId)
      setModelStatus({
        modelId: result.selectedModelId,
        message: 'Model ready',
        progress: null,
        error: null,
      })
      setUi((current) => ({ ...current, error: null }))
    } catch (error) {
      setModelStatus({
        modelId: targetModelId,
        message: null,
        progress: null,
        error:
          error instanceof Error
            ? error.message
            : 'Could not download model',
      })
    } finally {
      setModelBusy(false)
      if (modelDownloadRequestIdRef.current === requestId) {
        modelDownloadRequestIdRef.current = null
      }
    }
  }, [selectModel])

  const removeSelectedModel = useCallback(async () => {
    const selected = models.find((model) => model.id === modelId)
    if (!selected || selected.source !== 'custom') return
    if (!window.confirm(`Remove "${selected.name}" from Smart Segment?`)) return

    setModelBusy(true)
    try {
      const nextModels = await removeSmartSegmentationModel(selected.id)
      setModels(nextModels)
      selectModel(DEFAULT_SMART_SEGMENTATION_MODEL_ID)
      setUi((current) => ({ ...current, error: null }))
    } catch (error) {
      setUi((current) => ({
        ...current,
        error:
          error instanceof Error ? error.message : 'Could not remove model',
      }))
    } finally {
      setModelBusy(false)
    }
  }, [modelId, models, selectModel])

  const run = useCallback(async (prompt: SmartSegmentationPrompt) => {
    const { point } = prompt
    if (!image || abortRef.current || !acquireSmartSegmentationLock()) return

    const generation = ++generationRef.current
    const controller = new AbortController()
    abortRef.current = controller
    lastPromptRef.current = {
      point: [point[0], point[1]],
      box: prompt.box ? { ...prompt.box } : undefined,
    }
    const requestId = crypto.randomUUID()
    requestIdRef.current = requestId
    const started = performance.now()
    onStart()
    setUi({
      busy: true,
      message: 'Extracting raw image crop...',
      progress: null,
      error: null,
    })

    try {
      let previousCropSize = ''
      for (let attempt = 0; attempt < 3; attempt++) {
        const cropStarted = performance.now()
        const crop = await extractSmartSegmentationCrop({
          loader: image.loader,
          metadata: image.metadata,
          point,
          box: prompt.box,
          channelIndex: channel,
          mode,
          attempt,
          signal: controller.signal,
        })
        const cropExtractionMs = performance.now() - cropStarted
        if (generation !== generationRef.current) return
        const cropSize =
          `${Math.round(crop.width * crop.sourceScaleX)}x` +
          `${Math.round(crop.height * crop.sourceScaleY)}`
        setUi((current) => ({
          ...current,
          message:
            attempt === 0
              ? 'Preparing smart segmentation...'
              : `Retrying with a larger crop (${attempt + 1}/3)...`,
          progress: null,
        }))

        const promptBox = prompt.box
        const modelBox = promptBox
          ? {
              boxX0: Math.max(
                0,
                Math.min(
                  crop.width - 1,
                  (promptBox.minX - crop.originX) / crop.sourceScaleX,
                ),
              ),
              boxY0: Math.max(
                0,
                Math.min(
                  crop.height - 1,
                  (promptBox.minY - crop.originY) / crop.sourceScaleY,
                ),
              ),
              boxX1: Math.max(
                0,
                Math.min(
                  crop.width - 1,
                  (promptBox.maxX - crop.originX) / crop.sourceScaleX,
                ),
              ),
              boxY1: Math.max(
                0,
                Math.min(
                  crop.height - 1,
                  (promptBox.maxY - crop.originY) / crop.sourceScaleY,
                ),
              ),
            }
          : undefined

        const response = await requestSmartSegmentation({
          requestId,
          modelId,
          mode,
          channelIndex: channel,
          width: crop.width,
          height: crop.height,
          dtype: crop.dtype,
          clickX: crop.clickX,
          clickY: crop.clickY,
          ...modelBox,
          sourceScaleX: crop.sourceScaleX,
          sourceScaleY: crop.sourceScaleY,
          attempt,
          pixels: crop.pixels,
        })
        if (generation !== generationRef.current) return
        if (response.needsLargerCrop) {
          if (attempt === 2 || cropSize === previousCropSize) {
            throw new Error(
              crop.reachedImageBoundary
                ? 'The object reaches the image boundary and cannot be segmented completely'
                : 'The object is larger than the maximum smart-segmentation crop',
            )
          }
          previousCropSize = cropSize
          continue
        }
        if (response.polygon.length < MIN_POLYGON_VERTEX_COUNT) {
          throw new Error('The model did not return a usable object outline')
        }

        const points = response.polygon.map(
          ([x, y]) => [x + crop.originX, y + crop.originY] as AnnotationPoint,
        )
        const channelName =
          image.metadata?.Pixels?.Channels?.[channel]?.Name ??
          `Channel ${channel}`
        onCommit({
          points,
          namePrefix: mode === 'nucleus' ? 'Nucleus' : 'Cluster',
          provenance: {
            mode,
            channelIndex: channel,
            channelName,
            prompt: prompt.box ? 'box' : 'point',
            box: prompt.box ? { ...prompt.box } : undefined,
            model: response.model,
            score: response.score,
            generationTimeMs: performance.now() - started,
            cropAttempts: attempt + 1,
          },
        })
        console.info('[smart-segmentation] click timings', {
          mode,
          channelIndex: channel,
          prompt: prompt.box ? 'box' : 'point',
          cropExtractionMs,
          embeddingMs: response.timings.embeddingMs,
          inferenceMs: response.timings.inferenceMs,
          modelTotalMs: response.timings.totalMs,
          clickTotalMs: performance.now() - started,
          attempt: attempt + 1,
          device: response.device,
        })
        setUi({
          busy: false,
          message:
            `Segmented on ${response.device} in ` +
            `${response.timings.totalMs.toFixed(0)} ms`,
          progress: null,
          error: null,
        })
        return
      }
    } catch (error) {
      if (
        controller.signal.aborted ||
        generation !== generationRef.current
      ) {
        return
      }
      console.error('Smart segmentation failed:', error)
      setUi({
        busy: false,
        message: null,
        progress: null,
        error:
          error instanceof Error ? error.message : 'Smart segmentation failed',
      })
    } finally {
      releaseSmartSegmentationLock()
      if (generation === generationRef.current) {
        abortRef.current = null
        requestIdRef.current = null
      }
    }
  }, [channel, image, mode, modelId, onCommit, onStart])

  const retry = useCallback(() => {
    const prompt = lastPromptRef.current
    if (prompt) void run(prompt)
  }, [run])

  return {
    addModel,
    channel,
    downloadModel,
    globallyBusy,
    hardware,
    modelBusy,
    modelId,
    models,
    modelStatus,
    mode,
    removeSelectedModel,
    retry,
    run,
    selectModel,
    setChannel,
    setMode,
    ui,
  }
}
