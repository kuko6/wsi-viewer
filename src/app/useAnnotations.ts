import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useSyncExternalStore,
} from 'react'
import { annotationsFromGeoJson, saveAnnotationsGeoJson } from '../lib/annotationExport'
import type { Feature, Geometry } from 'geojson'
import type { SmartSegmentationCommit } from '../lib/smartSegmentationExecution'
import type {
  ActiveAnnotationTool,
  AnnotationPoint,
  AnnotationTool,
  ImageAnnotation,
  SegmentationProperties,
} from '../types'
import { WHOLE_SLIDE_NUCLEI_COLLECTION_ID } from '../types'
import {
  makeRectanglePoints,
  preparePolygonPoints,
} from './lib/annotationGeometry'
import { prepareFreehandPoints } from './lib/freehandAnnotation'
import type { CellClassMapping } from '../lib/cellClasses'
import { assignCellClasses, type CellClassAssignment } from './lib/importedCellClasses'
import {
  annotationExportFeatures,
  importedSegmentationItems,
} from './lib/importedSegmentationAnnotations'
import {
  annotationDocumentFor,
  type AnnotationGeometrySnapshot,
  type AnnotationDocumentStore,
} from './model/annotationDocument'
import type { ImageSession } from './model/imageSession'
import type { WholeSlideMaterializedNucleus } from './model/wholeSlideSegmentation'

type CurrentAnnotationTool = ActiveAnnotationTool | null

type PaneAnnotationState = {
  session: ImageSession | null
  tool: CurrentAnnotationTool
  selectedAnnotationId: string | null
}

