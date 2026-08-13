import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { ImageSource } from '../../lib/loaders'
import { releaseLocalResource } from '../../lib/localResources'
import {
  openImageSession,
  type ImageSession,
} from '../model/imageSession'
import { ImageSessionRegistry } from '../model/imageSessionRegistry'
import { afterViewerDiff } from '../model/retireSession'
import {
  reportMinimalMenuState,
  subscribeMinimalMenu,
} from '../nativeMenu'
import { MinimalPane, type MinimalPaneState } from './MinimalPane'

type PaneRuntime = {
  generation: number
  session: ImageSession | null
  retirement: Promise<void> | null
  alive: boolean
}

function createPane(): MinimalPaneState {
  return {
    id: crypto.randomUUID(),
    session: null,
    loading: false,
    error: null,
  }
}

function createPaneRuntime(): PaneRuntime {
  return {
    generation: 0,
    session: null,
    retirement: null,
    alive: true,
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

export function MinimalWorkspace() {
  const [panes, setPanes] = useState<MinimalPaneState[]>(() => [createPane()])
  const panesRef = useRef(panes)
  const [activePaneId, setActivePaneId] = useState(panes[0].id)
  const activePaneIdRef = useRef(activePaneId)

  const runtimesRef = useRef<Map<string, PaneRuntime> | null>(null)
  if (!runtimesRef.current) {
    runtimesRef.current = new Map([[panes[0].id, createPaneRuntime()]])
  }
  const registryRef = useRef<ImageSessionRegistry | null>(null)
  if (!registryRef.current) registryRef.current = new ImageSessionRegistry()
  const registry = registryRef.current

  const activatePane = useCallback((paneId: string) => {
    activePaneIdRef.current = paneId
    setActivePaneId(paneId)
  }, [])

  const updatePane = useCallback(
    (paneId: string, patch: Partial<Omit<MinimalPaneState, 'id'>>) => {
      const index = panesRef.current.findIndex((pane) => pane.id === paneId)
      if (index < 0) return
      const current = panesRef.current[index]
      const nextPane = { ...current, ...patch }
      if (
        current.session === nextPane.session &&
        current.loading === nextPane.loading &&
        current.error === nextPane.error
      ) {
        return
      }
      const next = [...panesRef.current]
      next[index] = nextPane
      panesRef.current = next
      setPanes(next)
    },
    [],
  )

  const commitPaneSession = useCallback(
    (paneId: string, runtime: PaneRuntime, session: ImageSession | null) => {
      runtime.session = session
      updatePane(paneId, { session })
    },
    [updatePane],
  )

  const retireCurrentSession = useCallback(
    (
      paneId: string,
      runtime: PaneRuntime,
      outgoing: ImageSession,
    ): Promise<void> => {
      // Commit blank synchronously before starting the frame barrier. This is
      // the lifecycle boundary deck needs in order to finalize the old tile
      // layer without destroying the pane's long-lived WebGL context.
      flushSync(() => commitPaneSession(paneId, runtime, null))

      const retirement = afterViewerDiff()
        .then(() => registry.release(outgoing, paneId))
        .finally(() => {
          if (runtime.retirement === retirement) {
            runtime.retirement = null
          }
        })
      runtime.retirement = retirement
      return retirement
    },
    [commitPaneSession, registry],
  )

  const closeImage = useCallback(
    async (paneId: string) => {
      const runtime = runtimesRef.current?.get(paneId)
      if (!runtime || !runtime.alive) return
      const generation = ++runtime.generation
      updatePane(paneId, { loading: false })

      await waitForPaneRetirement(runtime)
      if (!runtime.alive || runtime.generation !== generation) return
      const outgoing = runtime.session
      if (outgoing) {
        await retireCurrentSession(paneId, runtime, outgoing)
      }
    },
    [retireCurrentSession, updatePane],
  )

  const openSource = useCallback(
    async (paneId: string, source: ImageSource) => {
      const runtime = runtimesRef.current?.get(paneId)
      if (!runtime || !runtime.alive) {
        releaseUnusedSource(source)
        return
      }

      const generation = ++runtime.generation
      updatePane(paneId, { loading: true, error: null })
      let incoming: ImageSession | null = null
      try {
        incoming = await openImageSession(source)
        if (!runtime.alive || runtime.generation !== generation) {
          registry.disposeUnowned(incoming)
          incoming = null
          return
        }

        // A close or older replacement may already have committed blank. A
        // newer image must not overtake that pane's two-frame deck diff.
        await waitForPaneRetirement(runtime)
        if (!runtime.alive || runtime.generation !== generation) {
          registry.disposeUnowned(incoming)
          incoming = null
          return
        }

        const outgoing = runtime.session
        if (outgoing) {
          await retireCurrentSession(paneId, runtime, outgoing)
        }
        if (!runtime.alive || runtime.generation !== generation) {
          registry.disposeUnowned(incoming)
          incoming = null
          return
        }

        registry.acquire(incoming, paneId)
        commitPaneSession(paneId, runtime, incoming)
        incoming = null
      } catch (caught) {
        if (incoming) registry.disposeUnowned(incoming)
        if (runtime.alive && runtime.generation === generation) {
          updatePane(paneId, {
            error:
              caught instanceof Error
                ? caught.message
                : 'Unable to open the image',
          })
        }
      } finally {
        if (runtime.alive && runtime.generation === generation) {
          updatePane(paneId, { loading: false })
        }
      }
    },
    [commitPaneSession, registry, retireCurrentSession, updatePane],
  )

  useEffect(() => {
    return subscribeMinimalMenu({
      openImage: (source) => {
        void openSource(activePaneIdRef.current, source)
      },
      closeImage: () => {
        void closeImage(activePaneIdRef.current)
      },
    })
  }, [closeImage, openSource])

  const activePane = panes.find((pane) => pane.id === activePaneId)
  useEffect(() => {
    reportMinimalMenuState(activePane?.session != null)
  }, [activePane?.session])

  useEffect(() => {
    const runtimes = runtimesRef.current
    return () => {
      if (!runtimes) return
      const existingRetirements: Promise<void>[] = []
      for (const runtime of runtimes.values()) {
        runtime.alive = false
        runtime.generation += 1
        if (runtime.retirement) {
          existingRetirements.push(runtime.retirement)
        }
        runtime.session = null
      }

      // Let every mounted viewer finalize first. Any load resolving after this
      // point sees alive=false and disposes its unowned result directly.
      void Promise.all([afterViewerDiff(), ...existingRetirements]).then(() =>
        registry.disposeAll(),
      )
    }
  }, [registry])

  return (
    <div className="minimal-app">
      {panes.map((pane) => (
        <MinimalPane
          key={pane.id}
          pane={pane}
          active={pane.id === activePaneId}
          onActivate={() => activatePane(pane.id)}
          onOpenSource={(source) => void openSource(pane.id, source)}
          onCloseImage={() => void closeImage(pane.id)}
          onDismissError={() => updatePane(pane.id, { error: null })}
        />
      ))}
    </div>
  )
}
