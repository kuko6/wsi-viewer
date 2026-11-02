import type { Feature, Geometry, MultiPolygon, Polygon, Position } from 'geojson'
import { annotationToFeature } from '../../lib/annotationExport'
import type {
  AnnotationPoint,
  ImageAnnotation,
  SegmentationFeature,
  SegmentationFeatureWithNucleus,
  SegmentationProperties,
} from '../../types'
import type { CreateAnnotationOptions } from '../model/annotationDocument'

export const IMPORTED_SEGMENTATION_PREFIX = 'imported-segmentation:'
const CELL_COLOR: [number, number, number] = [74, 222, 128]
const NUCLEUS_COLOR: [number, number, number] = [142, 226, 250]
// Marks a cell whose source `nucleusGeometry` was a copy of the cell outline.
const NUCLEUS_IS_CELL = 'importedNucleusIsCell'

type ImportItem = {
  points: AnnotationPoint[]
  tool: 'polygon'
  options: CreateAnnotationOptions
}

function importedCollectionParts(id: string | undefined): {
  kind: 'cell' | 'nucleus'
  sourceKey: string
} | null {
  if (!id?.startsWith(IMPORTED_SEGMENTATION_PREFIX)) return null
  const rest = id.slice(IMPORTED_SEGMENTATION_PREFIX.length)
  const separator = rest.indexOf(':')
  if (separator < 0) return null
  const kind = rest.slice(0, separator)
  if (kind !== 'cell' && kind !== 'nucleus') return null
  return { kind, sourceKey: rest.slice(separator + 1) }
}

export function importedSegmentationKind(id: string | undefined): 'cell' | 'nucleus' | null {
  return importedCollectionParts(id)?.kind ?? null
}

export function importedSegmentationGroupKey(id: string | undefined): string | null {
  const parts = importedCollectionParts(id)
  return parts
    ? `${IMPORTED_SEGMENTATION_PREFIX}file:${parts.sourceKey}`
    : null
}

export function importedCollectionFileName(id: string): string | null {
  if (!id.startsWith(IMPORTED_SEGMENTATION_PREFIX)) return null
  const rest = id.slice(IMPORTED_SEGMENTATION_PREFIX.length)
  if (!rest.startsWith('file:')) return null
  try {
    // The optional suffix identifies the import, not the displayed filename.
    // Older exports contain only the encoded filename and still parse here.
    return decodeURIComponent(rest.slice(5).split(':')[0])
  } catch {
    return null
  }
}

// Null for anything but an imported segmentation group: callers use it to
// tell imported groups from Smart Click and hand-drawn ones. An import is
// named after its file without the GeoJSON extension: that is the name the
// user knows it by, and it tells two imports apart. Never empty, so a file
// named only ".geojson" keeps its extension.
export function importedCollectionLabel(id: string): string | null {
  const fileName = importedCollectionFileName(id)
  if (fileName === null) return null
  return fileName.replace(/\.(geo)?json$/i, '') || fileName || 'Imported file'
}

// Where an imported annotation came from: the import, whether it is a cell or
// a nucleus, the source feature index and the polygon part within it.
function importedSegmentationPart(annotation: ImageAnnotation): {
  kind: 'cell' | 'nucleus'
  sourceKey: string
  index: number
  part: number
} | null {
  const parts = importedCollectionParts(annotation.collectionId)
  if (!parts) return null
  const prefix = `${IMPORTED_SEGMENTATION_PREFIX}${parts.sourceKey}:${parts.kind}:`
  if (!annotation.id.startsWith(prefix)) return null
  const match = /^(\d+):part(\d+)$/.exec(annotation.id.slice(prefix.length))
  return match
    ? { ...parts, index: Number(match[1]), part: Number(match[2]) }
    : null
}

export function importedSegmentationPairKey(annotation: ImageAnnotation): string | null {
  const parts = importedSegmentationPart(annotation)
  return parts
    ? `${IMPORTED_SEGMENTATION_PREFIX}object:${parts.sourceKey}:${parts.index}`
    : null
}

