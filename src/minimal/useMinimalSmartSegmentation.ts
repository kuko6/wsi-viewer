import { useCallback, useEffect, useRef, useState } from 'react'
import {
  executeSmartSegmentation,
  type SmartSegmentationCommit,
  type SmartSegmentationPrompt,
} from '../lib/smartSegmentationExecution'
import {
  acquireSmartSegmentationLock,
  DEFAULT_SMART_SEGMENTATION_MODEL_ID,
  onSmartSegmentationBusyChange,
  onSmartSegmentationStatus,
  releaseSmartSegmentationLock,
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
  channelCount: number,
): number {
  const validVisible = visibleChannelIndices.filter(
    (index) =>
      Number.isSafeInteger(index) && index >= 0 && index < channelCount,
  )
  // The single-visible-channel case is the common microscopy workflow. With
  // several visible channels the first remains the least surprising raw input;
  // composited display colors and contrast are never used for model inference.
  return validVisible.length === 1
    ? validVisible[0]
    : validVisible[0] ?? 0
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
  const [ui, setUi] =
    useState<MinimalSmartSegmentationUiState>(INITIAL_UI_STATE)
  const [globallyBusy, setGloballyBusy] = useState(false)

  const generationRef = useRef(0)
  const requestIdRef = useRef<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const lastPromptRef = useRef<SmartSegmentationPrompt | null>(null)
  const channelExplicitRef = useRef(false)
  const onCommitRef = useRef(onCommit)
  onCommitRef.current = onCommit

  const automaticChannel = defaultChannel(
    visibleChannelIndices,
    channelCount,
  )

  useEffect(() => {
    generationRef.current++
    abortRef.current?.abort()
    abortRef.current = null
    requestIdRef.current = null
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
    return onSmartSegmentationStatus((status) => {
      // Model consent/download/loading events are renderer-global. Request IDs
      // keep a pane from displaying another pane's progress while the shared
      // sidecar lock is held.
      if (status.requestId !== requestIdRef.current) return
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
      requestIdRef.current = requestId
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
          modelId: DEFAULT_SMART_SEGMENTATION_MODEL_ID,
          requestId,
          signal: controller.signal,
          namePrefix: mode === 'nucleus' ? 'Nucleus' : 'Clump',
          onStatus: (status) => {
            if (
              generation !== generationRef.current ||
              requestIdRef.current !== requestId
            ) {
              return
            }
            setUi((current) => ({
              ...current,
              message: status.message,
              progress: status.progress,
            }))
          },
        })
        if (
          controller.signal.aborted ||
          generation !== generationRef.current ||
          requestIdRef.current !== requestId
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
          requestIdRef.current = null
        }
      }
    },
    [channel, channelCount, mode, session],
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
