import type { AnnotationPoint } from '../../types'

const FREEHAND_MIN_VERTEX_COUNT = 3
const FREEHAND_MAX_VERTEX_COUNT = 160
const FREEHAND_SIMPLIFY_TOLERANCE = 2
const FREEHAND_SIMPLIFICATION_INPUT_LIMIT = 4096
const MIN_POLYGON_AREA_PX = 1

// Keep the path order while bounding work before and after simplification.
// Uniform decimation is the final guarantee that even a very large-coordinate
// stroke cannot exceed Viv/deck's small editable-annotation budget.
function capVertexCount(
  points: AnnotationPoint[],
  maximum: number,
): AnnotationPoint[] {
  if (points.length <= maximum) {
    return points.map((point) => [point[0], point[1]])
  }
  return Array.from({ length: maximum }, (_, index) => {
    const point = points[
      maximum === 1
        ? 0
        : Math.round((index * (points.length - 1)) / (maximum - 1))
    ]
    return [point[0], point[1]] as AnnotationPoint
  })
}

function cleanAnnotationPoints(
  points: AnnotationPoint[],
): AnnotationPoint[] | null {
  // Do not silently repair a malformed polygon by dropping non-finite
  // vertices: that can connect unrelated parts of the stroke into a region.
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

function squaredDistanceToSegment(
  point: AnnotationPoint,
  start: AnnotationPoint,
  end: AnnotationPoint,
): number {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  if (dx === 0 && dy === 0) {
    return (point[0] - start[0]) ** 2 + (point[1] - start[1]) ** 2
  }
  const t = Math.max(
    0,
    Math.min(
      1,
      ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) /
        (dx * dx + dy * dy),
    ),
  )
  const projectionX = start[0] + t * dx
  const projectionY = start[1] + t * dy
  return (point[0] - projectionX) ** 2 + (point[1] - projectionY) ** 2
}

// Iterative Ramer-Douglas-Peucker avoids recursive array slicing and call-stack
// growth when a long freehand gesture produces thousands of pointer samples.
function simplifyAnnotationPoints(
  points: AnnotationPoint[],
  tolerance: number,
): AnnotationPoint[] {
  if (points.length <= 2) return capVertexCount(points, points.length)
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const stack: Array<[number, number]> = [[0, points.length - 1]]
  const threshold = tolerance * tolerance
  while (stack.length > 0) {
    const [startIndex, endIndex] = stack.pop()!
    let maxDistance = threshold
    let maxIndex = -1
    for (let index = startIndex + 1; index < endIndex; index++) {
      const distance = squaredDistanceToSegment(
        points[index],
        points[startIndex],
        points[endIndex],
      )
      if (distance > maxDistance) {
        maxDistance = distance
        maxIndex = index
      }
    }
    if (maxIndex < 0) continue
    keep[maxIndex] = 1
    stack.push([startIndex, maxIndex], [maxIndex, endIndex])
  }
  return points.filter((_, index) => keep[index] === 1)
}

function polygonArea(points: AnnotationPoint[]): number {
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

function isUsablePolygon(points: AnnotationPoint[]): boolean {
  if (points.length < FREEHAND_MIN_VERTEX_COUNT) return false
  const area = polygonArea(points)
  return Number.isFinite(area) && area >= MIN_POLYGON_AREA_PX
}

export function prepareFreehandPoints(
  points: AnnotationPoint[],
): AnnotationPoint[] | null {
  const cleaned = cleanAnnotationPoints(points)
  if (!cleaned || !isUsablePolygon(cleaned)) return null
  const boundedInput = capVertexCount(
    cleaned,
    FREEHAND_SIMPLIFICATION_INPUT_LIMIT,
  )
  const simplified = simplifyAnnotationPoints(
    boundedInput,
    FREEHAND_SIMPLIFY_TOLERANCE,
  )
  const bounded = capVertexCount(
    simplified.length >= FREEHAND_MIN_VERTEX_COUNT
      ? simplified
      : boundedInput,
    FREEHAND_MAX_VERTEX_COUNT,
  )
  if (isUsablePolygon(bounded)) return bounded

  // A simplification can occasionally collapse a very thin but valid loop.
  // Prefer a bounded sampling of the original stroke before rejecting it.
  const fallback = capVertexCount(cleaned, FREEHAND_MAX_VERTEX_COUNT)
  return isUsablePolygon(fallback) ? fallback : null
}
