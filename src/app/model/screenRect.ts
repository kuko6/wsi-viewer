// A split's box in window (viewport) coordinates. Chrome that is portalled to
// <body> but belongs to one split (inspectors, the annotation toolbar) uses
// it to center on that split.
export type ScreenRect = {
  left: number
  top: number
  width: number
  height: number
}
