// A loaded image. When a pane is mirrored, the `loader` reference is shared
// across panes so we don't pay the load cost or memory twice.
export type LoadedImage = {
  loader: any[]
  metadata: any
  fileName: string
  loadTime: number
}

export type OtherPaneInfo = {
  label: string
  image: LoadedImage
}