// The source feature index shared by a cell and its nucleus. Display settings
// use it to give both outlines of one object the same Per cell hue, the role
// `nucleusToCellIdx` plays in the legacy segmentation overlay.
export function importedSegmentationObjectIndex(annotation: ImageAnnotation): number | null {
  if (!importedCollectionParts(annotation.collectionId)) return null
  const match = /:(?:cell|nucleus):(\d+):part\d+$/.exec(annotation.id)
  return match ? Number(match[1]) : null
}

function editableRing(ring: number[][], label: string): AnnotationPoint[] {
  const points = ring.map((coordinate) => [coordinate[0], coordinate[1]] as AnnotationPoint)
  if (points.length > 1) {
    const first = points[0]
    const last = points[points.length - 1]
    if (first[0] === last[0] && first[1] === last[1]) points.pop()
  }
  if (points.length < 3 || points.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) {
    throw new Error(`${label} has invalid polygon coordinates`)
  }
  return points
}

function geometryPolygons(geometry: Geometry | undefined): Position[][][] | null {
  return geometry?.type === 'Polygon'
    ? [geometry.coordinates]
    : geometry?.type === 'MultiPolygon'
      ? geometry.coordinates
      : null
}

function holeCount(geometry: Geometry | undefined): number {
  return (geometryPolygons(geometry) ?? []).reduce(
    (holes, polygon) => holes + Math.max(polygon.length - 1, 0),
    0,
  )
}

// An annotation is one exterior ring, so holes are dropped: mask tracers such
// as rasterio's `shapes` turn a single stray pixel into an inner ring, and
// rejecting the feature would throw away the whole file over it. The caller
// reports the count from `holeCount`, and a re-export writes the filled outline.
function editableParts(geometry: Geometry | undefined, label: string): AnnotationPoint[][] {
  const polygons = geometryPolygons(geometry)
  if (!polygons?.length || polygons.some((polygon) => polygon.length === 0)) {
    throw new Error(`${label} must contain polygons to be editable`)
  }
  return polygons.map((polygon, index) =>
    editableRing(polygon[0], `${label} part ${index + 1}`),
  )
}

function sameParts(left: AnnotationPoint[][], right: AnnotationPoint[][]): boolean {
  return left.length === right.length && left.every((points, part) =>
    points.length === right[part].length &&
    points.every(([x, y], index) =>
      x === right[part][index][0] && y === right[part][index][1],
    ),
  )
}

// The number in a feature id such as "cell15250" or 15250, so a row's name can
// be looked up in the file: labels need not be contiguous, so the position in
// the file drifts from them. Anything else (QuPath's UUIDs) is not a usable
// name and the caller falls back to the position.
function sourceOrdinal(id: Feature['id']): string | null {
  const match = id == null ? null : /^(?:cell[-_ ]?)?(\d+)$/i.exec(String(id))
  return match ? match[1] : null
}

