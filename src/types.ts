import type { BinaryFeatureCollection } from '@loaders.gl/schema'
import type { Feature, FeatureCollection, Geometry } from 'geojson'

// A loaded image. When a pane is mirrored, the `loader` reference is shared
// across panes so we don't pay the load cost or memory twice.
export type LoadedImage = {
  loader: any[]
  metadata: any
  fileName: string
  loadTime: number
}

export type PaneDropZone = 'left' | 'right' | 'top' | 'bottom' | 'center'

// The per-pane action bundle shared by the floating chrome and the context
// menu, so pane operations are declared once instead of drilled through every
// layer. `openImage` is added by MinimalPane (it owns the file input).
export type MinimalPaneActions = {
  openImage: () => void
  closeImage: () => void
  splitRight: () => void
  splitBelow: () => void
  mirror: () => void
  setAnchor: () => void
  matchToAnchor: () => void
  toggleSynchronized: () => void
  closePane: () => void
}

export type AnnotationPoint = [number, number]

// Collections organize large related annotation sets without changing the
// annotation object itself. Whole-slide nuclei stay ordinary editable
// polygons; the collection only controls how they are grouped in the UI.
export const WHOLE_SLIDE_NUCLEI_COLLECTION_ID = 'whole-slide-nuclei'

export type AnnotationTool = 'freehand' | 'rectangle' | 'polygon' | 'ellipse'
export type ActiveAnnotationTool = AnnotationTool | 'smart'
export type SmartSegmentationMode = 'nucleus' | 'cluster'

// Whether manual annotations render as just an outline or as a translucent
// filled polygon (still with an outline). Mirrors SegmentationFillMode but kept
// separate so the two overlays can be toggled independently.
export type AnnotationFillMode = 'outline' | 'filled'

export type SmartSegmentationProvenance = {
  mode: SmartSegmentationMode
  channelIndex: number
  channelName: string
  prompt?: 'point' | 'box'
  box?: {
    minX: number
    minY: number
    maxX: number
    maxY: number
  }
  model: string
  score: number
  generationTimeMs: number
  cropAttempts: number
}

export type AnnotationBoundingBox = {
  minX: number
  minY: number
  maxX: number
  maxY: number
  width: number
  height: number
}

export type AnnotationGeometryStats = {
  area: number
  perimeter: number
  bbox: AnnotationBoundingBox
  vertexCount: number
  pixelCount: number
}

export type AnnotationChannelStats = {
  channelIndex: number
  channelName: string
  count: number
  min: number
  max: number
  mean: number
  median: number
}

export type AnnotationQuantification =
  | {
      status: 'pending' | 'running'
      visibleChannels: number[]
    }
  | {
      status: 'complete'
      visibleChannels: number[]
      geometry: AnnotationGeometryStats
      channels: AnnotationChannelStats[]
      elapsedMs: number
    }
  | {
      status: 'error'
      visibleChannels: number[]
      error: string
    }

export type ImageAnnotation = {
  id: string
  name: string
  collectionId?: string
  tool?: AnnotationTool
  points: AnnotationPoint[]
  color: [number, number, number]
  createdAt: number
  quantification: AnnotationQuantification
  smartSegmentation?: SmartSegmentationProvenance
  sourceProperties?: SegmentationProperties
}

export type SegmentationProperties = {
  objectType?: string
  measurements?: Record<string, number | string>
  classification?: {
    name?: string
    color?: number[]
  }
  [key: string]: unknown
}

export type SegmentationFeature = Feature<Geometry, SegmentationProperties>

// QuPath-style GeoJSON: each feature's primary `geometry` is the whole-cell
// outline; an optional `nucleusGeometry` (sibling to `geometry`, not nested in
// properties) carries the nucleus outline. We promote it into the feature type
// here so the rest of the code can read it without unsafe casts.
export type SegmentationFeatureWithNucleus = SegmentationFeature & {
  nucleusGeometry?: Geometry
}

export type SegmentationMode = 'cell' | 'nucleus' | 'both'

// How segmentation outlines are colored:
// - 'single': every feature uses the user-picked default color.
// - 'class':  use `classification.color` from QuPath, optionally with per-class
//   user overrides keyed by the original color tuple.
// - 'unique': assign each feature a distinct color via golden-angle hue
//   cycling on the feature's index, so adjacent cells separate visually.
export type SegmentationColorMode = 'single' | 'class' | 'unique'

// Whether segmentation features render as just outlines or as filled polygons
// (still with an outline). Filled mode applies a reduced-alpha version of the
// same color accessor so the image underneath stays visible.
export type SegmentationFillMode = 'outline' | 'filled'

// A "class" is the set of features that share a classification.color tuple.
// We pick the display name from the first feature in the group, unless
// different features under the same color disagree on `classification.name`,
// in which case the name is ambiguous and we fall back to "Class #N".
export type SegmentationClass = {
  key: string
  name: string
  color: [number, number, number]
  count: number
}

// What we hand to the inspector when the user clicks an outline. We store
// both the cell index and (if the cell has one) the nucleus index so the
// highlight overlay can follow the active segmentation mode — if the user
// clicked a nucleus and then switches to 'cell' view, we still know which
// cell to highlight. `source` is the layer that was originally hit and is
// used by the inspector for its "Cell #N" / "Nucleus #N" header.
export type PickedSegmentation = {
  source: 'cell' | 'nucleus'
  cellIndex: number
  nucleusIndex: number | null
  properties: SegmentationProperties
}

// Spatial index for CPU point-in-polygon hit-testing on click. We compute it
// once at load so a click does a linear bbox sweep (fast, ~1ms for 50k cells)
// and then runs precise ray-casting only on the handful of features whose
// bbox actually contains the cursor. `ringRanges` maps a feature index → its
// rings in `binary.polygons.primitivePolygonIndices`, since the binary
// layout interleaves rings from every polygon in one big array.
export type PolygonHitIndex = {
  bboxes: Float32Array
  ringRanges: Uint32Array
}

// `data` is kept for inspection/serialization; `cellBinary` and `nucleusBinary`
// are what we feed to deck.gl. Pre-triangulated binary form lets GeoJsonLayer
// skip JSON normalization and earcut on every layer rebuild.
export type LoadedSegmentation = {
  data: FeatureCollection<Geometry, SegmentationProperties>
  cellBinary: BinaryFeatureCollection
  cellHitIndex: PolygonHitIndex
  nucleusBinary: BinaryFeatureCollection | null
  nucleusHitIndex: PolygonHitIndex | null
  // Retained alongside the binary form so the highlight overlay can grab the
  // picked nucleus by index — `data.features` only carries the cell outlines.
  nucleusFeatures: SegmentationFeature[] | null
  // Index translation between the two arrays. `nucleusToCellIdx[i]` is the
  // cell-index of the cell that owns nucleus i. `cellToNucleusIdx[i]` is the
  // nucleus-index for cell i, or -1 if that cell has no nucleus.
  nucleusToCellIdx: Uint32Array | null
  cellToNucleusIdx: Int32Array | null
  // Per-feature centroids (flat [x0,y0,x1,y1,…]) used by the low-zoom dot
  // rendering. `avgCellSize` is the mean (bbox width + height)/2 in world
  // units — multiplied by the viewport scale it gives the on-screen size of
  // a typical cell, which decides when to swap polygons for dots.
  cellCentroids: Float32Array
  nucleusCentroids: Float32Array | null
  avgCellSize: number
  fileName: string
  featureCount: number
  nucleusCount: number
  loadTime: number
}
