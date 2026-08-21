import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import type {
  LoadedImage,
  SmartSegmentationMode,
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
  type SmartSegmentationHardwareProfile,
  type SmartSegmentationModel,
} from '../lib/smartSegmentation'
import {
  executeSmartSegmentation,
  type SmartSegmentationCommit,
  type SmartSegmentationPrompt,
} from '../lib/smartSegmentationExecution'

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

export type {
  SmartSegmentationCommit,
  SmartSegmentationPrompt,
} from '../lib/smartSegmentationExecution'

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
    if (!image || abortRef.current || !acquireSmartSegmentationLock()) return

    const generation = ++generationRef.current
    const controller = new AbortController()
    abortRef.current = controller
    lastPromptRef.current = {
      point: [prompt.point[0], prompt.point[1]],
      box: prompt.box ? { ...prompt.box } : undefined,
    }
    const requestId = crypto.randomUUID()
    requestIdRef.current = requestId
    onStart()
    setUi({
      busy: true,
      message: 'Extracting raw image crop...',
      progress: null,
      error: null,
    })

    try {
      const result = await executeSmartSegmentation({
        loader: image.loader,
        metadata: image.metadata,
        prompt,
        channelIndex: channel,
        mode,
        modelId,
        requestId,
        signal: controller.signal,
        onStatus: (status) => {
          if (generation !== generationRef.current) return
          setUi((current) => ({ ...current, ...status }))
        },
      })
      if (generation !== generationRef.current) return
      onCommit(result.commit)
      setUi({
        busy: false,
        message: result.message,
        progress: null,
        error: null,
      })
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