export function importedSegmentationItems(
  features: SegmentationFeature[],
  fileName: string,
): { items: ImportItem[]; filledHoles: number } {
  const items: ImportItem[] = []
  let filledHoles = 0
  // Filenames are display labels: separate files often share "objects.geojson".
  // Persist this namespace in exported IDs so grouping and paired deletion
  // remain stable when the annotations are exported and imported again.
  const sourceKey = `${encodeURIComponent(fileName)}:${crypto.randomUUID()}`
  const cellCollectionId = `${IMPORTED_SEGMENTATION_PREFIX}cell:${sourceKey}`
  const nucleusCollectionId = `${IMPORTED_SEGMENTATION_PREFIX}nucleus:${sourceKey}`
  const parsed = features.map((source, index) => {
    const feature = source as SegmentationFeatureWithNucleus
    const sourceName = feature.properties?.name
    const ordinal = sourceOrdinal(feature.id) ?? index + 1
    const cellName = typeof sourceName === 'string' && sourceName.trim()
      ? sourceName
      : `Cell ${ordinal}`
    const nucleusName = `Nucleus ${ordinal}`
    return {
      feature,
      cellName,
      nucleusName,
      cellParts: editableParts(feature.geometry, cellName),
      nucleusParts: feature.nucleusGeometry
        ? editableParts(feature.nucleusGeometry, nucleusName)
        : null,
    }
  })
  // Some pipelines export nucleus-only segmentations with the cell polygon
  // copied into `nucleusGeometry`. Importing that copy would draw two
  // outlines on top of each other and list a "nucleus" that is the cell,
  // so only the cell is kept and the export writes the copy back. This is
  // decided for the whole file, not per feature: in a real cell + nucleus
  // segmentation, a nucleus whose expansion was blocked by its neighbours
  // has a cell outline identical to it, and it is still a nucleus.
  const nucleiCopyCells = parsed.some(({ nucleusParts }) => nucleusParts !== null) &&
    parsed.every(({ cellParts, nucleusParts }) =>
      nucleusParts === null || sameParts(cellParts, nucleusParts),
    )
  for (let index = 0; index < parsed.length; index++) {
    const { feature, cellName, nucleusName, cellParts, nucleusParts } = parsed[index]
    const sourceFeatureId = feature.id == null ? undefined : String(feature.id)
    const nucleusIsCell = nucleusParts !== null && nucleiCopyCells
    filledHoles += holeCount(feature.geometry)
    cellParts.forEach((points, part) => items.push({
      points,
      tool: 'polygon',
      options: {
        id: `${IMPORTED_SEGMENTATION_PREFIX}${sourceKey}:cell:${index}:part${part}`,
        name: cellParts.length === 1 ? cellName : `${cellName} - part ${part + 1}`,
        collectionId: cellCollectionId,
        color: CELL_COLOR,
        sourceProperties: {
          ...feature.properties,
          sourceFeatureId,
          [NUCLEUS_IS_CELL]: nucleusIsCell || undefined,
        },
      },
    }))
    if (!nucleusParts || nucleusIsCell) continue
    filledHoles += holeCount(feature.nucleusGeometry)
    const nucleusProperties: SegmentationProperties = {
      objectType: 'nucleus',
      classification: feature.properties?.classification,
      sourceFeatureId,
    }
    nucleusParts.forEach((points, part) => items.push({
      points,
      tool: 'polygon',
      options: {
        id: `${IMPORTED_SEGMENTATION_PREFIX}${sourceKey}:nucleus:${index}:part${part}`,
        name: nucleusParts.length === 1
          ? nucleusName
          : `${nucleusName} - part ${part + 1}`,
        collectionId: nucleusCollectionId,
        color: NUCLEUS_COLOR,
        sourceProperties: nucleusProperties,
      },
    }))
  }
  return { items, filledHoles }
}

type ExportedPart = { part: number; annotation: ImageAnnotation }

function partsGeometry(parts: readonly ExportedPart[]): Polygon | MultiPolygon {
  const polygons = [...parts]
    .sort((left, right) => left.part - right.part)
    .map(({ annotation }) => {
      const ring = annotation.points.map(([x, y]) => [x, y])
      ring.push([...ring[0]])
      return [ring]
    })
  return polygons.length === 1
    ? { type: 'Polygon', coordinates: polygons[0] }
    : { type: 'MultiPolygon', coordinates: polygons }
}

// The source feature's own properties, without what the import added. Files
// saved by earlier versions exported each outline as a QuPath annotation, so
// re-importing one brings that wrapper back: unwrap it here too.
function sourceFeatureProperties(
  properties: SegmentationProperties | undefined,
): SegmentationProperties {
  const restored: SegmentationProperties = { ...properties }
  delete restored.sourceFeatureId
  delete restored[NUCLEUS_IS_CELL]
  if (restored.objectType === 'annotation') {
    restored.objectType = typeof restored.sourceObjectType === 'string'
      ? restored.sourceObjectType
      : 'cell'
    delete restored.sourceObjectType
    delete restored.name
    delete restored.annotationColor
    delete restored.annotationCollection
  }
  return restored
}