type PaneAnnotationAction =
  | { type: 'reset'; session: ImageSession | null }
  | {
      type: 'set-tool'
      session: ImageSession | null
      tool: CurrentAnnotationTool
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

function annotationExportItems(
  documentAnnotations: readonly ImageAnnotation[],
  additionalAnnotations: Iterable<ImageAnnotation>,
): Iterable<ImageAnnotation> {
  return {
    *[Symbol.iterator]() {
      yield* documentAnnotations
      yield* additionalAnnotations
    },
  }
}

function positiveDimension(value: unknown): number | null {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function level0ImageSize(
  session: ImageSession,
): { width: number; height: number } | null {
  const level = session.loader[0] as
    | { labels?: string[]; shape?: number[] }
    | undefined
  const labels = level?.labels ?? []
  const shape = level?.shape ?? []
  const pixels = (
    session.metadata as
      | { Pixels?: { SizeX?: unknown; SizeY?: unknown } }
      | null
  )?.Pixels
  const width =
    positiveDimension(shape[labels.indexOf('x')]) ??
    positiveDimension(pixels?.SizeX)
  const height =
    positiveDimension(shape[labels.indexOf('y')]) ??
    positiveDimension(pixels?.SizeY)
  return width !== null && height !== null ? { width, height } : null
}

export function useAnnotations(session: ImageSession | null) {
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
    (nextTool: CurrentAnnotationTool) => {
      paneDispatch({
        type: 'set-tool',
        session,
        tool: session ? nextTool : null,
      })
    },
    [session],
  )

  const addAnnotation = useCallback(
    (points: AnnotationPoint[], annotationTool: AnnotationTool = 'freehand') => {
      if (!session) return
      const prepared =
        annotationTool === 'freehand'
          ? prepareFreehandPoints(points)
          : preparePolygonPoints(points)
      if (!prepared) return
      const id = documentStore.createAnnotation(prepared, annotationTool)
      paneDispatch({ type: 'select', session, id })
    },
    [documentStore, session],
  )

  const addSmartAnnotation = useCallback(
    (result: SmartSegmentationCommit) => {
      if (!session) return
      // One history entry for the whole batch so a multi-nucleus drag undoes
      // as a single step.
      const ids = documentStore.createAnnotations(
        result.instances.flatMap((instance) => {
          const prepared = preparePolygonPoints(instance.points)
          if (!prepared) return []
          return [
            {
              points: prepared,
              tool: 'polygon' as const,
              options: {
                namePrefix: result.namePrefix,
                smartSegmentation: {
                  ...result.provenance,
                  score: instance.score,
                },
              },
            },
          ]
        }),
      )
      paneDispatch({ type: 'select', session, id: ids[0] ?? null })
    },
    [documentStore, session],
  )

  const materializeWholeSlideNucleus = useCallback(
    (nucleus: WholeSlideMaterializedNucleus): string | null => {
      if (!session) return null
      const id = documentStore.materializeAnnotation(nucleus.points, 'polygon', {
        id: nucleus.id,
        name: nucleus.name,
        collectionId: WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
        smartSegmentation: nucleus.provenance,
      })
      return id
    },
    [documentStore, session],
  )

  const discardWholeSlideNuclei = useCallback(() => {
    documentStore.discardAnnotationsByCollection(
      WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
    )
    if (
      selectedAnnotationId &&
      !annotationExists(documentStore, selectedAnnotationId)
    ) {
      paneDispatch({ type: 'select', session, id: null })
    }
  }, [documentStore, selectedAnnotationId, session])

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
      if (selectedAnnotationId) {
        const after = documentStore.getSnapshot().annotations
        if (after.some((annotation) => annotation.id === selectedAnnotationId)) return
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

  const deleteAnnotations = useCallback(
    (ids: readonly string[]) => {
      if (ids.length === 0) return
      const deletedIds = new Set(ids)
      const before = documentStore.getSnapshot().annotations
      const firstDeletedIndex = before.findIndex((annotation) =>
        deletedIds.has(annotation.id),
      )
      if (firstDeletedIndex < 0) return
      documentStore.deleteAnnotations(ids)
      if (selectedAnnotationId) {
        const after = documentStore.getSnapshot().annotations
        if (after.some((annotation) => annotation.id === selectedAnnotationId)) return
        const replacement =
          after[Math.min(firstDeletedIndex, after.length - 1)]
        paneDispatch({
          type: 'select',
          session,
          id: replacement?.id ?? null,
        })
      }
    },
    [documentStore, selectedAnnotationId, session],
  )

  const deleteAllAnnotations = useCallback(() => {
    if (documentStore.getSnapshot().annotations.length === 0) return
    documentStore.deleteAllAnnotations()
    paneDispatch({ type: 'select', session, id: null })
  }, [documentStore, session])

  const annotateWholeImage = useCallback(() => {
    if (!session) return
    const size = level0ImageSize(session)
    if (!size) return
    const points = preparePolygonPoints(
      makeRectanglePoints([0, 0], [size.width, size.height]),
    )
    if (!points) return
    const id = documentStore.createAnnotation(points, 'rectangle', {
      namePrefix: 'Whole image',
    })
    paneDispatch({ type: 'select', session, id })
  }, [documentStore, session])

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

  const previewAnnotationPoints = useCallback(
    (id: string, points: AnnotationPoint[]) => {
      documentStore.previewAnnotationPoints(id, points)
    },
    [documentStore],
  )

  const restoreAnnotationGeometry = useCallback(
    (id: string, geometry: AnnotationGeometrySnapshot) => {
      documentStore.restoreAnnotationGeometry(id, geometry)
    },
    [documentStore],
  )

  const commitAnnotationGeometry = useCallback(
    (id: string, previous: AnnotationGeometrySnapshot) => {
      documentStore.commitAnnotationGeometry(id, previous)
    },
    [documentStore],
  )

  // Undo and redo share one body: apply the history move, then keep the
  // selection on the restored annotation (or drop it if it no longer exists).
  const applyHistoryMove = useCallback(
    (move: (store: AnnotationDocumentStore) => void) => {
      const before = documentStore.getSnapshot().annotations
      move(documentStore)
      const after = documentStore.getSnapshot().annotations
      const beforeIds = new Set(before.map((annotation) => annotation.id))
      const restored = after.find(
        (annotation) => !beforeIds.has(annotation.id),
      )
      if (restored) {
        paneDispatch({ type: 'select', session, id: restored.id })
      } else if (
        selectedAnnotationId &&
        !after.some((annotation) => annotation.id === selectedAnnotationId)
      ) {
        paneDispatch({ type: 'select', session, id: null })
      }
    },
    [documentStore, selectedAnnotationId, session],
  )

  const undo = useCallback(() => {
    applyHistoryMove((store) => store.undo())
  }, [applyHistoryMove])

  const redo = useCallback(() => {
    applyHistoryMove((store) => store.redo())
  }, [applyHistoryMove])

  const exportAnnotations = useCallback(
    async (
      imageName?: string,
      additionalAnnotations: Iterable<ImageAnnotation> = [],
    ): Promise<boolean> => {
      if (!session) return false
      const snapshot = documentStore.getSnapshot()
      return saveAnnotationsGeoJson(
        annotationExportFeatures(annotationExportItems(
          snapshot.annotations,
          additionalAnnotations,
        )),
        imageName ?? session.fileName,
      )
    },
    [documentStore, session],
  )

  const importAnnotations = useCallback(
    (features: Feature<Geometry, SegmentationProperties>[]): number => {
      if (!session || features.length === 0) return 0
      const existingIds = new Set(
        documentStore.getSnapshot().annotations.map((annotation) => annotation.id),
      )
      const imported = annotationsFromGeoJson(features)
      const seenImportIds = new Map<string, number>()
      const items = imported.flatMap((annotation) => {
        const occurrence = seenImportIds.get(annotation.id) ?? 0
        seenImportIds.set(annotation.id, occurrence + 1)
        const id = /^imported-\d+$/.test(annotation.id)
          ? crypto.randomUUID()
          : occurrence === 0
            ? annotation.id
            : `${annotation.id}:part${occurrence + 1}`
        if (existingIds.has(id)) return []
        existingIds.add(id)
        return [{
          points: annotation.points,
          tool: 'polygon' as const,
          options: {
            id,
            name: annotation.name,
            collectionId: annotation.collectionId,
            smartSegmentation: annotation.smartSegmentation,
            color: annotation.color,
            sourceProperties: annotation.sourceProperties,
          },
        }]
      })
      return documentStore.createAnnotations(items).length
    },
    [documentStore, session],
  )

  const importSegmentation = useCallback(
    (
      features: Feature<Geometry, SegmentationProperties>[],
      fileName: string,
    ): { imported: number; filledHoles: number } => {
      if (!session || features.length === 0) return { imported: 0, filledHoles: 0 }
      const { items, filledHoles } = importedSegmentationItems(features, fileName)
      return { imported: documentStore.createAnnotations(items).length, filledHoles }
    },
    [documentStore, session],
  )

  // Reads the document at call time, not the rendered snapshot: a file
  // finishes loading asynchronously, after other edits may have landed.
  const importCellClasses = useCallback(
    (mapping: CellClassMapping, groupKey: string | null): CellClassAssignment | null => {
      if (!session) return null
      const assignment = assignCellClasses(
        documentStore.getSnapshot().annotations,
        mapping,
        groupKey,
      )
      if (assignment) documentStore.setClassifications(assignment.updates)
      return assignment
    },
    [documentStore, session],
  )

  return {
    tool,
    setTool,
    annotations: document.annotations,
    selectedAnnotationId,
    addAnnotation,
    addSmartAnnotation,
    materializeWholeSlideNucleus,
    discardWholeSlideNuclei,
    selectAnnotation,
    deleteAnnotation,
    deleteAnnotations,
    deleteAllAnnotations,
    annotateWholeImage,
    setAnnotationColor,
    renameAnnotation,
    previewAnnotationPoints,
    restoreAnnotationGeometry,
    commitAnnotationGeometry,
    canUndo: document.history.length > 0,
    undo,
    canRedo: document.future.length > 0,
    redo,
    exportAnnotations,
    importAnnotations,
    importSegmentation,
    importCellClasses,
  }
}
