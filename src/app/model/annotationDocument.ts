import type {
  AnnotationPoint,
  AnnotationTool,
  ImageAnnotation,
  SmartSegmentationProvenance,
  SegmentationProperties,
} from '../../types'
import type { ImageSession } from './imageSession'
import { importedSegmentationPairKey } from '../lib/importedSegmentationAnnotations'

const MAX_UNDO_HISTORY = 100
const COLOR_EDIT_COALESCE_MS = 1000
const ANNOTATION_COLOR: [number, number, number] = [142, 226, 250]

export type AnnotationGeometrySnapshot = Pick<
  ImageAnnotation,
  'points' | 'quantification' | 'sourceProperties'
>

export type CreateAnnotationOptions = {
  id?: string
  name?: string
  namePrefix?: string
  collectionId?: string
  smartSegmentation?: SmartSegmentationProvenance
  color?: [number, number, number]
  sourceProperties?: SegmentationProperties
}

type AnnotationDocumentState = {
  annotations: ImageAnnotation[]
  // Undo/redo hold full annotation-array snapshots, oldest last / newest last.
  history: ImageAnnotation[][]
  future: ImageAnnotation[][]
  nextAnnotationIndex: number
  lastColorEdit: { id: string; changedAt: number } | null
}

export type AnnotationDocumentStore = {
  getSnapshot: () => AnnotationDocumentState
  subscribe: (listener: () => void) => () => void
  createAnnotation: (
    points: AnnotationPoint[],
    tool: AnnotationTool,
    options?: CreateAnnotationOptions,
  ) => string
  createAnnotations: (
    items: Array<{
      points: AnnotationPoint[]
      options?: CreateAnnotationOptions
    } & { tool?: AnnotationTool }>,
  ) => string[]
  materializeAnnotation: (
    points: AnnotationPoint[],
    tool: AnnotationTool,
    options: CreateAnnotationOptions & { id: string; name: string },
  ) => string | null
  deleteAnnotation: (id: string) => void
  deleteAnnotations: (ids: readonly string[]) => void
  deleteAllAnnotations: () => void
  discardAnnotationsByCollection: (collectionId: string) => void
  renameAnnotation: (id: string, name: string) => void
  // Sets `sourceProperties.classification` on many annotations as one undo
  // step (cell class mapping files). Returns how many changed.
  setClassifications: (
    updates: ReadonlyMap<string, { name: string; color: number[] }>,
  ) => number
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

function boundedHistory(history: ImageAnnotation[][]): ImageAnnotation[][] {
  return history.length > MAX_UNDO_HISTORY
    ? history.slice(history.length - MAX_UNDO_HISTORY)
    : history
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
  let state: AnnotationDocumentState = {
    annotations: [],
    history: [],
    future: [],
    nextAnnotationIndex: 1,
    lastColorEdit: null,
  }
  const listeners = new Set<() => void>()

  const emit = () => listeners.forEach((listener) => listener())

  // One history discipline for every committed change: snapshot the current
  // annotations, start a fresh redo branch, and reset color coalescing.
  // Preview/restore paths deliberately do not use this — cancelling a drag
  // must not destroy a valid redo stack.
  const beginCommittedChange = (): Pick<
    AnnotationDocumentState,
    'history' | 'future' | 'lastColorEdit'
  > => ({
    history: boundedHistory([...state.history, state.annotations]),
    future: [] as ImageAnnotation[][],
    lastColorEdit: null,
  })

  const commitState = (
    annotations: ImageAnnotation[],
    committed: ReturnType<typeof beginCommittedChange> & {
      nextAnnotationIndex?: number
    },
  ) => {
    state = { ...state, ...committed, annotations }
    emit()
  }

  const mapAnnotation = (
    id: string,
    update: (annotation: ImageAnnotation) => ImageAnnotation,
  ): ImageAnnotation[] =>
    state.annotations.map((annotation) =>
      annotation.id === id ? update(annotation) : annotation,
    )

  const makeAnnotation = (
    points: AnnotationPoint[],
    tool: AnnotationTool,
    options: CreateAnnotationOptions | undefined,
    index: number,
  ): ImageAnnotation => ({
    id: options?.id ?? crypto.randomUUID(),
    name: options?.name ?? `${options?.namePrefix ?? 'Annotation'} ${index}`,
    collectionId: options?.collectionId,
    tool,
    points: points.map((point) => [point[0], point[1]]),
    color: options?.color ?? ANNOTATION_COLOR,
    createdAt: Date.now(),
    quantification: { status: 'pending', visibleChannels: [] },
    smartSegmentation: options?.smartSegmentation,
    sourceProperties: options?.sourceProperties,
  })

  const store: AnnotationDocumentStore = {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    createAnnotation: (points, tool, options) =>
      store.createAnnotations([{ points, options, tool }])[0],

    // Batch creation shares one history entry so committing N smart-segmented
    // nuclei undoes as a single step. Invalid geometries are skipped rather
    // than failing the batch.
    createAnnotations: (items) => {
      if (items.length === 0) return []
      const committed = beginCommittedChange()
      const annotations = [...state.annotations]
      const ids: string[] = []
      let index = state.nextAnnotationIndex
      for (const item of items) {
        if (item.points.length < 3) continue
        const annotation = makeAnnotation(
          item.points,
          item.tool ?? 'polygon',
          item.options,
          index,
        )
        index += 1
        annotations.push(annotation)
        ids.push(annotation.id)
      }
      if (ids.length > 0) {
        commitState(annotations, {
          ...committed,
          nextAnnotationIndex: index,
        })
      }
      return ids
    },

    // A dense whole-slide nucleus already exists logically before it is
    // selected. Materializing it merely moves that one geometry into the
    // ordinary editable document, so it must not create an undo step. Add it
    // to every stored snapshot as well, preserving the same logical object
    // across later undo/redo operations.
    materializeAnnotation: (points, tool, options) => {
      if (
        points.length < 3 ||
        state.annotations.some((annotation) => annotation.id === options.id)
      ) {
        return null
      }
      const annotation = makeAnnotation(
        points,
        tool,
        options,
        state.nextAnnotationIndex,
      )
      state = {
        ...state,
        annotations: [...state.annotations, annotation],
        history: state.history.map((snapshot) => [...snapshot, annotation]),
        future: state.future.map((snapshot) => [...snapshot, annotation]),
        lastColorEdit: null,
      }
      emit()
      return annotation.id
    },

    deleteAnnotation: (id) => store.deleteAnnotations([id]),

    deleteAnnotations: (ids) => {
      if (ids.length === 0) return
      const deletedIds = new Set(ids)
      const pairedKeys = new Set<string>()
      for (const annotation of state.annotations) {
        if (!deletedIds.has(annotation.id)) continue
        const pairKey = importedSegmentationPairKey(annotation)
        if (pairKey) pairedKeys.add(pairKey)
      }
      const annotations = pairedKeys.size === 0
        ? state.annotations.filter((annotation) => !deletedIds.has(annotation.id))
        : state.annotations.filter(
            (annotation) =>
              !deletedIds.has(annotation.id) &&
              !pairedKeys.has(importedSegmentationPairKey(annotation) ?? ''),
          )
      if (annotations.length === state.annotations.length) return
      commitState(
        annotations,
        beginCommittedChange(),
      )
    },

    // Wiping the document is one committed change, so a single Undo restores
    // the full set. Keep the monotonic name index: restoring and then drawing
    // must not reuse names that already existed in this session.
    deleteAllAnnotations: () => {
      if (state.annotations.length === 0) return
      commitState([], beginCommittedChange())
    },

    // Clearing a compact collection cannot be represented by the ordinary
    // document history. Remove its materialized members from the live state
    // and all history snapshots so Undo cannot restore only a partial result.
    discardAnnotationsByCollection: (collectionId) => {
      const withoutCollection = (annotations: ImageAnnotation[]) =>
        annotations.filter(
          (annotation) => annotation.collectionId !== collectionId,
        )
      const annotations = withoutCollection(state.annotations)
      const collectionExists =
        annotations.length !== state.annotations.length ||
        state.history.some(
          (snapshot) =>
            withoutCollection(snapshot).length !== snapshot.length,
        ) ||
        state.future.some(
          (snapshot) =>
            withoutCollection(snapshot).length !== snapshot.length,
        )
      if (!collectionExists) return
      state = {
        ...state,
        annotations,
        history: state.history.map(withoutCollection),
        future: state.future.map(withoutCollection),
        lastColorEdit: null,
      }
      emit()
    },

    renameAnnotation: (id, name) => {
      const trimmed = name.trim()
      const annotation = state.annotations.find(
        (candidate) => candidate.id === id,
      )
      if (!trimmed || !annotation || annotation.name === trimmed) return
      commitState(
        mapAnnotation(id, (candidate) => ({ ...candidate, name: trimmed })),
        beginCommittedChange(),
      )
    },

    setClassifications: (updates) => {
      if (updates.size === 0) return 0
      let changed = 0
      const annotations = state.annotations.map((annotation) => {
        const classification = updates.get(annotation.id)
        if (!classification) return annotation
        const current = annotation.sourceProperties?.classification
        if (
          current?.name === classification.name &&
          Array.isArray(current.color) &&
          current.color.length === classification.color.length &&
          current.color.every((value, index) => value === classification.color[index])
        ) {
          return annotation
        }
        changed += 1
        // A new properties object: class keys and display features are
        // cached per properties object (model/annotationDisplay.ts).
        return {
          ...annotation,
          sourceProperties: { ...annotation.sourceProperties, classification },
        }
      })
      if (changed > 0) commitState(annotations, beginCommittedChange())
      return changed
    },

    setAnnotationColor: (id, color) => {
      const normalized = normalizeColor(color)
      const annotation = state.annotations.find(
        (candidate) => candidate.id === id,
      )
      if (
        !normalized ||
        !annotation ||
        annotation.color.every((value, index) => value === normalized[index])
      ) {
        return
      }
      const committed = beginCommittedChange()
      // Rapid color scrubbing coalesces into one undo step.
      const coalesced = Boolean(
        state.lastColorEdit?.id === id &&
          Date.now() - state.lastColorEdit.changedAt <=
            COLOR_EDIT_COALESCE_MS,
      )
      commitState(
        mapAnnotation(id, (candidate) => ({ ...candidate, color: normalized })),
        {
          history: coalesced ? state.history : committed.history,
          future: committed.future,
          lastColorEdit: { id, changedAt: Date.now() },
        },
      )
    },

    // Live drag feedback. No history: the gesture's begin/commit owns that.
    previewAnnotationPoints: (id, points) => {
      const annotation = state.annotations.find(
        (candidate) => candidate.id === id,
      )
      if (
        points.length < 3 ||
        points.some(
          (point) => !Number.isFinite(point[0]) || !Number.isFinite(point[1]),
        ) ||
        !annotation ||
        pointsEqual(annotation.points, points)
      ) {
        return
      }
      state = {
        ...state,
        annotations: mapAnnotation(id, (candidate) => ({
          ...candidate,
          points: points.map((point) => [point[0], point[1]]),
          sourceProperties: candidate.sourceProperties
            ? {
                ...candidate.sourceProperties,
                measurements: undefined,
                measurementSource: undefined,
              }
            : undefined,
          // Geometry-dependent measurements are invalid while reshaping.
          quantification: {
            status: 'pending' as const,
            visibleChannels: candidate.quantification.visibleChannels,
          },
        })),
        lastColorEdit: null,
      }
      emit()
    },

    // Gesture cancelled: put back the pre-drag geometry without touching
    // history (it was never advanced).
    restoreAnnotationGeometry: (id, geometry) => {
      if (!state.annotations.some((candidate) => candidate.id === id)) return
      state = {
        ...state,
        annotations: mapAnnotation(id, (candidate) => ({
          ...candidate,
          points: geometry.points,
          quantification: geometry.quantification,
          sourceProperties: geometry.sourceProperties,
        })),
        lastColorEdit: null,
      }
      emit()
    },

    // Gesture finished. History records the document with the annotation
    // reverted to its pre-drag geometry, so undo lands exactly where the
    // gesture started. A no-op drag only restores quantification.
    commitAnnotationGeometry: (id, previous) => {
      const annotation = state.annotations.find(
        (candidate) => candidate.id === id,
      )
      if (!annotation) return
      if (pointsEqual(annotation.points, previous.points)) {
        state = {
          ...state,
          annotations: mapAnnotation(id, (candidate) => ({
            ...candidate,
            points: previous.points,
            quantification: previous.quantification,
            sourceProperties: previous.sourceProperties,
          })),
          lastColorEdit: null,
        }
        emit()
        return
      }
      const previousAnnotations = mapAnnotation(id, (candidate) => ({
        ...candidate,
        points: previous.points,
        quantification: previous.quantification,
        sourceProperties: previous.sourceProperties,
      }))
      commitState(state.annotations, {
        history: boundedHistory([...state.history, previousAnnotations]),
        future: [],
        lastColorEdit: null,
      })
    },

    undo: () => {
      const previous = state.history[state.history.length - 1]
      if (!previous) return
      state = {
        ...state,
        annotations: previous,
        history: state.history.slice(0, -1),
        future: boundedHistory([...state.future, state.annotations]),
        lastColorEdit: null,
      }
      emit()
    },

    redo: () => {
      const next = state.future[state.future.length - 1]
      if (!next) return
      state = {
        ...state,
        annotations: next,
        history: boundedHistory([...state.history, state.annotations]),
        future: state.future.slice(0, -1),
        lastColorEdit: null,
      }
      emit()
    },
  }

  return store
}

// Mirrored panes share one ImageSession, so the annotations belong to that
// session rather than to either pane. Weak keys let the complete document,
// including its bounded undo history, disappear naturally after the image
// session is released.
const documentStores = new WeakMap<ImageSession, AnnotationDocumentStore>()

export function annotationDocumentFor(
  session: ImageSession | null,
): AnnotationDocumentStore {
  if (!session) return createAnnotationDocumentStore()
  const existing = documentStores.get(session)
  if (existing) return existing
  const created = createAnnotationDocumentStore()
  documentStores.set(session, created)
  return created
}
