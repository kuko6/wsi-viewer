import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { ImageSource } from '../lib/loaders'
import { releaseLocalResource } from '../lib/localResources'
import {
  openImageSession,
  type ImageSession,
} from './model/imageSession'
import { ImageSessionRegistry } from './model/imageSessionRegistry'
import type { MinimalPaneState } from './model/paneState'
import { afterViewerDiff } from './model/retireSession'

type PaneRuntime = {
  generation: number
  session: ImageSession | null
  viewState: object | null
  retirement: Promise<void> | null
  alive: boolean
  closing: boolean
}

function createPane(): MinimalPaneState {
  return {
    id: crypto.randomUUID(),
    session: null,
    initialViewState: null,
    loading: false,
    error: null,
    closing: false,
  }
}

function createPaneRuntime(): PaneRuntime {
  return {
    generation: 0,
    session: null,
    viewState: null,
    retirement: null,
    alive: true,
    closing: false,
  }
}

function copyViewState(viewState: object | null): object | null {
  if (!viewState) return null
  const record = viewState as Record<string, unknown>
  return {
    ...record,
    ...(Array.isArray(record.target)
      ? { target: [...record.target] }
      : {}),
  }
}

function releaseUnusedSource(source: ImageSource) {
  // A native menu registration already exists before loadImage receives it.
  // If its target pane disappeared first, no loader will own the capability.
  if (!(source instanceof File)) releaseLocalResource(source.id)
}

async function waitForPaneRetirement(runtime: PaneRuntime) {
  while (runtime.retirement) await runtime.retirement
}

