// A loaded image. When a pane is mirrored, the `loader` reference is shared
// across panes so we don't pay the load cost or memory twice — and the
// shared-loader test is also what marks a pane as "(mirrored)" in the UI.
export type LoadedImage = {
  loader: any[]
  metadata: any
  fileName: string
  loadTime: number
}
