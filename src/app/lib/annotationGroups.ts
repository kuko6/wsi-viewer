import {
  WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
  type ImageAnnotation,
  type SmartSegmentationMode,
} from '../../types'
import { importedCollectionLabel, importedSegmentationGroupKey } from './importedSegmentationAnnotations'

export const MANUAL_ANNOTATION_GROUP_KEY = 'manual'
export const WHOLE_SLIDE_NUCLEI_GROUP_LABEL = 'Whole image nuclei'

export type AnnotationDisplayGroup = {
  key: string
  label: string
  // 'model' is the whole image nuclei group: found by the segmentation model,
  // mostly kept as compact chunks rather than annotations (see
  // model/wholeSlideSegmentation.ts), so it is never in groupDisplayAnnotations.
  kind: 'smart' | 'manual' | 'imported' | 'model'
  mode?: SmartSegmentationMode
  channelIndex?: number
  annotations: ImageAnnotation[]
}

// Display settings exist before a group's annotations are inspected (for
// example when resolving a style during rendering), so the group kind must be
// recoverable from its key alone.
export function annotationGroupKindForKey(
  key: string,
): AnnotationDisplayGroup['kind'] {
  if (key === WHOLE_SLIDE_NUCLEI_COLLECTION_ID) return 'model'
  if (importedCollectionLabel(key) !== null) return 'imported'
  return key.startsWith('smart:') ? 'smart' : 'manual'
}

export function annotationDisplayGroupKey(
  annotation: ImageAnnotation,
): string {
  if (annotation.collectionId === WHOLE_SLIDE_NUCLEI_COLLECTION_ID) {
    return WHOLE_SLIDE_NUCLEI_COLLECTION_ID
  }
  const importedKey = importedSegmentationGroupKey(annotation.collectionId)
  if (importedKey) return importedKey
  const provenance = annotation.smartSegmentation
  return provenance
    ? `smart:${provenance.mode}:${provenance.channelIndex}`
    : MANUAL_ANNOTATION_GROUP_KEY
}

export function groupDisplayAnnotations(
  annotations: ImageAnnotation[],
): AnnotationDisplayGroup[] {
  const groups = new Map<string, AnnotationDisplayGroup>()
  for (const annotation of annotations) {
    const key = annotationDisplayGroupKey(annotation)
    if (key === WHOLE_SLIDE_NUCLEI_COLLECTION_ID) continue
    const existing = groups.get(key)
    if (existing) {
      existing.annotations.push(annotation)
      continue
    }
    const provenance = annotation.smartSegmentation
    const importedLabel = importedCollectionLabel(key)
    groups.set(
      key,
      importedLabel !== null
        ? {
            key,
            label: importedLabel,
            kind: 'imported',
            annotations: [annotation],
          }
        : provenance
        ? {
            key,
            label:
              `${provenance.mode === 'nucleus' ? 'Smart nuclei' : 'Smart clusters'}` +
              ` / ${provenance.channelName}`,
            kind: 'smart',
            mode: provenance.mode,
            channelIndex: provenance.channelIndex,
            annotations: [annotation],
          }
        : {
            key,
            label: 'Manual annotations',
            kind: 'manual',
            annotations: [annotation],
          },
    )
  }

  const rank = (group: AnnotationDisplayGroup) => {
    if (group.kind === 'imported') return 1
    if (group.kind === 'manual') return 2
    return group.mode === 'nucleus' ? 0 : 1
  }
  return [...groups.values()].sort(
    (left, right) =>
      rank(left) - rank(right) ||
      (left.channelIndex ?? 0) - (right.channelIndex ?? 0),
  )
}