export function useMinimalPanePool(
  isPaneVisible: (paneId: string) => boolean,
) {
  const [panes, setPanes] = useState<MinimalPaneState[]>(() => [createPane()])
  const panesRef = useRef(panes)
  const runtimesRef = useRef<Map<string, PaneRuntime> | null>(null)
  if (!runtimesRef.current) {
    runtimesRef.current = new Map([[panes[0].id, createPaneRuntime()]])
  }
  const runtimes = runtimesRef.current
  const registryRef = useRef<ImageSessionRegistry | null>(null)
  if (!registryRef.current) registryRef.current = new ImageSessionRegistry()
  const registry = registryRef.current

  const commitPanes = useCallback((next: MinimalPaneState[]) => {
    panesRef.current = next
    setPanes(next)
  }, [])

  const updatePane = useCallback(
    (paneId: string, patch: Partial<Omit<MinimalPaneState, 'id'>>) => {
      const index = panesRef.current.findIndex((pane) => pane.id === paneId)
      if (index < 0) return
      const current = panesRef.current[index]
      const nextPane = { ...current, ...patch }
      if (
        current.session === nextPane.session &&
        current.initialViewState === nextPane.initialViewState &&
        current.loading === nextPane.loading &&
        current.error === nextPane.error &&
        current.closing === nextPane.closing
      ) {
        return
      }
      const next = [...panesRef.current]
      next[index] = nextPane
      commitPanes(next)
    },
    [commitPanes],
  )

  const commitPaneSession = useCallback(
    (
      paneId: string,
      runtime: PaneRuntime,
      session: ImageSession | null,
      initialViewState: object | null = null,
    ) => {
      runtime.session = session
      runtime.viewState = initialViewState
      updatePane(paneId, { session, initialViewState })
    },
    [updatePane],
  )

  const retireCurrentSession = useCallback(
    (
      paneId: string,
      runtime: PaneRuntime,
      outgoing: ImageSession,
    ): Promise<void> => {
      // Keep the Viv canvas mounted, but synchronously expose the blank layer
      // before releasing the loader. Deck then gets two frames to finalize its
      // tile state through the reliable layer-diff path.
      flushSync(() => commitPaneSession(paneId, runtime, null))
      const retirement = afterViewerDiff()
        .then(() => registry.release(outgoing, paneId))
        .finally(() => {
          if (runtime.retirement === retirement) runtime.retirement = null
        })
      runtime.retirement = retirement
      return retirement
    },
    [commitPaneSession, registry],
  )

  const canUsePane = useCallback(
    (paneId: string) => {
      const runtime = runtimes.get(paneId)
      return Boolean(
        runtime?.alive && !runtime.closing && isPaneVisible(paneId),
      )
    },
    [isPaneVisible, runtimes],
  )

  const provisionEmptyPane = useCallback(() => {
    // Luma 9.2 leaves canvas observers connected after a full Deck teardown.
    // Closed panes therefore stay mounted offscreen and are reused here. The
    // number of WebGL contexts is bounded by the concurrent-pane high-water
    // mark instead of growing with every split/close cycle.
    for (const pane of panesRef.current) {
      if (isPaneVisible(pane.id)) continue
      const runtime = runtimes.get(pane.id)
      if (
        !runtime ||
        !runtime.alive ||
        runtime.closing ||
        runtime.retirement ||
        runtime.session
      ) {
        continue
      }
      runtime.generation += 1
      runtime.viewState = null
      updatePane(pane.id, {
        session: null,
        initialViewState: null,
        loading: false,
        error: null,
        closing: false,
      })
      return pane.id
    }

    const pane = createPane()
    runtimes.set(pane.id, createPaneRuntime())
    commitPanes([...panesRef.current, pane])
    return pane.id
  }, [commitPanes, isPaneVisible, runtimes, updatePane])

  const mirrorPane = useCallback(
    (sourcePaneId: string): string | null => {
      const sourceRuntime = runtimes.get(sourcePaneId)
      const session = sourceRuntime?.session
      if (!sourceRuntime || sourceRuntime.closing || !session) return null

      const targetPaneId = provisionEmptyPane()
      const targetRuntime = runtimes.get(targetPaneId)
      if (!targetRuntime) return null
      const initialViewState = copyViewState(sourceRuntime.viewState)
      registry.acquire(session, targetPaneId)
      commitPaneSession(
        targetPaneId,
        targetRuntime,
        session,
        initialViewState,
      )
      return targetPaneId
    },
    [commitPaneSession, provisionEmptyPane, registry, runtimes],
  )

  const closeImage = useCallback(
    async (paneId: string) => {
      const runtime = runtimes.get(paneId)
      if (!runtime || !runtime.alive || runtime.closing) return
      const generation = ++runtime.generation
      updatePane(paneId, { loading: false })
      await waitForPaneRetirement(runtime)
      if (
        !runtime.alive ||
        runtime.closing ||
        runtime.generation !== generation
      ) {
        return
      }
      if (runtime.session) {
        await retireCurrentSession(paneId, runtime, runtime.session)
      }
    },
    [retireCurrentSession, runtimes, updatePane],
  )

  const openSource = useCallback(
    async (paneId: string, source: ImageSource) => {
      const runtime = runtimes.get(paneId)
      if (!canUsePane(paneId) || !runtime) {
        releaseUnusedSource(source)
        return
      }

      const generation = ++runtime.generation
      updatePane(paneId, { loading: true, error: null })
      let incoming: ImageSession | null = null
      try {
        incoming = await openImageSession(source)
        if (
          !runtime.alive ||
          runtime.closing ||
          runtime.generation !== generation
        ) {
          registry.disposeUnowned(incoming)
          incoming = null
          return
        }

        await waitForPaneRetirement(runtime)
        if (
          !runtime.alive ||
          runtime.closing ||
          runtime.generation !== generation
        ) {
          registry.disposeUnowned(incoming)
          incoming = null
          return
        }

        if (runtime.session) {
          await retireCurrentSession(paneId, runtime, runtime.session)
        }
        if (
          !runtime.alive ||
          runtime.closing ||
          runtime.generation !== generation
        ) {
          registry.disposeUnowned(incoming)
          incoming = null
          return
        }

        registry.acquire(incoming, paneId)
        commitPaneSession(paneId, runtime, incoming)
        incoming = null
      } catch (caught) {
        if (incoming) registry.disposeUnowned(incoming)
        if (
          runtime.alive &&
          !runtime.closing &&
          runtime.generation === generation
        ) {
          updatePane(paneId, {
            error:
              caught instanceof Error
                ? caught.message
                : 'Unable to open the image',
          })
        }
      } finally {
        if (
          runtime.alive &&
          !runtime.closing &&
          runtime.generation === generation
        ) {
          updatePane(paneId, { loading: false })
        }
      }
    },
    [
      canUsePane,
      commitPaneSession,
      registry,
      retireCurrentSession,
      runtimes,
      updatePane,
    ],
  )

  const beginPaneClose = useCallback(
    async (paneId: string): Promise<boolean> => {
      const runtime = runtimes.get(paneId)
      if (!runtime || !runtime.alive || runtime.closing) return false
      runtime.closing = true
      runtime.generation += 1
      updatePane(paneId, { loading: false, error: null, closing: true })
      await waitForPaneRetirement(runtime)
      if (!runtime.alive) return false
      if (runtime.session) {
        await retireCurrentSession(paneId, runtime, runtime.session)
      }
      return runtime.alive
    },
    [retireCurrentSession, runtimes, updatePane],
  )

  const finishPaneClose = useCallback(
    (paneId: string) => {
      const runtime = runtimes.get(paneId)
      if (!runtime) return
      runtime.closing = false
      runtime.viewState = null
      updatePane(paneId, {
        session: null,
        initialViewState: null,
        loading: false,
        error: null,
        closing: false,
      })
    },
    [runtimes, updatePane],
  )

  const cancelPaneClose = useCallback(
    (paneId: string) => {
      const runtime = runtimes.get(paneId)
      if (!runtime?.alive) return
      runtime.closing = false
      updatePane(paneId, { closing: false })
    },
    [runtimes, updatePane],
  )

  const recordViewState = useCallback(
    (paneId: string, viewState: object) => {
      const runtime = runtimes.get(paneId)
      if (runtime?.alive && !runtime.closing && runtime.session) {
        runtime.viewState = viewState
      }
    },
    [runtimes],
  )

  const dismissError = useCallback(
    (paneId: string) => updatePane(paneId, { error: null }),
    [updatePane],
  )

  useEffect(() => {
    return () => {
      const existingRetirements: Promise<void>[] = []
      for (const runtime of runtimes.values()) {
        runtime.alive = false
        runtime.generation += 1
        if (runtime.retirement) existingRetirements.push(runtime.retirement)
        runtime.session = null
        runtime.viewState = null
      }
      void Promise.all([afterViewerDiff(), ...existingRetirements]).then(() =>
        registry.disposeAll(),
      )
    }
  }, [registry, runtimes])

  return {
    panes,
    canUsePane,
    provisionEmptyPane,
    mirrorPane,
    openSource,
    closeImage,
    beginPaneClose,
    finishPaneClose,
    cancelPaneClose,
    dismissError,
    recordViewState,
  }
}
