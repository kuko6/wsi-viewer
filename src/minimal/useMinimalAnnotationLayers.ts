import { useMemo } from 'react'
import { COORDINATE_SYSTEM, PathLayer } from 'deck.gl'
import type { Layer } from 'deck.gl'
import { DETAIL_VIEW_ID } from '@hms-dbmi/viv'
import type { AnnotationPoint, ImageAnnotation } from '../types'

const ANNOTATION_LINE_ALPHA = 230
const ANNOTATION_DRAFT_COLOR: [number, number, number, number] = [
  255, 235, 0, 230,
]
const HIGHLIGHT_RGB: [number, number, number] = [255, 235, 0]
const HIGHLIGHT_LINE_ALPHA = 255

type AnnotationPath = {
  id: string
  path: AnnotationPoint[]
  color: [number, number, number]
}

// deck.gl overlays for manual annotations. Saved shapes are outline-only paths
// because transparent GeoJSON polygons still pay the triangulation cost. The
// saved and draft layers are memoized independently so a live stroke never
// rebuilds all committed annotation geometry. Hit-testing remains in JS.
export function useMinimalAnnotationLayers(args: {
  annotations: ImageAnnotation[]
  selectedAnnotationId: string | null
  draftPoints: AnnotationPoint[]
  hasImage: boolean
}): Layer[] {
  const { annotations, draftPoints, hasImage, selectedAnnotationId } = args
  const annotationPaths = useMemo<AnnotationPath[]>(
    () =>
      annotations.map((annotation) => ({
        id: annotation.id,
        // PathLayer draws open paths, so repeat the first vertex once when the
        // saved annotation changes. This allocation no longer occurs for each
        // in-progress draft point.
        path: [...annotation.points, annotation.points[0]],
        color: annotation.color,
      })),
    [annotations],
  )

  const committedLayer = useMemo<Layer | null>(() => {
    if (!hasImage || annotationPaths.length === 0) return null
    return new PathLayer<AnnotationPath>({
      id: `minimal-path-annotations-#${DETAIL_VIEW_ID}#`,
      data: annotationPaths,
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      pickable: false,
      getPath: (datum) => datum.path,
      getColor: (datum) =>
        datum.id === selectedAnnotationId
          ? [...HIGHLIGHT_RGB, HIGHLIGHT_LINE_ALPHA]
          : [...datum.color, ANNOTATION_LINE_ALPHA],
      getWidth: (datum) => (datum.id === selectedAnnotationId ? 2.5 : 1.5),
      widthUnits: 'pixels',
      widthMinPixels: 1,
      updateTriggers: {
        getColor: selectedAnnotationId,
        getWidth: selectedAnnotationId,
      },
      parameters: {
        depthCompare: 'always',
        depthWriteEnabled: false,
      },
    })
  }, [annotationPaths, hasImage, selectedAnnotationId])

  const draftLayer = useMemo<Layer | null>(() => {
    if (!hasImage || draftPoints.length <= 1) return null
    return new PathLayer<{ path: AnnotationPoint[] }>({
      id: `minimal-path-annotation-draft-#${DETAIL_VIEW_ID}#`,
      data: [{ path: draftPoints }],
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      pickable: false,
      getPath: (datum) => datum.path,
      getColor: ANNOTATION_DRAFT_COLOR,
      getWidth: 2,
      widthUnits: 'pixels',
      parameters: {
        depthCompare: 'always',
        depthWriteEnabled: false,
      },
    })
  }, [draftPoints, hasImage])

  return useMemo(
    () => [committedLayer, draftLayer].filter((layer): layer is Layer => !!layer),
    [committedLayer, draftLayer],
  )
}
