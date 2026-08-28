import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { SmartSegmentationInstance } from '../lib/smartSegmentationExecution'
import type { ImageSession } from './model/imageSession'
import { wholeSlideSegmentationFor } from './model/wholeSlideSegmentation'

export function useMinimalWholeSlideSegmentation(
  session: ImageSession | null,
) {
  const store = useMemo(() => wholeSlideSegmentationFor(session), [session])
  const state = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  )
  const reset = useCallback(() => store.reset(), [store])
  const append = useCallback(
    (instances: SmartSegmentationInstance[]) => store.append(instances),
    [store],
  )
  const finish = useCallback(() => store.finish(), [store])
  const setVisible = useCallback(
    (visible: boolean) => store.setVisible(visible),
    [store],
  )
  const materializeInstance = useCallback(
    (chunkId: string, instanceIndex: number) =>
      store.materializeInstance(chunkId, instanceIndex),
    [store],
  )
  const annotationsForExport = useCallback(
    () => store.annotationsForExport(),
    [store],
  )

  return {
    ...state,
    reset,
    append,
    finish,
    setVisible,
    materializeInstance,
    annotationsForExport,
  }
}
