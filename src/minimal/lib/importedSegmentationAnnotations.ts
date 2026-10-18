import type { Geometry } from 'geojson'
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
// tell imported groups from Smart Click and hand-drawn ones. The file name
// shows in the group's display settings rather than in the list.
export function importedCollectionLabel(id: string): string | null {
  return importedCollectionFileName(id) === null ? null : 'Imported segmentation'
}

export function importedSegmentationPairKey(annotation: ImageAnnotation): string | null {
  const parts = importedCollectionParts(annotation.collectionId)
  if (!parts) return null
  const prefix = `${IMPORTED_SEGMENTATION_PREFIX}${parts.sourceKey}:${parts.kind}:`
  if (!annotation.id.startsWith(prefix)) return null
  const match = /^(\d+):part\d+$/.exec(annotation.id.slice(prefix.length))
  return match
    ? `${IMPORTED_SEGMENTATION_PREFIX}object:${parts.sourceKey}:${match[1]}`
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

function editableParts(geometry: Geometry | undefined, label: string): AnnotationPoint[][] {
  const polygons = geometry?.type === 'Polygon'
    ? [geometry.coordinates]
    : geometry?.type === 'MultiPolygon'
      ? geometry.coordinates
      : null
  if (!polygons?.length || polygons.some((polygon) => polygon.length !== 1)) {
    throw new Error(`${label} must contain polygons without holes to be editable`)
  }
  return polygons.map((polygon, index) =>
    editableRing(polygon[0], `${label} part ${index + 1}`),
  )
}

export function importedSegmentationItems(
  features: SegmentationFeature[],
  fileName: string,
): ImportItem[] {
  const items: ImportItem[] = []
  // Filenames are display labels: separate files often share "objects.geojson".
  // Persist this namespace in exported IDs so grouping and paired deletion
  // remain stable when the annotations are exported and imported again.
  const sourceKey = `${encodeURIComponent(fileName)}:${crypto.randomUUID()}`
  const cellCollectionId = `${IMPORTED_SEGMENTATION_PREFIX}cell:${sourceKey}`
  const nucleusCollectionId = `${IMPORTED_SEGMENTATION_PREFIX}nucleus:${sourceKey}`
  for (let index = 0; index < features.length; index++) {
    const feature = features[index] as SegmentationFeatureWithNucleus
    const sourceName = feature.properties?.name
    const cellName = typeof sourceName === 'string' && sourceName.trim()
      ? sourceName
      : `Cell ${index + 1}`
    const sourceFeatureId = feature.id == null ? undefined : String(feature.id)
    const cellParts = editableParts(feature.geometry, cellName)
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
          measurements: cellParts.length === 1
            ? feature.properties?.measurements
            : undefined,
        },
      },
    }))
    if (!feature.nucleusGeometry) continue
    const nucleusName = `Nucleus ${index + 1}`
    const nucleusProperties: SegmentationProperties = {
      objectType: 'nucleus',
      classification: feature.properties?.classification,
      sourceFeatureId,
    }
    const nucleusParts = editableParts(feature.nucleusGeometry, nucleusName)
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
  return items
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
