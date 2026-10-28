import type {
  Feature,
  FeatureCollection,
  Geometry,
  MultiPolygon,
  Polygon,
} from 'geojson'
import type {
  AnnotationPoint,
  ImageAnnotation,
  SegmentationProperties,
} from '../types'

const IMPORT_COLORS: [number, number, number][] = [
  [74, 222, 128],
  [96, 165, 250],
  [251, 191, 36],
  [248, 113, 113],
  [192, 132, 252],
]
const EXPORT_CHUNK_CHARACTER_LIMIT = 256 * 1024

function importedColor(value: unknown): [number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 3 ||
      !value.every((channel) => typeof channel === 'number' && Number.isFinite(channel) && channel >= 0 && channel <= 255)) {
    return null
  }
  return [value[0], value[1], value[2]]
}

function openRing(coordinates: number[][]): AnnotationPoint[] | null {
  const points: AnnotationPoint[] = []
  for (const coordinate of coordinates) {
    const x = coordinate[0]
    const y = coordinate[1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    points.push([x, y])
  }
  const first = points[0]
  const last = points[points.length - 1]
  if (
    first &&
    last &&
    first[0] === last[0] &&
    first[1] === last[1]
  ) {
    points.pop()
  }
  return points.length >= 3 ? points : null
}

// The editor represents one closed exterior ring per annotation. Polygon
// holes are not editable in the current model, so imports keep the exterior
// ring; MultiPolygons become one annotation per polygon.
export function annotationsFromGeoJson(
  features: Feature<Geometry, SegmentationProperties>[],
): ImageAnnotation[] {
  const imported: ImageAnnotation[] = []
  for (const feature of features) {
    const geometry = feature.geometry
    const rings =
      geometry.type === 'Polygon'
        ? [(geometry as Polygon).coordinates[0]]
        : geometry.type === 'MultiPolygon'
          ? (geometry as MultiPolygon).coordinates.map((polygon) => polygon[0])
          : []
    for (const ring of rings) {
      const points = openRing(ring)
      if (!points) continue
      const index = imported.length
      const sourceName = feature.properties?.name
      imported.push({
        id: String(feature.id ?? `imported-${index + 1}`),
        name:
          typeof sourceName === 'string' && sourceName.trim()
            ? sourceName
            : `Annotation ${index + 1}`,
        collectionId:
          typeof feature.properties?.annotationCollection === 'string'
            ? feature.properties.annotationCollection
            : undefined,
        tool: 'polygon',
        points,
        color: importedColor(feature.properties?.annotationColor) ??
          IMPORT_COLORS[index % IMPORT_COLORS.length],
        createdAt: Date.now(),
        quantification: { status: 'pending', visibleChannels: [] },
        smartSegmentation:
          feature.properties?.smartSegmentation &&
          typeof feature.properties.smartSegmentation === 'object'
            ? feature.properties.smartSegmentation as ImageAnnotation['smartSegmentation']
            : undefined,
        sourceProperties: feature.properties,
      })
    }
  }
  return imported
}

// We mirror QuPath's annotation GeoJSON: a FeatureCollection where each feature
// is `{ type, id, geometry, properties }`, the id is a UUID, and properties
// carry `objectType: 'annotation'`. QuPath represents every closed region as a
// Polygon whose exterior ring repeats its first vertex at the end — and all of
// our tools (freehand, rectangle, polygon, ellipse) produce closed regions — so
// a single closed Polygon covers all of them. Coordinates stay in image-pixel
// [x, y], the same space QuPath uses, so a round-trip lines up with the image.
export function annotationToFeature(annotation: ImageAnnotation): Feature<Polygon> {
  const ring = annotation.points.map((p) => [p[0], p[1]] as [number, number])
  if (ring.length > 0) {
    const first = ring[0]
    ring.push([first[0], first[1]])
  }

  // `objectType` and `name` are the standard QuPath property keys; we add
  // `measurements` (QuPath's object form of name→value) only once the region
  // has been quantified, so the export is self-contained without diverging from
  // the format QuPath itself writes.
  const properties: Record<string, unknown> = {
    ...annotation.sourceProperties,
    objectType: 'annotation',
    name: annotation.name,
    annotationColor: annotation.color,
  }
  if (annotation.sourceProperties?.objectType &&
      annotation.sourceProperties.objectType !== 'annotation') {
    properties.sourceObjectType = annotation.sourceProperties.objectType
  }
  if (annotation.collectionId) {
    properties.annotationCollection = annotation.collectionId
  }
  if (annotation.smartSegmentation) {
    properties.smartSegmentation = annotation.smartSegmentation
  }

  const quant = annotation.quantification
  if (quant.status === 'complete') {
    properties.measurementSource = 'raw-source-pixels'
    const measurements: Record<string, number> = {
      'Area px^2': quant.geometry.area,
      'Perimeter px': quant.geometry.perimeter,
      'Vertex count': quant.geometry.vertexCount,
      'Pixel count': quant.geometry.pixelCount,
    }
    for (const ch of quant.channels) {
      measurements[`${ch.channelName}: mean`] = ch.mean
      measurements[`${ch.channelName}: median`] = ch.median
      measurements[`${ch.channelName}: min`] = ch.min
      measurements[`${ch.channelName}: max`] = ch.max
    }
    properties.measurements = measurements
  }

  return {
    type: 'Feature',
    // The document owns annotation identity. Reusing it means repeated exports
    // can be diffed or round-tripped without every feature appearing new.
    id: annotation.id,
    geometry: { type: 'Polygon', coordinates: [ring] },
    properties,
  }
}

// Collapse every annotation in a pane into one FeatureCollection.
export function annotationsToGeoJson(
  annotations: ImageAnnotation[],
): FeatureCollection<Polygon> {
  return {
    type: 'FeatureCollection',
    features: annotations.map(annotationToFeature),
  }
}

// "<image>-annotations.geojson", stripping the (possibly doubled) image
// extension so the suggested name reads cleanly in the save dialog.
export function annotationExportFileName(imageName?: string): string {
  const base = (imageName ?? 'annotations')
    .replace(/\.ome\.tiff?$/i, '')
    .replace(/\.tiff?$/i, '')
    .replace(/\.ome\.zarr$/i, '')
    .replace(/\.(?:png|jpe?g|avs|bif|czi|dcm|mrxs|ndpi|scn|svs|svslide|vms|vmu)$/i, '')
  return `${base || 'annotations'}-annotations.geojson`
}

// Serialize the features and hand the blob to an anchor download. Electron
// has no path set on the download, so it falls back to a native Save As dialog
// pre-filled with `exportFileName`, no extra IPC round-trip to main needed.
export function downloadAnnotationsGeoJson(
  features: Feature[],
  imageName?: string,
): void {
  const collection: FeatureCollection = { type: 'FeatureCollection', features }
  const json = JSON.stringify(collection, null, 2)
  const blob = new Blob([json], { type: 'application/geo+json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = annotationExportFileName(imageName)
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoke on the next tick so the download has a chance to start first.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

// Electron uses a native Save As dialog so export feels like an optional,
// explicit action. The regular browser build keeps a download fallback.
// Callers turn annotations into features (`annotationToFeature`, or a format
// of their own such as regrouped segmentation objects).
export async function saveAnnotationsGeoJson(
  features: Iterable<Feature>,
  imageName?: string,
): Promise<boolean> {
  if (typeof window !== 'undefined' && window.ipcRenderer?.invoke) {
    const exportId = await window.ipcRenderer.invoke<string | null>(
      'annotations:stream-start',
      { defaultPath: annotationExportFileName(imageName) },
    )
    if (!exportId) return false

    let pending = ''
    let firstFeature = true
    const flush = async (force = false) => {
      while (
        pending.length >= EXPORT_CHUNK_CHARACTER_LIMIT ||
        (force && pending.length > 0)
      ) {
        const length = force
          ? Math.min(pending.length, EXPORT_CHUNK_CHARACTER_LIMIT)
          : EXPORT_CHUNK_CHARACTER_LIMIT
        const chunk = pending.slice(0, length)
        pending = pending.slice(length)
        await window.ipcRenderer.invoke(
          'annotations:stream-append',
          exportId,
          chunk,
        )
      }
    }

    try {
      for (const feature of features) {
        pending += `${firstFeature ? '' : ','}${JSON.stringify(feature)}`
        firstFeature = false
        await flush()
      }
      await flush(true)
      await window.ipcRenderer.invoke(
        'annotations:stream-finish',
        exportId,
      )
      return true
    } catch (error) {
      try {
        await window.ipcRenderer.invoke(
          'annotations:stream-abort',
          exportId,
        )
      } catch {
        // Preserve the original serialization/write failure.
      }
      throw error
    }
  }
  downloadAnnotationsGeoJson(Array.from(features), imageName)
  return true
}
