import type { AnnotationPoint, ImageAnnotation } from '../../types'
import type { ImageSession } from './imageSession'

const MAX_UNDO_HISTORY = 100
const COLOR_EDIT_COALESCE_MS = 1000
const ANNOTATION_COLOR: [number, number, number] = [142, 226, 250]

type AnnotationDocumentSnapshot = {
  annotations: ImageAnnotation[]
}

export type AnnotationDocumentState = {
  annotations: ImageAnnotation[]
  history: AnnotationDocumentSnapshot[]
  nextAnnotationIndex: number
  lastColorEdit: { id: string; changedAt: number } | null
}

type AnnotationDocumentAction =
  | {
      type: 'create'
      id: string
      createdAt: number
      points: AnnotationPoint[]
    }
  | { type: 'delete'; id: string }
  | { type: 'rename'; id: string; name: string }
  | {
      type: 'color'
      id: string
      color: [number, number, number]
      changedAt: number
    }
  | { type: 'undo' }

export type AnnotationDocumentStore = {
  getSnapshot: () => AnnotationDocumentState
  subscribe: (listener: () => void) => () => void
  createAnnotation: (points: AnnotationPoint[]) => string
  deleteAnnotation: (id: string) => void
  renameAnnotation: (id: string, name: string) => void
  setAnnotationColor: (
    id: string,
    color: [number, number, number],
  ) => void
  undo: () => void
}

function createAnnotationDocumentState(): AnnotationDocumentState {
  return {
    annotations: [],
    history: [],
    nextAnnotationIndex: 1,
    lastColorEdit: null,
  }
}

function pushHistory(
  state: AnnotationDocumentState,
): AnnotationDocumentSnapshot[] {
  const next = [
    ...state.history,
    { annotations: state.annotations },
  ]
  return next.length > MAX_UNDO_HISTORY
    ? next.slice(next.length - MAX_UNDO_HISTORY)
    : next
}

function commitAnnotations(
  state: AnnotationDocumentState,
  annotations: ImageAnnotation[],
  recordHistory = true,
): AnnotationDocumentState {
  return {
    ...state,
    annotations,
    history: recordHistory ? pushHistory(state) : state.history,
    lastColorEdit: null,
  }
}

function annotationDocumentReducer(
  state: AnnotationDocumentState,
  action: AnnotationDocumentAction,
): AnnotationDocumentState {
  switch (action.type) {
    case 'create': {
      const index = state.nextAnnotationIndex
      const annotation: ImageAnnotation = {
        id: action.id,
        name: `Annotation ${index}`,
        tool: 'freehand',
        points: action.points,
        color: ANNOTATION_COLOR,
        createdAt: action.createdAt,
        quantification: {
          status: 'pending',
          visibleChannels: [],
        },
      }
      return {
        ...commitAnnotations(state, [...state.annotations, annotation]),
        nextAnnotationIndex: index + 1,
      }
    }
    case 'delete': {
      if (!state.annotations.some((annotation) => annotation.id === action.id)) {
        return state
      }
      return commitAnnotations(
        state,
        state.annotations.filter((annotation) => annotation.id !== action.id),
      )
    }
    case 'rename': {
      const annotation = state.annotations.find(
        (candidate) => candidate.id === action.id,
      )
      if (!annotation || annotation.name === action.name) return state
      return commitAnnotations(
        state,
        state.annotations.map((candidate) =>
          candidate.id === action.id
            ? { ...candidate, name: action.name }
            : candidate,
        ),
      )
    }
    case 'color': {
      const annotation = state.annotations.find(
        (candidate) => candidate.id === action.id,
      )
      if (
        !annotation ||
        annotation.color.every((value, index) => value === action.color[index])
      ) {
        return state
      }
      const coalesced = Boolean(
        state.lastColorEdit?.id === action.id &&
        action.changedAt - state.lastColorEdit.changedAt <=
          COLOR_EDIT_COALESCE_MS,
      )
      return {
        ...commitAnnotations(
          state,
          state.annotations.map((candidate) =>
            candidate.id === action.id
              ? { ...candidate, color: action.color }
              : candidate,
          ),
          !coalesced,
        ),
        lastColorEdit: { id: action.id, changedAt: action.changedAt },
      }
    }
    case 'undo': {
      const previous = state.history[state.history.length - 1]
      if (!previous) return state
      return {
        ...state,
        annotations: previous.annotations,
        history: state.history.slice(0, -1),
        lastColorEdit: null,
      }
    }
  }
}

function normalizeColor(
  color: [number, number, number],
): [number, number, number] | null {
  if (color.some((value) => !Number.isFinite(value))) return null
  return color.map((value) =>
    Math.max(0, Math.min(255, Math.round(value))),
  ) as [number, number, number]
}

function createAnnotationDocumentStore(): AnnotationDocumentStore {
  let state = createAnnotationDocumentState()
  const listeners = new Set<() => void>()

  const dispatch = (action: AnnotationDocumentAction) => {
    const next = annotationDocumentReducer(state, action)
    if (next === state) return
    state = next
    listeners.forEach((listener) => listener())
  }

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    createAnnotation: (points) => {
      const id = crypto.randomUUID()
      dispatch({ type: 'create', id, createdAt: Date.now(), points })
      return id
    },
    deleteAnnotation: (id) => dispatch({ type: 'delete', id }),
    renameAnnotation: (id, name) => {
      const trimmed = name.trim()
      if (trimmed) dispatch({ type: 'rename', id, name: trimmed })
    },
    setAnnotationColor: (id, color) => {
      const normalized = normalizeColor(color)
      if (!normalized) return
      dispatch({
        type: 'color',
        id,
        color: normalized,
        changedAt: Date.now(),
      })
    },
    undo: () => dispatch({ type: 'undo' }),
  }
}

// Mirrored panes share one ImageSession, so the annotations belong to that
// session rather than to either pane. Weak keys let the complete document,
// including its bounded undo history, disappear naturally after the image
// session is released.
const documentStores = new WeakMap<ImageSession, AnnotationDocumentStore>()
const emptyDocumentStore = createAnnotationDocumentStore()

export function annotationDocumentFor(
  session: ImageSession | null,
): AnnotationDocumentStore {
  if (!session) return emptyDocumentStore
  const existing = documentStores.get(session)
  if (existing) return existing
  const created = createAnnotationDocumentStore()
  documentStores.set(session, created)
  return created
}
