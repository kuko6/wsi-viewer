import type { ImageAnnotation } from '../../types'
import type { WholeSlideSegmentationChunk } from '../model/wholeSlideSegmentationChunk'

// The Annotations inspector's search: a case-insensitive match anywhere in an
// annotation's name ("368" finds "Nucleus 368", "cell 12" finds "Cell 12").
export function annotationSearchNeedle(query: string): string {
  return query.trim().toLocaleLowerCase()
}

export function annotationNameMatches(name: string, needle: string): boolean {
  return name.toLocaleLowerCase().includes(needle)
}

// Whole image nuclei still held as chunks have no annotation yet; this is the
// name their list rows show, so search finds them by it too.
export function wholeSlideNucleusName(ordinal: number): string {
  return `Nucleus ${ordinal + 1}`
}

export function wholeSlideNucleiMatch(
  chunks: readonly WholeSlideSegmentationChunk[],
  annotations: readonly ImageAnnotation[],
  needle: string,
): boolean {
  for (const annotation of annotations) {
    if (annotationNameMatches(annotation.name, needle)) return true
  }
  for (const chunk of chunks) {
    for (let index = 0; index < chunk.instanceCount; index++) {
      if (annotationNameMatches(wholeSlideNucleusName(chunk.ordinals[index]), needle)) {
        return true
      }
    }
  }
  return false
}
