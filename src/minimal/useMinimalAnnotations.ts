import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useSyncExternalStore,
} from 'react'
import { saveAnnotationsGeoJson } from '../lib/annotationExport'
import type { AnnotationPoint } from '../types'
import { prepareFreehandPoints } from './lib/freehandAnnotation'
import {
  annotationDocumentFor,
  type AnnotationDocumentStore,
} from './model/annotationDocument'
import type { ImageSession } from './model/imageSession'

type MinimalAnnotationTool = 'freehand' | null

type PaneAnnotationState = {
  session: ImageSession | null
  tool: MinimalAnnotationTool
  selectedAnnotationId: string | null
}

type PaneAnnotationAction =
  | { type: 'reset'; session: ImageSession | null }
  | {
      type: 'set-tool'
      session: ImageSession | null
      tool: MinimalAnnotationTool
    }
  | {
      type: 'select'
      session: ImageSession | null
      id: string | null
    }

function paneAnnotationReducer(
  state: PaneAnnotationState,
  action: PaneAnnotationAction,
): PaneAnnotationState {
  if (action.type === 'reset') {
    return {
      session: action.session,
      tool: null,
      selectedAnnotationId: null,
    }
  }
  const current =
    state.session === action.session
      ? state
      : {
          session: action.session,
          tool: null,
          selectedAnnotationId: null,
        }
  if (action.type === 'set-tool') {
    return current.tool === action.tool
      ? current
      : { ...current, tool: action.tool }
  }
  return current.selectedAnnotationId === action.id
    ? current
    : { ...current, selectedAnnotationId: action.id }
}

function annotationExists(store: AnnotationDocumentStore, id: string): boolean {
  return store
    .getSnapshot()
    .annotations.some((annotation) => annotation.id === id)
}

export function useMinimalAnnotations(session: ImageSession | null) {
  const documentStore = useMemo(() => annotationDocumentFor(session), [session])
  const document = useSyncExternalStore(
    documentStore.subscribe,
    documentStore.getSnapshot,
    documentStore.getSnapshot,
  )
  const [paneState, paneDispatch] = useReducer(paneAnnotationReducer, {
    session,
    tool: null,
    selectedAnnotationId: null,
  })

  useEffect(() => {
    paneDispatch({ type: 'reset', session })
  }, [session])

  const localStateMatchesSession = paneState.session === session
  const tool = session && localStateMatchesSession ? paneState.tool : null
  const selectedCandidate = localStateMatchesSession
    ? paneState.selectedAnnotationId
    : null
  const selectedAnnotationId =
    selectedCandidate && annotationExists(documentStore, selectedCandidate)
      ? selectedCandidate
      : null

  useEffect(() => {
    if (paneState.selectedAnnotationId && !selectedAnnotationId) {
      paneDispatch({ type: 'select', session, id: null })
    }
  }, [paneState.selectedAnnotationId, selectedAnnotationId, session])

  const setTool = useCallback(
    (nextTool: MinimalAnnotationTool) => {
      paneDispatch({
        type: 'set-tool',
        session,
        tool: session ? nextTool : null,
      })
    },
    [session],
  )

  const addAnnotation = useCallback(
    (points: AnnotationPoint[]) => {
      if (!session) return
      const prepared = prepareFreehandPoints(points)
      if (!prepared) return
      const id = documentStore.createAnnotation(prepared)
      paneDispatch({ type: 'select', session, id })
    },
    [documentStore, session],
  )

  const selectAnnotation = useCallback(
    (id: string | null) => {
      const selectedId =
        id === null || annotationExists(documentStore, id) ? id : null
      paneDispatch({ type: 'select', session, id: selectedId })
    },
    [documentStore, session],
  )

  const deleteAnnotation = useCallback(
    (id: string) => {
      const before = documentStore.getSnapshot().annotations
      const deletedIndex = before.findIndex(
        (annotation) => annotation.id === id,
      )
      if (deletedIndex < 0) return
      documentStore.deleteAnnotation(id)
      if (selectedAnnotationId === id) {
        const after = documentStore.getSnapshot().annotations
        const replacement = after[Math.min(deletedIndex, after.length - 1)]
        paneDispatch({
          type: 'select',
          session,
          id: replacement?.id ?? null,
        })
      }
    },
    [documentStore, selectedAnnotationId, session],
  )

  const setAnnotationColor = useCallback(
    (id: string, color: [number, number, number]) => {
      documentStore.setAnnotationColor(id, color)
    },
    [documentStore],
  )

  const renameAnnotation = useCallback(
    (id: string, name: string) => {
      documentStore.renameAnnotation(id, name)
    },
    [documentStore],
  )

  const undo = useCallback(() => {
    const before = documentStore.getSnapshot().annotations
    documentStore.undo()
    const after = documentStore.getSnapshot().annotations
    const restored = after.find(
      (annotation) =>
        !before.some((previous) => previous.id === annotation.id),
    )
    if (restored) {
      paneDispatch({ type: 'select', session, id: restored.id })
    } else if (
      selectedAnnotationId &&
      !after.some((annotation) => annotation.id === selectedAnnotationId)
    ) {
      paneDispatch({ type: 'select', session, id: null })
    }
  }, [documentStore, selectedAnnotationId, session])

  const exportAnnotations = useCallback(
    async (imageName?: string): Promise<boolean> => {
      if (!session) return false
      const snapshot = documentStore.getSnapshot()
      return saveAnnotationsGeoJson(
        snapshot.annotations,
        imageName ?? session.fileName,
      )
    },
    [documentStore, session],
  )

  return {
    tool,
    setTool,
    annotations: document.annotations,
    selectedAnnotationId,
    addAnnotation,
    selectAnnotation,
    deleteAnnotation,
    setAnnotationColor,
    renameAnnotation,
    canUndo: document.history.length > 0,
    undo,
    exportAnnotations,
  }
}
