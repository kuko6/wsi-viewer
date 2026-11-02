import { useCallback, useEffect, useRef, useState } from 'react'
import { isGeoJsonFile, partitionGeoJsonFeatures, readGeoJsonFeatureCollection } from '../lib/geojson'
import { WHOLE_SLIDE_NUCLEI_COLLECTION_ID } from '../types'
import { annotationDocumentFor } from './model/annotationDocument'
import { wholeSlideSegmentationFor } from './model/wholeSlideSegmentation'
import type { ImageSession } from './model/imageSession'
import type { useAnnotations } from './useAnnotations'
import type { WholeSlideSegmentationController } from './useWholeSlideSegmentation'

type AnnotationImportActions = Pick<ReturnType<typeof useAnnotations>,
  'importAnnotations' | 'importSegmentation' | 'discardWholeSlideNuclei'>

export function useAnnotationImport(
  imageSession: ImageSession | null,
  { importAnnotations, importSegmentation, discardWholeSlideNuclei }: AnnotationImportActions,
  importWholeSlideAnnotations: WholeSlideSegmentationController['importAnnotations'],
) {
  const currentSessionRef = useRef(imageSession)
  currentSessionRef.current = imageSession
  const [annotationsImporting, setAnnotationsImporting] = useState(false)
  const [annotationImportError, setAnnotationImportError] = useState<string | null>(null)
  const [filledHoles, setFilledHoles] = useState(0)

  useEffect(() => {
    setAnnotationsImporting(false)
    setAnnotationImportError(null)
    setFilledHoles(0)
  }, [imageSession?.id])

  // `keepNotice` lets a multi-file drop add up the holes of all its files.
  const importAnnotationDocument = useCallback(async (file: File, keepNotice = false) => {
    const session = imageSession
    if (!session) return false
    setAnnotationsImporting(true)
    setAnnotationImportError(null)
    if (!keepNotice) setFilledHoles(0)
    try {
      const { data, fileName } = await readGeoJsonFeatureCollection(file)
      if (currentSessionRef.current !== session) return false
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
        error instanceof Error ? error.message : 'Could not import GeoJSON',
      )
      return false
    } finally {
      if (currentSessionRef.current === session) setAnnotationsImporting(false)
    }
  }, [discardWholeSlideNuclei, importAnnotations, importSegmentation, imageSession, importWholeSlideAnnotations])

  const importDroppedFiles = async (files: File[]) => {
    if (!files.every(isGeoJsonFile)) {
      setAnnotationImportError('Drop GeoJSON files separately from image files.')
      return
    }
    setFilledHoles(0)
    for (const file of files) {
      if (!(await importAnnotationDocument(file, true))) break
    }
  }

  const annotationImportNotice = filledHoles > 0
    ? `Filled ${filledHoles.toLocaleString()} ${filledHoles === 1 ? 'hole' : 'holes'} in imported outlines. Annotations keep only their outer edge.`
    : null

  return {
    annotationsImporting,
    annotationImportError,
    annotationImportNotice,
    importAnnotationDocument,
    importDroppedFiles,
  }
}
