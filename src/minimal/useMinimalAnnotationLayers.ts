import { useMemo } from 'react'
import { COORDINATE_SYSTEM, GeoJsonLayer, PathLayer } from 'deck.gl'
import type { Layer } from 'deck.gl'
import { DETAIL_VIEW_ID } from '@hms-dbmi/viv'
import type { AnnotationPoint, ImageAnnotation } from '../types'

const ANNOTATION_LINE_ALPHA = 230
const ANNOTATION_FILL_ALPHA = 0
const ANNOTATION_SELECTED_FILL_ALPHA = 0
const ANNOTATION_DRAFT_COLOR: [number, number, number, number] = [
  255, 235, 0, 230,
]
const HIGHLIGHT_RGB: [number, number, number] = [255, 235, 0]
const HIGHLIGHT_LINE_ALPHA = 255

type AnnotationFeature = {
  type: 'Feature'
  geometry: {
    type: 'Polygon'
    coordinates: AnnotationPoint[][]
  }
  properties: {
    id: string
    color: [number, number, number]
    selected: boolean
  }
}

// deck.gl overlays for manual annotations: committed shapes as filled GeoJSON
// polygons (selected = yellow highlight) plus the in-progress stroke as a
// plain path. Everything lives in image-pixel CARTESIAN space, matching the
// image layer, and is pickable: false — hit-testing happens in JS.
export function useMinimalAnnotationLayers(args: {
  annotations: ImageAnnotation[]
  selectedAnnotationId: string | null
  draftPoints: AnnotationPoint[]
  hasImage: boolean
}): Layer[] {
  const { annotations, draftPoints, hasImage, selectedAnnotationId } = args
  return useMemo(() => {
    if (!hasImage) return []
    const layers: Layer[] = []
    if (annotations.length > 0) {
      const features: AnnotationFeature[] = annotations.map((annotation) => ({
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [[...annotation.points, annotation.points[0]]],
        },
        properties: {
          id: annotation.id,
          color: annotation.color,
          selected: annotation.id === selectedAnnotationId,
        },
      }))
      layers.push(
        new GeoJsonLayer({
          id: `minimal-geojson-annotations-#${DETAIL_VIEW_ID}#`,
          data: features as never,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          stroked: true,
          filled: true,
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 1,
          getLineWidth: ((feature: AnnotationFeature) =>
            feature.properties.selected ? 2.5 : 1.5) as never,
          getLineColor: ((feature: AnnotationFeature) =>
            feature.properties.selected
              ? [...HIGHLIGHT_RGB, HIGHLIGHT_LINE_ALPHA]
              : [...feature.properties.color, ANNOTATION_LINE_ALPHA]) as never,
          getFillColor: ((feature: AnnotationFeature) => [
            ...feature.properties.color,
            feature.properties.selected
              ? ANNOTATION_SELECTED_FILL_ALPHA
              : ANNOTATION_FILL_ALPHA,
          ]) as never,
          updateTriggers: {
            getLineWidth: selectedAnnotationId,
            getLineColor: selectedAnnotationId,
            getFillColor: selectedAnnotationId,
          },
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    if (draftPoints.length > 1) {
      layers.push(
        new PathLayer<{ path: AnnotationPoint[] }>({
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
        }),
      )
    }
    return layers
  }, [annotations, draftPoints, hasImage, selectedAnnotationId])
}
