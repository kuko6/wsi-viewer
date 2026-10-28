// deck.gl 9.3 changed OrthographicView view states to carry per-axis
// `zoomX`/`zoomY` and to ignore the scalar `zoom` field whenever those are
// present. Our viewport/sync code (pane linking in App, delta sync in
// src/minimal/model/viewport.ts) speaks scalar zoom, so every view state
// crossing the deck boundary is normalized here: read the effective zoom
// back out and strip the per-axis fields so deck's controller re-derives
// them from our scalar on the way back in.
export function normalizeOrthoViewState<T extends object>(viewState: T): T {
  const candidate = viewState as {
    zoom?: number
    zoomX?: number
    zoomY?: number
  }
  if (candidate.zoomX === undefined && candidate.zoomY === undefined) {
    return viewState
  }
  // min() matches RotatableOrthographicView's commonZoom convention; for a
  // uniform zoom both axes are equal anyway.
  const zoom = Math.min(
    candidate.zoomX ?? candidate.zoom ?? 0,
    candidate.zoomY ?? candidate.zoom ?? 0,
  )
  const next = { ...(viewState as Record<string, unknown>) }
  delete next.zoomX
  delete next.zoomY
  next.zoom = zoom
  return next as unknown as T
}
