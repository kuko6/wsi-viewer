import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  executeWholeSlideNucleusSegmentation,
  executeSmartSegmentation,
  planWholeSlideNucleusSegmentation,
  type SmartSegmentationCommit,
  type SmartSegmentationInstance,
  type SmartSegmentationPrompt,
  type WholeSlideNucleusSegmentationPlan,
} from '../lib/smartSegmentationExecution'
import {
  acquireSmartSegmentationLock,
  DEFAULT_SMART_SEGMENTATION_MODEL_ID,
  listSmartSegmentationModels,
  onSmartSegmentationBusyChange,
  onSmartSegmentationStatus,
  releaseSmartSegmentationLock,
  type SmartSegmentationModel,
} from '../lib/smartSegmentation'
import type { SmartSegmentationMode } from '../types'
import type { ImageSession } from './model/imageSession'

export type {
  SmartSegmentationCommit,
  SmartSegmentationPrompt,
} from '../lib/smartSegmentationExecution'

type MinimalSmartSegmentationUiState = {
  busy: boolean
  operation: 'interactive' | 'whole-slide' | null
  message: string | null
  progress: number | null
  error: string | null
  prompt: SmartSegmentationPrompt | null
}

type UseMinimalSmartSegmentationArgs = {
  session: ImageSession | null
  visibleChannelIndices: number[]
  channelCount: number
  onCommit: (result: SmartSegmentationCommit) => void
  wholeSlideInstanceCount: number
  onWholeSlideReset: () => void
  onWholeSlideInstances: (instances: SmartSegmentationInstance[]) => void
  onWholeSlideFinish: () => void
}

export type MinimalSmartSegmentationController = {
  mode: SmartSegmentationMode
  setMode: (mode: SmartSegmentationMode) => void
  channel: number
  setChannel: (channel: number) => void
  models: SmartSegmentationModel[]
  modelId: string
  setModel: (modelId: string) => void
  busy: boolean
  globallyBusy: boolean
  message: string | null
  progress: number | null
  error: string | null
  prompt: SmartSegmentationPrompt | null
  wholeSlidePlan: WholeSlideNucleusSegmentationPlan | null
  wholeSlidePlanError: string | null
  wholeSlideInstanceCount: number
  wholeSlideRunning: boolean
  run: (prompt: SmartSegmentationPrompt) => Promise<void>
  runWholeSlide: () => Promise<void>
  cancel: () => void
  clearWholeSlide: () => void
  retry: () => void
}

const INITIAL_UI_STATE: MinimalSmartSegmentationUiState = {
  busy: false,
  operation: null,
  message: null,
  progress: null,
  error: null,
  prompt: null,
}

function copyPrompt(prompt: SmartSegmentationPrompt): SmartSegmentationPrompt {
  return {
    point: [prompt.point[0], prompt.point[1]],
    box: prompt.box ? { ...prompt.box } : undefined,
  }
}

function defaultChannel(
  visibleChannelIndices: number[],
): number {
  // With several visible channels the first remains the least surprising raw
  // input; composited display colors and contrast are never used for inference.
  return visibleChannelIndices[0] ?? 0
}

function isAborted(error: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    (error instanceof DOMException && error.name === 'AbortError')
  )
}