function segmentationFeature(
  cells: readonly ExportedPart[],
  nuclei: readonly ExportedPart[],
): SegmentationFeatureWithNucleus {
  // A nucleus whose cell was deleted stands in as its own outline.
  const outline = cells.length > 0 ? cells : nuclei
  const properties = outline[0].annotation.sourceProperties
  const sourceFeatureId = properties?.sourceFeatureId
  const geometry = partsGeometry(outline)
  const feature: SegmentationFeatureWithNucleus = {
    type: 'Feature',
    ...(typeof sourceFeatureId === 'string' ? { id: sourceFeatureId } : {}),
    properties: sourceFeatureProperties(properties),
    geometry,
  }
  if (nuclei.length > 0) {
    feature.nucleusGeometry = partsGeometry(nuclei)
  } else if (properties?.[NUCLEUS_IS_CELL]) {
    feature.nucleusGeometry = geometry
  }
  return feature
}

// Export features in the shape they were imported in. Imported cells and
// nuclei regroup into one feature per source object (the cell outline as
// `geometry`, the nucleus as `nucleusGeometry`, the original id and
// properties), so an edited segmentation saves as the segmentation file the
// pipeline wrote rather than as twice as many annotations. Everything else
// exports as QuPath annotations, ahead of the regrouped objects.
export function annotationExportFeatures(
  annotations: Iterable<ImageAnnotation>,
): Iterable<Feature> {
  return {
    *[Symbol.iterator]() {
      const objects = new Map<string, { cells: ExportedPart[]; nuclei: ExportedPart[] }>()
      for (const annotation of annotations) {
        const parts = importedSegmentationPart(annotation)
        if (!parts) {
          yield annotationToFeature(annotation)
          continue
        }
        const key = `${parts.sourceKey}:${parts.index}`
        let object = objects.get(key)
        if (!object) {
          object = { cells: [], nuclei: [] }
          objects.set(key, object)
        }
        const part = { part: parts.part, annotation }
        if (parts.kind === 'cell') object.cells.push(part)
        else object.nuclei.push(part)
      }
      for (const { cells, nuclei } of objects.values()) {
        yield segmentationFeature(cells, nuclei)
      }
    },
  }
}

export type ImportedRowFold = {
  // What the list shows: every cell, plus any nucleus whose cell is gone.
  rows: ImageAnnotation[]
  // A cell row's nucleus (its first part): drawn inside the row's icon and
  // measured under the cell in the details.
  nucleusOfRow: ReadonlyMap<string, ImageAnnotation>
  // Every folded nucleus part, to the cell row that stands for it, so a
  // nucleus selected on the slide highlights and scrolls to its cell.
  rowOf: ReadonlyMap<string, string>
}

// One list row per imported object rather than a cell row and a nucleus row
// each: a cell and its nucleus are one thing to the user, and deleting a cell
// already deletes its nucleus. Pairing uses the shared source feature index
// (importedSegmentationPairKey). A cell split into parts keeps a row per
// part, and its nucleus folds into the first one.
export function foldImportedRows(
  annotations: readonly ImageAnnotation[],
): ImportedRowFold {
  const cellRowByObject = new Map<string, string>()
  for (const annotation of annotations) {
    if (importedSegmentationKind(annotation.collectionId) !== 'cell') continue
    const key = importedSegmentationPairKey(annotation)
    if (key && !cellRowByObject.has(key)) cellRowByObject.set(key, annotation.id)
  }
  const rows: ImageAnnotation[] = []
  const nucleusOfRow = new Map<string, ImageAnnotation>()
  const rowOf = new Map<string, string>()
  for (const annotation of annotations) {
    if (importedSegmentationKind(annotation.collectionId) !== 'nucleus') {
      rows.push(annotation)
      continue
    }
    const key = importedSegmentationPairKey(annotation)
    const cellRowId = key ? cellRowByObject.get(key) : undefined
    if (!cellRowId) {
      rows.push(annotation)
      continue
    }
    rowOf.set(annotation.id, cellRowId)
    if (!nucleusOfRow.has(cellRowId)) nucleusOfRow.set(cellRowId, annotation)
  }
  return { rows, nucleusOfRow, rowOf }
}
