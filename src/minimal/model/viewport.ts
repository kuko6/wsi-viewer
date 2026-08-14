export type MinimalViewportController = {
  applyViewState: (viewState: object) => void
}

export type ViewStateDelta = {
  dx: number
  dy: number
  dz: number
}

function asRecord(viewState: object): Record<string, unknown> {
  return viewState as Record<string, unknown>
}

function targetOf(viewState: object): [number, number, number] {
  const target = asRecord(viewState).target
  if (!Array.isArray(target)) return [0, 0, 0]
  return [
    typeof target[0] === 'number' ? target[0] : 0,
    typeof target[1] === 'number' ? target[1] : 0,
    typeof target[2] === 'number' ? target[2] : 0,
  ]
}

function zoomOf(viewState: object): number {
  const zoom = asRecord(viewState).zoom
  return typeof zoom === 'number' ? zoom : 0
}

export function cloneViewState(viewState: object): object {
  const record = asRecord(viewState)
  return {
    ...record,
    ...(Array.isArray(record.target) ? { target: [...record.target] } : {}),
  }
}

export function matchViewStatePositionAndZoom(
  viewState: object,
  sourceViewState: object,
): object {
  return {
    ...asRecord(viewState),
    target: targetOf(sourceViewState),
    zoom: zoomOf(sourceViewState),
  }
}

export function viewStateDelta(
  previous: object,
  next: object,
): ViewStateDelta {
  const previousTarget = targetOf(previous)
  const nextTarget = targetOf(next)
  return {
    dx: nextTarget[0] - previousTarget[0],
    dy: nextTarget[1] - previousTarget[1],
    dz: zoomOf(next) - zoomOf(previous),
  }
}

export function isZeroViewStateDelta(delta: ViewStateDelta): boolean {
  const epsilon = 1e-9
  return (
    Math.abs(delta.dx) < epsilon &&
    Math.abs(delta.dy) < epsilon &&
    Math.abs(delta.dz) < epsilon
  )
}

export function applyViewStateDelta(
  viewState: object,
  delta: ViewStateDelta,
): object {
  const record = asRecord(viewState)
  const target = targetOf(viewState)
  return {
    ...record,
    target: [
      target[0] + delta.dx,
      target[1] + delta.dy,
      target[2],
    ],
    zoom: zoomOf(viewState) + delta.dz,
  }
}
