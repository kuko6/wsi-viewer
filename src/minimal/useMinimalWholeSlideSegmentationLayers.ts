import { useMemo } from 'react'
import {
  COORDINATE_SYSTEM,
  PathLayer,
  ScatterplotLayer,
  type Layer,
} from 'deck.gl'
import { DETAIL_VIEW_ID } from '@hms-dbmi/viv'
import type { WholeSlideSegmentationChunk } from './model/wholeSlideSegmentation'

const OUTLINE_COLOR: [number, number, number, number] = [142, 226, 250, 205]
const CENTROID_COLOR: [number, number, number, number] = [142, 226, 250, 190]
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

type ChunkLayerData = {
  path: BinaryPathData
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

export function useMinimalWholeSlideSegmentationLayers(args: {
  chunks: readonly WholeSlideSegmentationChunk[]
  zoom: number
  isNavigating: boolean
  hasImage: boolean
  visible: boolean
}): Layer[] {
  const { chunks, hasImage, isNavigating, visible, zoom } = args
  return useMemo(() => {
    if (!hasImage || !visible || chunks.length === 0) return []
    const imagePixelsPerScreenPixel = Math.pow(2, zoom)
    return chunks.flatMap((chunk) => {
      const showOutlines =
        !isNavigating &&
        chunk.averageSize * imagePixelsPerScreenPixel >=
        OUTLINE_LOD_THRESHOLD_PX
      const data = layerDataFor(chunk)
      return [
        new PathLayer({
          id: `minimal-whole-slide-nuclei-path-${chunk.id}-#${DETAIL_VIEW_ID}#`,
          data: data.path,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          pickable: false,
          visible: showOutlines,
          _pathType: 'open',
          getColor: OUTLINE_COLOR,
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
          getFillColor: CENTROID_COLOR,
          parameters: OVERLAY_DEPTH_PARAMS,
        }),
      ]
    })
  }, [chunks, hasImage, isNavigating, visible, zoom])
}
