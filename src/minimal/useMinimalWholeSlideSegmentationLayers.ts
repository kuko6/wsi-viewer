import { useMemo } from 'react'
import {
  COORDINATE_SYSTEM,
  PathLayer,
  ScatterplotLayer,
  SolidPolygonLayer,
  type Layer,
} from 'deck.gl'
import { DETAIL_VIEW_ID } from '@hms-dbmi/viv'
import type { WholeSlideSegmentationChunk } from './model/wholeSlideSegmentation'
import {
  fillAlpha,
  lineAlpha,
  modelNucleusColor,
  type AnnotationGroupDisplay,
  type Rgba,
} from './model/annotationDisplay'

const OUTLINE_LOD_THRESHOLD_PX = 3
const OVERLAY_DEPTH_PARAMS = {
  depthCompare: 'always' as const,
  depthWriteEnabled: false,
}

type BinaryPathData = {
  length: number
  startIndices: Uint32Array
  attributes: {
    getPath: { value: Float32Array; size: 2 }
  }
}

type BinaryPointData = {
  length: number
  attributes: {
    getPosition: { value: Float32Array; size: 2 }
  }
}

type BinaryPolygonData = {
  length: number
  startIndices: Uint32Array
  attributes: {
    getPolygon: { value: Float32Array; size: 2 }
  }
}

type ChunkLayerData = {
  path: BinaryPathData
  polygon: BinaryPolygonData
  point: BinaryPointData
}

// Zoom and navigation change only which LOD is visible. Stable data wrappers
// let deck.gl retain path tessellation and GPU attributes instead of
// rebuilding every nucleus whenever the camera moves.
const layerDataByChunk = new WeakMap<
  WholeSlideSegmentationChunk,
  ChunkLayerData
>()

function layerDataFor(
  chunk: WholeSlideSegmentationChunk,
): ChunkLayerData {
  const existing = layerDataByChunk.get(chunk)
  if (existing) return existing
  const data: ChunkLayerData = {
    path: {
      length: chunk.instanceCount,
      startIndices: chunk.pathIndices,
      attributes: {
        getPath: { value: chunk.positions, size: 2 },
      },
    },
    // Each nucleus path is one exterior ring, so the same buffers describe
    // its fill polygon.
    polygon: {
      length: chunk.instanceCount,
      startIndices: chunk.pathIndices,
      attributes: {
        getPolygon: { value: chunk.positions, size: 2 },
      },
    },
    point: {
      length: chunk.instanceCount,
      attributes: {
        getPosition: { value: chunk.centroids, size: 2 },
      },
    },
  }
  layerDataByChunk.set(chunk, data)
  return data
}

// One color is a constant accessor; Per nucleus looks each instance's run
// ordinal up in its chunk so hues match the editable copies of the same nuclei
// (see modelNucleusColor). deck.gl calls accessors on binary data with the
// instance index.
function colorAccessor(
  display: AnnotationGroupDisplay,
  chunk: WholeSlideSegmentationChunk,
  alpha: number,
): Rgba | ((_: unknown, info: { index: number }) => Rgba) {
  if (display.colorBy !== 'unique') {
    const [r, g, b] = display.color
    return [r, g, b, alpha]
  }
  return (_, { index }) => {
    const [r, g, b] = modelNucleusColor(display, chunk.ordinals[index])
    return [r, g, b, alpha]
  }
}

export function useMinimalWholeSlideSegmentationLayers(args: {
  chunks: readonly WholeSlideSegmentationChunk[]
  // The whole image nuclei group's display settings in this split.
  display: AnnotationGroupDisplay
  zoom: number
  isNavigating: boolean
  hasImage: boolean
  visible: boolean
}): Layer[] {
  const { chunks, display, hasImage, isNavigating, visible, zoom } = args
  return useMemo(() => {
    if (!hasImage || !visible || chunks.length === 0 || display.hidden) return []
    const imagePixelsPerScreenPixel = Math.pow(2, zoom)
    const outlineAlpha = lineAlpha(display)
    const fill = fillAlpha(display)
    // Colors change only with these settings; data identity stays stable.
    const colorTrigger = [display.colorBy, ...display.color, display.opacity]
    return chunks.flatMap((chunk) => {
      const showOutlines =
        !isNavigating &&
        chunk.averageSize * imagePixelsPerScreenPixel >=
        OUTLINE_LOD_THRESHOLD_PX
      const data = layerDataFor(chunk)
      const layers: Layer[] = []
      if (fill !== null) {
        layers.push(
          new SolidPolygonLayer({
            id: `minimal-whole-slide-nuclei-fill-${chunk.id}-#${DETAIL_VIEW_ID}#`,
            data: data.polygon,
            coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
            pickable: false,
            visible: showOutlines,
            // Binary rings are used as given: no per-polygon normalization.
            _normalize: false,
            getFillColor: colorAccessor(display, chunk, fill),
            updateTriggers: { getFillColor: colorTrigger },
            parameters: OVERLAY_DEPTH_PARAMS,
          }),
        )
      }
      layers.push(
        new PathLayer({
          id: `minimal-whole-slide-nuclei-path-${chunk.id}-#${DETAIL_VIEW_ID}#`,
          data: data.path,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          visible: showOutlines,
          _pathType: 'open',
          getColor: colorAccessor(display, chunk, outlineAlpha),
          updateTriggers: { getColor: colorTrigger },
          getWidth: 1,
          widthUnits: 'pixels',
          widthMinPixels: 1,
          parameters: OVERLAY_DEPTH_PARAMS,
        }),
        new ScatterplotLayer({
          id: `minimal-whole-slide-nuclei-points-${chunk.id}-#${DETAIL_VIEW_ID}#`,
          data: data.point,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          visible: !showOutlines,
          filled: true,
          stroked: false,
          radiusUnits: 'pixels',
          getRadius: 1.5,
          radiusMinPixels: 1,
          getFillColor: colorAccessor(display, chunk, outlineAlpha),
          updateTriggers: { getFillColor: colorTrigger },
          parameters: OVERLAY_DEPTH_PARAMS,
        }),
      )
      return layers
    })
  }, [chunks, display, hasImage, isNavigating, visible, zoom])
}
