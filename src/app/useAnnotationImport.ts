import { useCallback, useEffect, useRef, useState } from 'react'
import type { FeatureCollection, Geometry } from 'geojson'
import {
  cellClassMappingFromJson,
  isCellClassTableFile,
  parseCellClassTable,
  type CellClassMapping,
} from '../lib/cellClasses'
import { isFeatureCollection, isGeoJsonFile, partitionGeoJsonFeatures } from '../lib/geojson'
import { WHOLE_SLIDE_NUCLEI_COLLECTION_ID, type SegmentationProperties } from '../types'
import { importedCollectionLabel } from './lib/importedSegmentationAnnotations'
import { annotationDocumentFor } from './model/annotationDocument'
import { wholeSlideSegmentationFor } from './model/wholeSlideSegmentation'
import type { ImageSession } from './model/imageSession'
import type { useAnnotations } from './useAnnotations'
import type { WholeSlideSegmentationController } from './useWholeSlideSegmentation'

type AnnotationImportActions = Pick<ReturnType<typeof useAnnotations>,
  'importAnnotations' | 'importSegmentation' | 'importCellClasses' | 'discardWholeSlideNuclei'>

// What Import… and a drop accept: GeoJSON annotations and segmentations, and
// cell class files (lib/cellClasses.ts) for a segmentation imported earlier.
export function isAnnotationDataFile(file: File) {
  return isGeoJsonFile(file) || isCellClassTableFile(file)
}

