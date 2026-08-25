import { useCallback, useEffect, useRef, useState } from 'react'
import {
  executeSmartSegmentation,
  type SmartSegmentationCommit,
  type SmartSegmentationPrompt,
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
  run: (prompt: SmartSegmentationPrompt) => Promise<void>
  retry: () => void
}

const INITIAL_UI_STATE: MinimalSmartSegmentationUiState = {
  busy: false,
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
  const lastPromptRef = useRef<SmartSegmentationPrompt | null>(null)
  const channelExplicitRef = useRef(false)
  const onCommitRef = useRef(onCommit)
  onCommitRef.current = onCommit

  const automaticChannel = defaultChannel(visibleChannelIndices)

  useEffect(() => {
    generationRef.current++
    abortRef.current?.abort()
    abortRef.current = null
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
      lastPromptRef.current = prompt
      setUi({
        busy: true,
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
        }
      }
    },
    [channel, channelCount, mode, modelId, session],
  )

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
    run,
    retry,
  }
}
