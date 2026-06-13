import { useMemo } from 'react'
import { DETAIL_VIEW_ID } from '@hms-dbmi/viv'
import {
  COORDINATE_SYSTEM,
  GeoJsonLayer,
  PathLayer,
  ScatterplotLayer,
} from 'deck.gl'
import type { Layer } from 'deck.gl'
import type {
  ActiveAnnotationTool,
  AnnotationFillMode,
  AnnotationPoint,
  ImageAnnotation,
  LoadedSegmentation,
  PickedSegmentation,
  SegmentationColorMode,
  SegmentationFeature,
  SegmentationFillMode,
  SegmentationMode,
  SegmentationProperties,
} from '../types'
import {
  buildSegmentationColorBuffer,
  makeSegmentationColorAccessor,
} from '../lib/geojson'
import type {
  AnnotationVertexHandle,
  AnnotationVertexInfo,
  DeckInteractionEvent,
} from './useViewerInteraction'

const FILL_ALPHA = 80
const LOD_PIXEL_THRESHOLD = 4
const LOD_DOT_RADIUS_PX = 2
const HIGHLIGHT_RGB: [number, number, number] = [255, 235, 0]
const HIGHLIGHT_LINE_ALPHA = 255
const HIGHLIGHT_FILL_ALPHA = 90
const HIGHLIGHT_LINE_WIDTH = 2.5
const ANNOTATION_LINE_ALPHA = 230
const ANNOTATION_FILL_ALPHA = 45
const ANNOTATION_SELECTED_FILL_ALPHA = 70
const ANNOTATION_DRAFT_COLOR: [number, number, number, number] = [
  255, 255, 255, 230,
]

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

