import type { AnnotationPoint } from '../../types'

const MIN_ANNOTATION_AREA_PX = 1
export const ELLIPSE_VERTEX_COUNT = 48

export function polygonArea(points: AnnotationPoint[]): number {
  if (points.length < 3) return 0
  const [originX, originY] = points[0]
  let twiceArea = 0
  for (let index = 0; index < points.length; index++) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    twiceArea +=
      (current[0] - originX) * (next[1] - originY) -
      (next[0] - originX) * (current[1] - originY)
  }
  return Math.abs(twiceArea) / 2
}

// Shared stroke/polygon cleanup: reject non-finite vertices outright (silently
// dropping them could connect unrelated parts of a stroke into a region),
// collapse repeats closer than 0.5px, and drop an explicit closing vertex.
export function cleanClosedPolygonPoints(
  points: AnnotationPoint[],
): AnnotationPoint[] | null {
  if (
    points.some(
      (point) => !Number.isFinite(point[0]) || !Number.isFinite(point[1]),
    )
  ) {
    return null
  }
  const cleaned: AnnotationPoint[] = []
  for (const point of points) {
    const previous = cleaned[cleaned.length - 1]
    if (
      previous &&
      Math.hypot(point[0] - previous[0], point[1] - previous[1]) < 0.5
    ) {
      continue
    }
    cleaned.push([point[0], point[1]])
  }
  const first = cleaned[0]
  const last = cleaned[cleaned.length - 1]
  if (
    first &&
    last &&
    cleaned.length > 1 &&
    Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.5
  ) {
    cleaned.pop()
  }
  return cleaned
}

export function preparePolygonPoints(
  points: AnnotationPoint[],
): AnnotationPoint[] | null {
  const cleaned = cleanClosedPolygonPoints(points)
  return cleaned !== null && cleaned.length >= 3 &&
    polygonArea(cleaned) >= MIN_ANNOTATION_AREA_PX
    ? cleaned
    : null
}

function constrainedEnd(
  start: AnnotationPoint,
  end: AnnotationPoint,
  constrained: boolean,
): AnnotationPoint {
  if (!constrained) return end
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  const side = Math.max(Math.abs(dx), Math.abs(dy))
  return [
    start[0] + Math.sign(dx || 1) * side,
    start[1] + Math.sign(dy || 1) * side,
  ]
}

export function makeRectanglePoints(
  start: AnnotationPoint,
  end: AnnotationPoint,
  constrainSquare = false,
): AnnotationPoint[] {
  const [endX, endY] = constrainedEnd(start, end, constrainSquare)
  if (Math.abs(endX - start[0]) < 0.5 || Math.abs(endY - start[1]) < 0.5) {
    return []
  }
  const minX = Math.min(start[0], endX)
  const maxX = Math.max(start[0], endX)
  const minY = Math.min(start[1], endY)
  const maxY = Math.max(start[1], endY)
  return [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
  ]
}

export function makeEllipsePoints(
  start: AnnotationPoint,
  end: AnnotationPoint,
  constrainCircle = false,
): AnnotationPoint[] {
  const [endX, endY] = constrainedEnd(start, end, constrainCircle)
  const centerX = (start[0] + endX) / 2
  const centerY = (start[1] + endY) / 2
  const radiusX = Math.abs(endX - start[0]) / 2
  const radiusY = Math.abs(endY - start[1]) / 2
  if (radiusX < 0.25 || radiusY < 0.25) return []
  return Array.from({ length: ELLIPSE_VERTEX_COUNT }, (_, index) => {
    const angle = (index / ELLIPSE_VERTEX_COUNT) * Math.PI * 2
    return [
      centerX + Math.cos(angle) * radiusX,
      centerY + Math.sin(angle) * radiusY,
    ] as AnnotationPoint
  })
}