function countLabel(count: number, singular: string, plural = `${singular}s`) {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`
}

export function useAnnotationImport(
  imageSession: ImageSession | null,
  { importAnnotations, importSegmentation, importCellClasses, discardWholeSlideNuclei }: AnnotationImportActions,
  importWholeSlideAnnotations: WholeSlideSegmentationController['importAnnotations'],
  // The imported group a class file was applied to, so the pane can show it
  // colored by class.
  onCellClassesImported: (groupKey: string) => void,
) {
  const currentSessionRef = useRef(imageSession)
  currentSessionRef.current = imageSession
  const [annotationsImporting, setAnnotationsImporting] = useState(false)
  const [annotationImportError, setAnnotationImportError] = useState<string | null>(null)
  const [filledHoles, setFilledHoles] = useState(0)
  const [classNotice, setClassNotice] = useState<string | null>(null)
  const onCellClassesImportedRef = useRef(onCellClassesImported)
  onCellClassesImportedRef.current = onCellClassesImported

  useEffect(() => {
    setAnnotationsImporting(false)
    setAnnotationImportError(null)
    setFilledHoles(0)
    setClassNotice(null)
  }, [imageSession?.id])

  // Throws with a message for the user when nothing in the file matches.
  const applyCellClasses = useCallback((
    mapping: CellClassMapping,
    fileName: string,
    groupKey: string | null,
  ) => {
    const assignment = importCellClasses(mapping, groupKey)
    if (!assignment) {
      throw new Error(groupKey
        ? `No cell in this group has an ID listed in “${fileName}”.`
        : `No imported cell has an ID listed in “${fileName}”. Import the segmentation GeoJSON first; class files match its cell IDs.`)
    }
    const notes = [
      // Name the import: without a target group the file goes to the one
      // whose cells it names most often, which need not be the expected one.
      `Classified ${assignment.labeledObjects.toLocaleString()} of ${countLabel(assignment.totalObjects, 'cell')} in “${importedCollectionLabel(assignment.groupKey) ?? 'the segmentation'}” into ${countLabel(assignment.classCount, 'class', 'classes')} from “${fileName}”.`,
    ]
    if (assignment.unmatchedIds > 0) {
      notes.push(`${countLabel(assignment.unmatchedIds, 'ID')} in the file matched no cell.`)
    }
    if (mapping.skippedRows > 0) {
      notes.push(`Skipped ${countLabel(mapping.skippedRows, 'row')} without a cell ID or class.`)
    }
    setClassNotice(notes.join(' '))
    onCellClassesImportedRef.current(assignment.groupKey)
  }, [importCellClasses])

  // `keepNotice` lets a multi-file drop add up the holes of all its files.
  const importAnnotationDocument = useCallback(async (file: File, keepNotice = false) => {
    const session = imageSession
    if (!session) return false
    setAnnotationsImporting(true)
    setAnnotationImportError(null)
    if (!keepNotice) {
      setFilledHoles(0)
      setClassNotice(null)
    }
    try {
      const fileName = file.name
      const text = await file.text()
      if (currentSessionRef.current !== session) return false
      if (isCellClassTableFile(file)) {
        applyCellClasses(parseCellClassTable(text), fileName, null)
        return true
      }
      const parsed = JSON.parse(text) as unknown
      if (!isFeatureCollection(parsed)) {
        // A .json that is not GeoJSON may be a class mapping.
        const mapping = cellClassMappingFromJson(parsed)
        if (!mapping) {
          throw new Error('The file is neither a GeoJSON FeatureCollection nor a cell class mapping')
        }
        applyCellClasses(mapping, fileName, null)
        return true
      }
      const data = parsed as FeatureCollection<Geometry, SegmentationProperties>
      const { annotations, segmentations } = partitionGeoJsonFeatures(data)
      const polygonSegmentations = segmentations.filter((feature) =>
        feature.geometry?.type === 'Polygon' ||
        feature.geometry?.type === 'MultiPolygon'
      )
      const nuclei = annotations.filter(
        (feature) =>
          feature.properties?.annotationCollection ===
          WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
      )
      const ordinary = annotations.filter(
        (feature) =>
          feature.properties?.annotationCollection !==
          WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
      )
      if (
        nuclei.length === 0 &&
        ordinary.length === 0 &&
        polygonSegmentations.length === 0
      ) {
        throw new Error('GeoJSON contains no polygon annotations or segmentations')
      }
      if (nuclei.length > 0) {
        // Read the stores after parsing: another import or a mirrored pane
        // may have changed the collection while the file was loading.
        const existingNuclei = wholeSlideSegmentationFor(session).getSnapshot().instanceCount +
          annotationDocumentFor(session).getSnapshot().annotations.filter(
            (annotation) => annotation.collectionId === WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
          ).length
        if (existingNuclei > 0 && !window.confirm(
          `Replace the ${existingNuclei.toLocaleString()} existing whole-image nuclei with those from “${fileName}”? Existing nuclei and their edits will be removed. This cannot be undone.`,
        )) {
          return false
        }
      }
      let importedCount = 0
      if (polygonSegmentations.length > 0) {
        const segmentation = importSegmentation(polygonSegmentations, fileName)
        importedCount += segmentation.imported
        setFilledHoles((count) => count + segmentation.filledHoles)
      }
      if (nuclei.length > 0) {
        importWholeSlideAnnotations(nuclei)
        discardWholeSlideNuclei()
      }
      if (ordinary.length > 0) {
        importedCount += importAnnotations(ordinary)
      }
      if (importedCount === 0 && nuclei.length === 0) {
        throw new Error('No new polygon annotations were imported')
      }
      return true
    } catch (error) {
      if (currentSessionRef.current !== session) return false
      setAnnotationImportError(
        error instanceof Error ? error.message : 'Could not import the file',
      )
      return false
    } finally {
      if (currentSessionRef.current === session) setAnnotationsImporting(false)
    }
  }, [applyCellClasses, discardWholeSlideNuclei, importAnnotations, importSegmentation, imageSession, importWholeSlideAnnotations])

  // A group's display settings: Import classes… aims the file at that group.
  const importCellClassFile = useCallback(async (file: File, groupKey: string) => {
    const session = imageSession
    if (!session) return false
    setAnnotationsImporting(true)
    setAnnotationImportError(null)
    setFilledHoles(0)
    setClassNotice(null)
    try {
      const text = await file.text()
      if (currentSessionRef.current !== session) return false
      let mapping: CellClassMapping | null
      if (isCellClassTableFile(file)) {
        mapping = parseCellClassTable(text)
      } else {
        mapping = cellClassMappingFromJson(JSON.parse(text) as unknown)
        if (!mapping) throw new Error('The JSON file is not a cell class mapping')
      }
      applyCellClasses(mapping, file.name, groupKey)
      return true
    } catch (error) {
      if (currentSessionRef.current !== session) return false
      setAnnotationImportError(
        error instanceof Error ? error.message : 'Could not import classes',
      )
      return false
    } finally {
      if (currentSessionRef.current === session) setAnnotationsImporting(false)
    }
  }, [applyCellClasses, imageSession])

  const importDroppedFiles = async (files: File[]) => {
    if (!files.every(isAnnotationDataFile)) {
      setAnnotationImportError('Drop GeoJSON and class files separately from image files.')
      return
    }
    setFilledHoles(0)
    setClassNotice(null)
    // A segmentation dropped together with its class file must exist before
    // the classes are matched to it, whatever order the files arrive in.
    const ordered = [...files].sort((left, right) =>
      Number(isCellClassTableFile(left)) - Number(isCellClassTableFile(right)),
    )
    for (const file of ordered) {
      if (!(await importAnnotationDocument(file, true))) break
    }
  }

  const annotationImportNotice = [
    classNotice,
    filledHoles > 0
      ? `Filled ${filledHoles.toLocaleString()} ${filledHoles === 1 ? 'hole' : 'holes'} in imported outlines. Annotations keep only their outer edge.`
      : null,
  ].filter(Boolean).join(' ') || null

  return {
    annotationsImporting,
    annotationImportError,
    annotationImportNotice,
    importAnnotationDocument,
    importCellClassFile,
    importDroppedFiles,
  }
}
