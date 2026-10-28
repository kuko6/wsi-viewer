// Internal pan/zoom contract for orthographic view states as produced and
// consumed by this pane pool. The Viv boundary stays untyped (`object`, per
// repo convention) — these helpers only ever see view states our own
// controller wrote, so no runtime shape guards are needed here.
export type PanZoomViewState = {
  target: [number, number, number]
  zoom: number
}

export type MinimalViewportController = {
  applyViewState: (viewState: PanZoomViewState) => void
}

export type ViewStateDelta = {
  dx: number
  dy: number
  dz: number
}

export function cloneViewState(viewState: PanZoomViewState): PanZoomViewState {
  return { ...viewState, target: [...viewState.target] }
}

// Match copies position and zoom but leaves pane-local rotation untouched.
export function matchViewStatePositionAndZoom(
  viewState: PanZoomViewState,
  sourceViewState: PanZoomViewState,
): PanZoomViewState {
  return {
    ...viewState,
    target: [...sourceViewState.target],
    zoom: sourceViewState.zoom,
  }
}

export function viewStateDelta(
  previous: PanZoomViewState,
  next: PanZoomViewState,
): ViewStateDelta {
  return {
    dx: next.target[0] - previous.target[0],
    dy: next.target[1] - previous.target[1],
    dz: next.zoom - previous.zoom,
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
  viewState: PanZoomViewState,
  delta: ViewStateDelta,
): PanZoomViewState {
  return {
    ...viewState,
    target: [
      viewState.target[0] + delta.dx,
      viewState.target[1] + delta.dy,
      viewState.target[2],
    ],
    zoom: viewState.zoom + delta.dz,
  }
}
