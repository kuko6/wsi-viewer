import type { Feature, Geometry } from 'geojson'

export type PaneDropZone = 'left' | 'right' | 'top' | 'bottom' | 'center'

// The per-pane action bundle shared by the floating chrome and the context
// menu, so pane operations are declared once instead of drilled through every
// layer. `openImage` is added by Pane (it owns the file input).
export type PaneActions = {
  openImage: () => void
  closeImage: () => void
  splitRight: () => void
  splitBelow: () => void
  mirror: () => void
  setAnchor: () => void
  matchToAnchor: () => void
  toggleSynchronized: () => void
  toggleMaximized: () => void
  toggleFloating: () => void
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
