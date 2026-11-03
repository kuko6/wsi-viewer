import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { ImageSource } from '../lib/loaders'
import { releaseLocalResource } from '../lib/localResources'
import {
  openImageSession,
  type ImageSession,
} from './model/imageSession'
import { ImageSessionRegistry } from './model/imageSessionRegistry'
import type { PaneState } from './model/paneState'
import { afterViewerDiff } from './model/retireSession'
import {
  applyViewStateDelta,
  cloneViewState,
  isZeroViewStateDelta,
  matchViewStatePositionAndZoom,
  type PanZoomViewState,
  viewStateDelta,
  type ViewportController,
} from './model/viewport'

type PaneRuntime = {
  generation: number
  session: ImageSession | null
  viewState: PanZoomViewState | null
  retirement: Promise<void> | null
  viewportController: ViewportController | null
  alive: boolean
  closing: boolean
}

function createPane(): PaneState {
  return {
    id: crypto.randomUUID(),
    session: null,
    initialViewState: null,
    loading: false,
    sourceName: null,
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
    viewportController: null,
    alive: true,
    closing: false,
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

// isPaneOpen: the pane is a tab of some split, in front or not. Background
// tabs keep loading and can be closed, so they count as usable panes.
// isPaneVisible: the pane is a split's front tab, laid out on screen. Only
// those take part in view matching and synchronized movement; a background
// tab keeps the view it had when it left the front.
export function usePanePool(
  isPaneOpen: (paneId: string) => boolean,
  isPaneVisible: (paneId: string) => boolean,
) {
  const [panes, setPanes] = useState<PaneState[]>(() => [createPane()])
  const panesRef = useRef(panes)
  const runtimesRef = useRef<Map<string, PaneRuntime> | null>(null)
  if (!runtimesRef.current) {
    runtimesRef.current = new Map([[panes[0].id, createPaneRuntime()]])
  }
  const runtimes = runtimesRef.current
  const registryRef = useRef<ImageSessionRegistry | null>(null)
  if (!registryRef.current) registryRef.current = new ImageSessionRegistry()
  const registry = registryRef.current

  const commitPanes = useCallback((next: PaneState[]) => {
    panesRef.current = next
    setPanes(next)
  }, [])

  const updatePane = useCallback(
    (paneId: string, patch: Partial<Omit<PaneState, 'id'>>) => {
      const index = panesRef.current.findIndex((pane) => pane.id === paneId)
      if (index < 0) return
      const current = panesRef.current[index]
      const nextPane = { ...current, ...patch }
      if (
        current.session === nextPane.session &&
        current.initialViewState === nextPane.initialViewState &&
        current.loading === nextPane.loading &&
        current.sourceName === nextPane.sourceName &&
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
      initialViewState: PanZoomViewState | null = null,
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
        runtime?.alive && !runtime.closing && isPaneOpen(paneId),
      )
    },
    [isPaneOpen, runtimes],
  )

  const provisionEmptyPanes = useCallback((count: number): string[] => {
    const requestedCount = Math.max(0, Math.floor(count))
    if (requestedCount === 0) return []

    // Closed panes stay mounted offscreen and are reused here, so opening and
    // closing images does not churn React state. While the pool fits the
    // workspace's live viewer budget they keep their viewer and WebGL context
    // too, and a new pane costs no context creation.
    const paneIds: string[] = []
    const nextPanes = [...panesRef.current]
    for (let index = 0; index < panesRef.current.length; index += 1) {
      if (paneIds.length === requestedCount) break
      const pane = panesRef.current[index]
      if (isPaneOpen(pane.id)) continue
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
      nextPanes[index] = {
        ...pane,
        session: null,
        initialViewState: null,
        loading: false,
        sourceName: null,
        error: null,
        closing: false,
      }
      paneIds.push(pane.id)
    }

    while (paneIds.length < requestedCount) {
      const pane = createPane()
      runtimes.set(pane.id, createPaneRuntime())
      nextPanes.push(pane)
      paneIds.push(pane.id)
    }
    commitPanes(nextPanes)
    return paneIds
  }, [commitPanes, isPaneOpen, runtimes])

  const provisionEmptyPane = useCallback(
    () => provisionEmptyPanes(1)[0],
    [provisionEmptyPanes],
  )

  const discardSources = useCallback((sources: readonly ImageSource[]) => {
    for (const source of sources) releaseUnusedSource(source)
  }, [])

  const mirrorPane = useCallback(
    (sourcePaneId: string): string | null => {
      const sourceRuntime = runtimes.get(sourcePaneId)
      const session = sourceRuntime?.session
      if (!sourceRuntime || sourceRuntime.closing || !session) return null

      const targetPaneId = provisionEmptyPane()
      const targetRuntime = runtimes.get(targetPaneId)
      if (!targetRuntime) return null
      const initialViewState = sourceRuntime.viewState
        ? cloneViewState(sourceRuntime.viewState)
        : null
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
      updatePane(paneId, { loading: false, sourceName: null, error: null })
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
      updatePane(paneId, {
        loading: true,
        sourceName: source.name,
        error: null,
      })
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

  const closePane = useCallback(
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
      if (!runtime.alive) return false
      // Fully reset the pane here. The caller removes it from the layout in
      // the same task, so React batches both updates and the parked pane never
      // renders as a visible empty pane.
      runtime.closing = false
      runtime.viewState = null
      updatePane(paneId, {
        session: null,
        initialViewState: null,
        loading: false,
        sourceName: null,
        error: null,
        closing: false,
      })
      return true
    },
    [retireCurrentSession, runtimes, updatePane],
  )

  const registerViewportController = useCallback(
    (paneId: string, controller: ViewportController) => {
      const runtime = runtimes.get(paneId)
      if (!runtime?.alive) return () => undefined
      runtime.viewportController = controller
      return () => {
        if (runtime.viewportController === controller) {
          runtime.viewportController = null
        }
      }
    },
    [runtimes],
  )

  // SlideViewer holds the live view locally and restores from initialViewState
  // on mount, so a viewer about to be evicted leaves its last view there.
  const snapshotViewStates = useCallback(
    (paneIds: readonly string[]) => {
      for (const paneId of paneIds) {
        const viewState = runtimes.get(paneId)?.viewState
        if (viewState) updatePane(paneId, { initialViewState: viewState })
      }
    },
    [runtimes, updatePane],
  )

  const recordViewState = useCallback(
    (paneId: string, viewState: PanZoomViewState, synchronized: boolean) => {
      const sourceRuntime = runtimes.get(paneId)
      if (
        !sourceRuntime?.alive ||
        sourceRuntime.closing ||
        !sourceRuntime.session ||
        !isPaneOpen(paneId)
      ) {
        return
      }

      // A background tab still records its own view (for matching once it
      // is back in front) but never moves the others.
      const previousViewState = sourceRuntime.viewState
      sourceRuntime.viewState = viewState
      if (!synchronized || !previousViewState || !isPaneVisible(paneId)) {
        return
      }

      // Synchronization is deliberately delta-based. Panes can start at
      // different registered positions, then move and zoom together without
      // losing those offsets. Rotation remains local to each pane.
      const delta = viewStateDelta(previousViewState, viewState)
      if (isZeroViewStateDelta(delta)) return

      for (const [targetPaneId, targetRuntime] of runtimes) {
        if (
          targetPaneId === paneId ||
          !targetRuntime.alive ||
          targetRuntime.closing ||
          !targetRuntime.session ||
          !targetRuntime.viewState ||
          !isPaneVisible(targetPaneId)
        ) {
          continue
        }
        const nextViewState = applyViewStateDelta(
          targetRuntime.viewState,
          delta,
        )
        targetRuntime.viewState = nextViewState
        targetRuntime.viewportController?.applyViewState(nextViewState)
      }
    },
    [isPaneOpen, isPaneVisible, runtimes],
  )

  const matchVisiblePanesViewTo = useCallback(
    (sourcePaneId: string) => {
      const sourceRuntime = runtimes.get(sourcePaneId)
      if (
        !sourceRuntime?.alive ||
        sourceRuntime.closing ||
        !sourceRuntime.session ||
        !sourceRuntime.viewState ||
        !isPaneVisible(sourcePaneId)
      ) {
        return
      }

      for (const [targetPaneId, targetRuntime] of runtimes) {
        if (
          targetPaneId === sourcePaneId ||
          !targetRuntime.alive ||
          targetRuntime.closing ||
          !targetRuntime.session ||
          !isPaneVisible(targetPaneId)
        ) {
          continue
        }
        if (!targetRuntime.viewState) continue
        const nextViewState = matchViewStatePositionAndZoom(
          targetRuntime.viewState,
          sourceRuntime.viewState,
        )
        targetRuntime.viewState = nextViewState
        targetRuntime.viewportController?.applyViewState(nextViewState)
      }
    },
    [isPaneVisible, runtimes],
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
        runtime.viewportController = null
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
    provisionEmptyPanes,
    discardSources,
    mirrorPane,
    openSource,
    closeImage,
    closePane,
    dismissError,
    registerViewportController,
    snapshotViewStates,
    recordViewState,
    matchVisiblePanesViewTo,
  }
}
