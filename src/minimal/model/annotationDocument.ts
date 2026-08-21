import type {
  AnnotationPoint,
  AnnotationTool,
  ImageAnnotation,
  SmartSegmentationProvenance,
} from '../../types'
import type { ImageSession } from './imageSession'

const MAX_UNDO_HISTORY = 100
const COLOR_EDIT_COALESCE_MS = 1000
const ANNOTATION_COLOR: [number, number, number] = [142, 226, 250]

type AnnotationDocumentSnapshot = {
  annotations: ImageAnnotation[]
}

export type AnnotationGeometrySnapshot = Pick<
  ImageAnnotation,
  'points' | 'quantification'
>

export type AnnotationDocumentState = {
  annotations: ImageAnnotation[]
  history: AnnotationDocumentSnapshot[]
  future: AnnotationDocumentSnapshot[]
  nextAnnotationIndex: number
  lastColorEdit: { id: string; changedAt: number } | null
}

export type CreateAnnotationOptions = {
  namePrefix?: string
  smartSegmentation?: SmartSegmentationProvenance
}

type AnnotationDocumentAction =
  | {
      type: 'create'
      id: string
      createdAt: number
      points: AnnotationPoint[]
      tool: AnnotationTool
      options?: CreateAnnotationOptions
    }
  | { type: 'delete'; id: string }
  | { type: 'rename'; id: string; name: string }
  | {
      type: 'color'
      id: string
      color: [number, number, number]
      changedAt: number
    }
  | { type: 'preview-points'; id: string; points: AnnotationPoint[] }
  | {
      type: 'restore-geometry'
      id: string
      geometry: AnnotationGeometrySnapshot
    }
  | {
      type: 'commit-geometry'
      id: string
      previous: AnnotationGeometrySnapshot
    }
  | { type: 'undo' }
  | { type: 'redo' }

export type AnnotationDocumentStore = {
  getSnapshot: () => AnnotationDocumentState
  subscribe: (listener: () => void) => () => void
  createAnnotation: (
    points: AnnotationPoint[],
    tool: AnnotationTool,
    options?: CreateAnnotationOptions,
  ) => string
  deleteAnnotation: (id: string) => void
  renameAnnotation: (id: string, name: string) => void
  setAnnotationColor: (
    id: string,
    color: [number, number, number],
  ) => void
  previewAnnotationPoints: (id: string, points: AnnotationPoint[]) => void
  restoreAnnotationGeometry: (
    id: string,
    geometry: AnnotationGeometrySnapshot,
  ) => void
  commitAnnotationGeometry: (
    id: string,
    previous: AnnotationGeometrySnapshot,
  ) => void
  undo: () => void
  redo: () => void
}

function createAnnotationDocumentState(): AnnotationDocumentState {
  return {
    annotations: [],
    history: [],
    future: [],
    nextAnnotationIndex: 1,
    lastColorEdit: null,
  }
}

function pushHistory(
  state: AnnotationDocumentState,
): AnnotationDocumentSnapshot[] {
  return pushHistorySnapshot(state, state.annotations)
}

function pushHistorySnapshot(
  state: AnnotationDocumentState,
  annotations: ImageAnnotation[],
): AnnotationDocumentSnapshot[] {
  const next = [...state.history, { annotations }]
  return next.length > MAX_UNDO_HISTORY
    ? next.slice(next.length - MAX_UNDO_HISTORY)
    : next
}

function pointsEqual(
  left: AnnotationPoint[],
  right: AnnotationPoint[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (point, index) =>
        point[0] === right[index][0] && point[1] === right[index][1],
    )
  )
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
    // Any committed edit starts a new branch. Preview/restore actions bypass
    // this helper so cancelling a drag does not destroy a valid redo stack.
    future: [],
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
        name: `${action.options?.namePrefix ?? 'Annotation'} ${index}`,
        tool: action.tool,
        points: action.points,
        color: ANNOTATION_COLOR,
        createdAt: action.createdAt,
        quantification: {
          status: 'pending',
          visibleChannels: [],
        },
        smartSegmentation: action.options?.smartSegmentation,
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
    case 'preview-points': {
      const annotation = state.annotations.find(
        (candidate) => candidate.id === action.id,
      )
      if (!annotation || pointsEqual(annotation.points, action.points)) {
        return state
      }
      return {
        ...state,
        annotations: state.annotations.map((candidate) =>
          candidate.id === action.id
            ? {
                ...candidate,
                points: action.points,
                // Geometry-dependent measurements are no longer valid while
                // the region is being reshaped or moved.
                quantification: {
                  status: 'pending' as const,
                  visibleChannels: candidate.quantification.visibleChannels,
                },
              }
            : candidate,
        ),
        lastColorEdit: null,
      }
    }
    case 'restore-geometry': {
      const annotation = state.annotations.find(
        (candidate) => candidate.id === action.id,
      )
      if (!annotation) return state
      return {
        ...state,
        annotations: state.annotations.map((candidate) =>
          candidate.id === action.id
            ? {
                ...candidate,
                points: action.geometry.points,
                quantification: action.geometry.quantification,
              }
            : candidate,
        ),
        lastColorEdit: null,
      }
    }
    case 'commit-geometry': {
      const annotation = state.annotations.find(
        (candidate) => candidate.id === action.id,
      )
      if (!annotation) return state
      if (pointsEqual(annotation.points, action.previous.points)) {
        return {
          ...state,
          annotations: state.annotations.map((candidate) =>
            candidate.id === action.id
              ? {
                  ...candidate,
                  points: action.previous.points,
                  quantification: action.previous.quantification,
                }
              : candidate,
          ),
          lastColorEdit: null,
        }
      }
      const previousAnnotations = state.annotations.map((candidate) =>
        candidate.id === action.id
          ? {
              ...candidate,
              points: action.previous.points,
              quantification: action.previous.quantification,
            }
          : candidate,
      )
      return {
        ...state,
        history: pushHistorySnapshot(state, previousAnnotations),
        future: [],
        lastColorEdit: null,
      }
    }
    case 'undo': {
      const previous = state.history[state.history.length - 1]
      if (!previous) return state
      return {
        ...state,
        annotations: previous.annotations,
        history: state.history.slice(0, -1),
        future: [
          ...state.future,
          { annotations: state.annotations },
        ].slice(-MAX_UNDO_HISTORY),
        lastColorEdit: null,
      }
    }
    case 'redo': {
      const next = state.future[state.future.length - 1]
      if (!next) return state
      return {
        ...state,
        annotations: next.annotations,
        history: pushHistorySnapshot(state, state.annotations),
        future: state.future.slice(0, -1),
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
    createAnnotation: (points, tool, options) => {
      const id = crypto.randomUUID()
      dispatch({
        type: 'create',
        id,
        createdAt: Date.now(),
        points,
        tool,
        options,
      })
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
    previewAnnotationPoints: (id, points) => {
      if (
        points.length < 3 ||
        points.some(
          (point) => !Number.isFinite(point[0]) || !Number.isFinite(point[1]),
        )
      ) {
        return
      }
      dispatch({
        type: 'preview-points',
        id,
        points: points.map((point) => [point[0], point[1]]),
      })
    },
    restoreAnnotationGeometry: (id, geometry) =>
      dispatch({ type: 'restore-geometry', id, geometry }),
    commitAnnotationGeometry: (id, previous) =>
      dispatch({ type: 'commit-geometry', id, previous }),
    undo: () => dispatch({ type: 'undo' }),
    redo: () => dispatch({ type: 'redo' }),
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