export function useViewerOverlayLayers(args: {
  loader: unknown[] | null
  zoom: number
  isInteracting: boolean
  exportOverlaysVisible: boolean
  segmentation: LoadedSegmentation | null
  segmentationVisible: boolean
  segmentationMode: SegmentationMode
  segmentationColorMode: SegmentationColorMode
  segmentationSingleColor: [number, number, number]
  segmentationClassOverrides: Record<string, [number, number, number]>
  segmentationFillMode: SegmentationFillMode
  segmentationOpacity: number
  pickedSegmentation: PickedSegmentation | null
  annotations: ImageAnnotation[]
  selectedAnnotationId: string | null
  annotationFillMode: AnnotationFillMode
  annotationTool: ActiveAnnotationTool | null
  draftPoints: AnnotationPoint[]
  vertexHandles: AnnotationVertexHandle[]
  setHoveringVertexHandle: (hovering: boolean) => void
  handleVertexClick: (
    info: AnnotationVertexInfo,
    event: DeckInteractionEvent,
  ) => boolean
  handleVertexDragStart: (
    info: AnnotationVertexInfo,
    event: DeckInteractionEvent,
  ) => boolean
  handleVertexDrag: (
    info: AnnotationVertexInfo,
    event: DeckInteractionEvent,
  ) => boolean
  handleVertexDragEnd: (
    info: AnnotationVertexInfo,
    event: DeckInteractionEvent,
  ) => boolean
}) {
  const {
    annotationFillMode,
    annotations,
    annotationTool,
    draftPoints,
    exportOverlaysVisible,
    handleVertexClick,
    handleVertexDrag,
    handleVertexDragEnd,
    handleVertexDragStart,
    isInteracting,
    loader,
    pickedSegmentation,
    segmentation,
    segmentationClassOverrides,
    segmentationColorMode,
    segmentationFillMode,
    segmentationMode,
    segmentationOpacity,
    segmentationSingleColor,
    segmentationVisible,
    selectedAnnotationId,
    setHoveringVertexHandle,
    vertexHandles,
    zoom,
  } = args

  const useDots = useMemo(() => {
    if (!segmentation || segmentation.avgCellSize <= 0) return false
    const pixelSize = segmentation.avgCellSize * Math.pow(2, zoom)
    return pixelSize > 0 && pixelSize < LOD_PIXEL_THRESHOLD
  }, [segmentation, zoom])

  const cellColorBuffer = useMemo(() => {
    if (!segmentation) return null
    return buildSegmentationColorBuffer(
      segmentation.data.features as SegmentationFeature[],
      segmentation.cellBinary,
      segmentationColorMode,
      segmentationSingleColor,
      segmentationClassOverrides,
    )
  }, [
    segmentation,
    segmentationClassOverrides,
    segmentationColorMode,
    segmentationSingleColor,
  ])

  const nucleusColorBuffer = useMemo(() => {
    if (
      !segmentation ||
      !segmentation.nucleusFeatures ||
      !segmentation.nucleusBinary
    ) {
      return null
    }
    return buildSegmentationColorBuffer(
      segmentation.nucleusFeatures,
      segmentation.nucleusBinary,
      segmentationColorMode,
      segmentationSingleColor,
      segmentationClassOverrides,
      segmentation.nucleusToCellIdx,
    )
  }, [
    segmentation,
    segmentationClassOverrides,
    segmentationColorMode,
    segmentationSingleColor,
  ])

  const segmentationLayers = useMemo(() => {
    // Dropping overlays in the same render as loader=null keeps deck.gl on
    // its working finalize-on-diff path during image close/replacement.
    if (!loader || !segmentation) return []
    const wantsCell =
      segmentationVisible && segmentationMode !== 'nucleus'
    const wantsNucleus =
      segmentationVisible &&
      segmentationMode !== 'cell' &&
      segmentation.nucleusBinary !== null
    const dotsActive = useDots || isInteracting
    const colorMode = segmentationColorMode
    const cellGetLineColor = makeSegmentationColorAccessor(
      colorMode,
      segmentationSingleColor,
      segmentationClassOverrides,
      255,
    )
    const cellGetFillColor = makeSegmentationColorAccessor(
      colorMode,
      segmentationSingleColor,
      segmentationClassOverrides,
      FILL_ALPHA,
    )
    const nucleusGetLineColor = makeSegmentationColorAccessor(
      colorMode,
      segmentationSingleColor,
      segmentationClassOverrides,
      255,
      segmentation.nucleusToCellIdx,
    )
    const nucleusGetFillColor = makeSegmentationColorAccessor(
      colorMode,
      segmentationSingleColor,
      segmentationClassOverrides,
      FILL_ALPHA,
      segmentation.nucleusToCellIdx,
    )
    const colorTrigger = [
      colorMode,
      segmentationSingleColor.join(','),
      JSON.stringify(segmentationClassOverrides),
    ].join('|')
    const layers: Layer[] = [
      new GeoJsonLayer<SegmentationProperties>({
        id: `geojson-segmentation-cell-#${DETAIL_VIEW_ID}#`,
        data: segmentation.cellBinary as never,
        visible: wantsCell && !dotsActive,
        coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
        pickable: false,
        stroked: true,
        filled: segmentationFillMode === 'filled',
        lineWidthUnits: 'pixels',
        lineWidthMinPixels: 1,
        getLineWidth: 1,
        getLineColor: cellGetLineColor as never,
        getFillColor: cellGetFillColor as never,
        opacity: segmentationOpacity,
        updateTriggers: {
          getLineColor: colorTrigger,
          getFillColor: colorTrigger,
        },
        parameters: {
          depthCompare: 'always',
          depthWriteEnabled: false,
        },
      }),
    ]
    if (segmentation.nucleusBinary) {
      layers.push(
        new GeoJsonLayer<SegmentationProperties>({
          id: `geojson-segmentation-nucleus-#${DETAIL_VIEW_ID}#`,
          data: segmentation.nucleusBinary as never,
          visible: wantsNucleus && !dotsActive,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          stroked: true,
          filled: segmentationFillMode === 'filled',
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 1,
          getLineWidth: 1,
          getLineColor: nucleusGetLineColor as never,
          getFillColor: nucleusGetFillColor as never,
          opacity: segmentationOpacity,
          updateTriggers: {
            getLineColor: colorTrigger,
            getFillColor: colorTrigger,
          },
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    if (cellColorBuffer) {
      layers.push(
        new ScatterplotLayer({
          id: `scatterplot-segmentation-cell-#${DETAIL_VIEW_ID}#`,
          data: {
            length: segmentation.cellCentroids.length / 2,
            attributes: {
              getPosition: {
                value: segmentation.cellCentroids,
                size: 2,
              },
              getFillColor: { value: cellColorBuffer, size: 4 },
            },
          },
          visible: wantsCell && dotsActive,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          radiusUnits: 'pixels',
          getRadius: LOD_DOT_RADIUS_PX,
          radiusMinPixels: 1,
          opacity: segmentationOpacity,
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    if (segmentation.nucleusCentroids && nucleusColorBuffer) {
      layers.push(
        new ScatterplotLayer({
          id: `scatterplot-segmentation-nucleus-#${DETAIL_VIEW_ID}#`,
          data: {
            length: segmentation.nucleusCentroids.length / 2,
            attributes: {
              getPosition: {
                value: segmentation.nucleusCentroids,
                size: 2,
              },
              getFillColor: { value: nucleusColorBuffer, size: 4 },
            },
          },
          visible: wantsNucleus && dotsActive,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          radiusUnits: 'pixels',
          getRadius: LOD_DOT_RADIUS_PX,
          radiusMinPixels: 1,
          opacity: segmentationOpacity,
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    if (pickedSegmentation && segmentationVisible) {
      const highlightFeatures: SegmentationFeature[] = []
      if (wantsCell) {
        const feature = segmentation.data.features[
          pickedSegmentation.cellIndex
        ] as SegmentationFeature | undefined
        if (feature) highlightFeatures.push(feature)
      }
      if (
        wantsNucleus &&
        pickedSegmentation.nucleusIndex !== null &&
        segmentation.nucleusFeatures
      ) {
        const feature =
          segmentation.nucleusFeatures[pickedSegmentation.nucleusIndex]
        if (feature) highlightFeatures.push(feature)
      }
      if (highlightFeatures.length > 0) {
        layers.push(
          new GeoJsonLayer<SegmentationProperties>({
            id: `geojson-segmentation-highlight-#${DETAIL_VIEW_ID}#`,
            data: highlightFeatures as never,
            coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
            pickable: false,
            stroked: true,
            filled: true,
            lineWidthUnits: 'pixels',
            lineWidthMinPixels: HIGHLIGHT_LINE_WIDTH,
            getLineWidth: HIGHLIGHT_LINE_WIDTH,
            getLineColor: [
              ...HIGHLIGHT_RGB,
              HIGHLIGHT_LINE_ALPHA,
            ] as never,
            getFillColor: [
              ...HIGHLIGHT_RGB,
              HIGHLIGHT_FILL_ALPHA,
            ] as never,
            parameters: {
              depthCompare: 'always',
              depthWriteEnabled: false,
            },
          }),
        )
      }
    }
    return layers
  }, [
    cellColorBuffer,
    isInteracting,
    loader,
    nucleusColorBuffer,
    pickedSegmentation,
    segmentation,
    segmentationClassOverrides,
    segmentationColorMode,
    segmentationFillMode,
    segmentationMode,
    segmentationOpacity,
    segmentationSingleColor,
    segmentationVisible,
    useDots,
  ])

  const annotationLayers = useMemo(() => {
    if (!loader) return []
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
          id: `geojson-freehand-annotations-#${DETAIL_VIEW_ID}#`,
          data: features as never,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          stroked: true,
          filled: annotationFillMode === 'filled',
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 1,
          getLineWidth: ((feature: AnnotationFeature) =>
            feature.properties.selected ? 2.5 : 1.5) as never,
          getLineColor: ((feature: AnnotationFeature) =>
            feature.properties.selected
              ? [...HIGHLIGHT_RGB, HIGHLIGHT_LINE_ALPHA]
              : [
                  ...feature.properties.color,
                  ANNOTATION_LINE_ALPHA,
                ]) as never,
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
    if (vertexHandles.length > 0) {
      layers.push(
        new ScatterplotLayer<AnnotationVertexHandle>({
          id: `scatterplot-annotation-vertex-handles-#${DETAIL_VIEW_ID}#`,
          data: vertexHandles,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: true,
          radiusUnits: 'pixels',
          getPosition: (handle) => handle.position,
          getRadius: (handle) => (handle.kind === 'insert' ? 2.5 : 3.5),
          stroked: true,
          filled: true,
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 1.5,
          getLineColor: (handle) =>
            handle.kind === 'insert'
              ? [255, 255, 255, 230]
              : [...handle.color, 255],
          getFillColor: (handle) =>
            handle.kind === 'insert'
              ? [...handle.color, 220]
              : [255, 255, 255, 235],
          onHover: (info) => setHoveringVertexHandle(!!info.object),
          onClick: handleVertexClick,
          onDragStart: handleVertexDragStart,
          onDrag: handleVertexDrag,
          onDragEnd: handleVertexDragEnd,
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    if (draftPoints.length > 1) {
      const draftPath =
        annotationTool &&
        annotationTool !== 'freehand' &&
        annotationTool !== 'smart' &&
        draftPoints.length > 2
          ? [...draftPoints, draftPoints[0]]
          : draftPoints
      layers.push(
        new PathLayer<{ path: AnnotationPoint[] }>({
          id: `path-annotation-draft-#${DETAIL_VIEW_ID}#`,
          data: [{ path: draftPath }],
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
    if (annotationTool === 'polygon' && draftPoints.length > 0) {
      layers.push(
        new ScatterplotLayer<AnnotationPoint>({
          id: `scatterplot-polygon-draft-points-#${DETAIL_VIEW_ID}#`,
          data: draftPoints,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          radiusUnits: 'pixels',
          getPosition: (point) => point,
          getRadius: 3,
          stroked: true,
          filled: true,
          lineWidthUnits: 'pixels',
          lineWidthMinPixels: 1.5,
          getLineColor: ANNOTATION_DRAFT_COLOR,
          getFillColor: [20, 20, 20, 230],
          parameters: {
            depthCompare: 'always',
            depthWriteEnabled: false,
          },
        }),
      )
    }
    return layers
  }, [
    annotationFillMode,
    annotations,
    annotationTool,
    draftPoints,
    handleVertexClick,
    handleVertexDrag,
    handleVertexDragEnd,
    handleVertexDragStart,
    loader,
    selectedAnnotationId,
    setHoveringVertexHandle,
    vertexHandles,
  ])

  return useMemo(
    () =>
      exportOverlaysVisible
        ? [...segmentationLayers, ...annotationLayers]
        : [],
    [annotationLayers, exportOverlaysVisible, segmentationLayers],
  )
}