export function useMinimalSmartSegmentation({
  session,
  visibleChannelIndices,
  channelCount,
  onCommit,
  wholeSlideInstanceCount,
  onWholeSlideReset,
  onWholeSlideInstances,
  onWholeSlideFinish,
}: UseMinimalSmartSegmentationArgs): MinimalSmartSegmentationController {
  const [mode, setModeState] = useState<SmartSegmentationMode>('nucleus')
  const [channel, setChannelState] = useState(0)
  const [models, setModels] = useState<SmartSegmentationModel[]>([])
  // Defaults to the shared built-in id; falls back to the first listed model
  // once the catalog loads in case the default is ever renamed.
  const [modelId, setModelState] = useState(
    DEFAULT_SMART_SEGMENTATION_MODEL_ID,
  )
  const [ui, setUi] =
    useState<MinimalSmartSegmentationUiState>(INITIAL_UI_STATE)
  const [globallyBusy, setGloballyBusy] = useState(false)

  const generationRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const operationRef = useRef<MinimalSmartSegmentationUiState['operation']>(
    null,
  )
  const wholeSlideCountRef = useRef(0)
  const lastPromptRef = useRef<SmartSegmentationPrompt | null>(null)
  const channelExplicitRef = useRef(false)
  const onCommitRef = useRef(onCommit)
  onCommitRef.current = onCommit
  const onWholeSlideResetRef = useRef(onWholeSlideReset)
  onWholeSlideResetRef.current = onWholeSlideReset
  const onWholeSlideInstancesRef = useRef(onWholeSlideInstances)
  onWholeSlideInstancesRef.current = onWholeSlideInstances
  const onWholeSlideFinishRef = useRef(onWholeSlideFinish)
  onWholeSlideFinishRef.current = onWholeSlideFinish

  const automaticChannel = defaultChannel(visibleChannelIndices)
  const wholeSlidePlanning = useMemo(() => {
    if (!session) return { plan: null, error: null }
    try {
      return {
        plan: planWholeSlideNucleusSegmentation(
          session.loader,
          session.metadata,
        ),
        error: null,
      }
    } catch (error) {
      return {
        plan: null,
        error:
          error instanceof Error
            ? error.message
            : 'Could not plan whole-slide segmentation',
      }
    }
  }, [session])

  useEffect(() => {
    generationRef.current++
    abortRef.current?.abort()
    abortRef.current = null
    operationRef.current = null
    wholeSlideCountRef.current = 0
    lastPromptRef.current = null
    channelExplicitRef.current = false
    setChannelState(0)
    setUi(INITIAL_UI_STATE)
  }, [session])

  useEffect(() => {
    if (!session || channelExplicitRef.current) return
    setChannelState(automaticChannel)
  }, [automaticChannel, session])

  useEffect(() => onSmartSegmentationBusyChange(setGloballyBusy), [])

  useEffect(() => {
    let cancelled = false
    listSmartSegmentationModels().then((catalog) => {
      if (cancelled || catalog.length === 0) return
      setModels(catalog)
      setModelState((current) =>
        catalog.some((model) => model.id === current)
          ? current
          : catalog[0].id,
      )
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    return onSmartSegmentationStatus((status) => {
      // Model consent/download/loading events are renderer-global, so every
      // pane receives them. The shared sidecar lock allows one run at a time;
      // a non-null controller means this pane owns it. That also stops a
      // finished pane from displaying another pane's later progress.
      if (!abortRef.current) return
      // Whole-slide progress has its own stable completed/remaining field
      // counter. Crop and model events can arrive several times per field and
      // must not replace that progress display or redraw the drawer each time.
      if (operationRef.current === 'whole-slide') return
      setUi((current) => ({
        ...current,
        message: status.message,
        progress: status.progress ?? null,
      }))
    })
  }, [])

  useEffect(() => {
    const generation = generationRef
    const abort = abortRef
    return () => {
      generation.current++
      abort.current?.abort()
    }
  }, [])

  const setMode = useCallback((nextMode: SmartSegmentationMode) => {
    setModeState(nextMode)
  }, [])

  const setChannel = useCallback(
    (nextChannel: number) => {
      channelExplicitRef.current = true
      const lastChannel = Math.max(0, channelCount - 1)
      const integer = Number.isFinite(nextChannel)
        ? Math.trunc(nextChannel)
        : 0
      setChannelState(Math.max(0, Math.min(integer, lastChannel)))
    },
    [channelCount],
  )

  const setModel = useCallback((nextModelId: string) => {
    setModelState(nextModelId)
  }, [])

  const run = useCallback(
    async (nextPrompt: SmartSegmentationPrompt) => {
      if (
        !session ||
        channelCount <= 0 ||
        abortRef.current ||
        !acquireSmartSegmentationLock()
      ) {
        return
      }

      const prompt = copyPrompt(nextPrompt)
      // Channel state is reset in an effect when an image changes. Clamp the
      // captured value as well so an immediate click after replacement cannot
      // briefly address a channel index from the previous image.
      const requestChannel = Math.max(
        0,
        Math.min(Math.trunc(channel), channelCount - 1),
      )
      const generation = ++generationRef.current
      const controller = new AbortController()
      const requestId = crypto.randomUUID()
      abortRef.current = controller
      operationRef.current = 'interactive'
      lastPromptRef.current = prompt
      setUi({
        busy: true,
        operation: 'interactive',
        message: 'Extracting raw image crop...',
        progress: null,
        error: null,
        prompt,
      })

      try {
        const result = await executeSmartSegmentation({
          loader: session.loader,
          metadata: session.metadata,
          prompt,
          channelIndex: requestChannel,
          mode,
          modelId,
          requestId,
          signal: controller.signal,
          namePrefix: mode === 'nucleus' ? 'Nucleus' : 'Clump',
          onStatus: (status) => {
            if (generation !== generationRef.current) return
            setUi((current) => ({
              ...current,
              message: status.message,
              progress: status.progress,
            }))
          },
        })
        if (
          controller.signal.aborted ||
          generation !== generationRef.current
        ) {
          return
        }

        onCommitRef.current(result.commit)
        setUi({
          busy: false,
          operation: null,
          message: result.message,
          progress: null,
          error: null,
          prompt: null,
        })
      } catch (error) {
        if (
          isAborted(error, controller.signal) ||
          generation !== generationRef.current
        ) {
          return
        }
        console.error('Smart segmentation failed:', error)
        setUi({
          busy: false,
          operation: null,
          message: null,
          progress: null,
          error:
            error instanceof Error
              ? error.message
              : 'Smart segmentation failed',
          // Retain the failed prompt so the viewer can keep showing what will
          // be resubmitted if the user chooses Retry.
          prompt,
        })
      } finally {
        // The IPC inference itself cannot be cancelled. Keep the renderer-wide
        // lock until the executor settles, then discard a stale result instead
        // of allowing another pane to overlap sidecar work.
        releaseSmartSegmentationLock()
        if (generation === generationRef.current) {
          abortRef.current = null
          operationRef.current = null
        }
      }
    },
    [channel, channelCount, mode, modelId, session],
  )

  const runWholeSlide = useCallback(async () => {
    if (!session || channelCount <= 0) return
    if (!wholeSlidePlanning.plan) {
      setUi({
        ...INITIAL_UI_STATE,
        error:
          wholeSlidePlanning.error ??
          'Could not plan whole-slide segmentation',
      })
      return
    }
    if (abortRef.current || !acquireSmartSegmentationLock()) return

    const requestChannel = Math.max(
      0,
      Math.min(Math.trunc(channel), channelCount - 1),
    )
    const generation = ++generationRef.current
    const controller = new AbortController()
    const requestId = crypto.randomUUID()
    const resetWholeSlide = onWholeSlideResetRef.current
    const appendWholeSlide = onWholeSlideInstancesRef.current
    const finishWholeSlide = onWholeSlideFinishRef.current
    abortRef.current = controller
    operationRef.current = 'whole-slide'
    wholeSlideCountRef.current = 0
    lastPromptRef.current = null
    resetWholeSlide()
    setUi({
      busy: true,
      operation: 'whole-slide',
      message:
        `Preparing ${wholeSlidePlanning.plan.totalFields.toLocaleString()} ` +
        'whole-slide fields...',
      progress: 0,
      error: null,
      prompt: null,
    })

    try {
      const result = await executeWholeSlideNucleusSegmentation({
        loader: session.loader,
        metadata: session.metadata,
        channelIndex: requestChannel,
        modelId,
        requestId,
        signal: controller.signal,
        onInstances: (instances) => {
          if (
            controller.signal.aborted ||
            generation !== generationRef.current
          ) {
            return
          }
          appendWholeSlide(instances)
          wholeSlideCountRef.current += instances.length
        },
        onStatus: (status) => {
          if (generation !== generationRef.current) return
          setUi((current) =>
            current.progress === status.progress
              ? current
              : { ...current, progress: status.progress },
          )
        },
      })
      if (controller.signal.aborted) {
        throw new DOMException('Whole-slide segmentation aborted', 'AbortError')
      }
      if (generation !== generationRef.current) return
      finishWholeSlide()
      setUi({
        busy: false,
        operation: null,
        message: `Whole slide complete: ${result.message}`,
        progress: null,
        error: null,
        prompt: null,
      })
    } catch (error) {
      const aborted = isAborted(error, controller.signal)
      if (generation !== generationRef.current) return
      finishWholeSlide()
      if (aborted) {
        setUi({
          busy: false,
          operation: null,
          message:
            `Whole-slide segmentation stopped; ` +
            `${wholeSlideCountRef.current.toLocaleString()} nuclei kept`,
          progress: null,
          error: null,
          prompt: null,
        })
        return
      }
      console.error('Whole-slide smart segmentation failed:', error)
      setUi({
        busy: false,
        operation: null,
        message:
          wholeSlideCountRef.current > 0
            ? `${wholeSlideCountRef.current.toLocaleString()} nuclei kept from completed fields`
            : null,
        progress: null,
        error:
          error instanceof Error
            ? error.message
            : 'Whole-slide segmentation failed',
        prompt: null,
      })
    } finally {
      releaseSmartSegmentationLock()
      if (generation === generationRef.current) {
        abortRef.current = null
        operationRef.current = null
      }
    }
  }, [
    channel,
    channelCount,
    modelId,
    session,
    wholeSlidePlanning.error,
    wholeSlidePlanning.plan,
  ])

  const cancel = useCallback(() => {
    if (operationRef.current !== 'whole-slide' || !abortRef.current) return
    abortRef.current.abort()
    setUi((current) => ({
      ...current,
      message: 'Stopping after the current field...',
    }))
  }, [])

  const clearWholeSlide = useCallback(() => {
    if (abortRef.current) return
    onWholeSlideResetRef.current()
    setUi((current) => ({
      ...current,
      message: 'Whole-slide segmentation cleared',
      error: null,
    }))
  }, [])

  const retry = useCallback(() => {
    const prompt = lastPromptRef.current
    if (prompt) void run(prompt)
  }, [run])

  return {
    mode,
    setMode,
    channel,
    setChannel,
    models,
    modelId,
    setModel,
    busy: ui.busy,
    globallyBusy,
    message: ui.message,
    progress: ui.progress,
    error: ui.error,
    prompt: ui.prompt,
    wholeSlidePlan: wholeSlidePlanning.plan,
    wholeSlidePlanError: wholeSlidePlanning.error,
    wholeSlideInstanceCount,
    wholeSlideRunning: ui.operation === 'whole-slide',
    run,
    runWholeSlide,
    cancel,
    clearWholeSlide,
    retry,
  }
}
