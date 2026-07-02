import {
  OrthographicView,
  OrthographicViewport,
  Viewport,
} from 'deck.gl'
import { clamp, Matrix4 } from '@math.gl/core'

const DEGREES_TO_RADIANS = Math.PI / 180
const BASE_VIEW_MATRIX = new Matrix4().lookAt({ eye: [0, 0, 1] })

type RotatableOrthographicViewportOptions =
  ConstructorParameters<typeof OrthographicViewport>[0] & {
    rotationOrbit?: number
  }

function projectionMatrix({
  width,
  height,
  near,
  far,
  padding,
}: {
  width: number
  height: number
  near: number
  far: number
  padding: RotatableOrthographicViewportOptions['padding']
}) {
  let left = -width / 2
  let right = width / 2
  let bottom = -height / 2
  let top = height / 2
  if (padding) {
    const {
      left: paddingLeft = 0,
      right: paddingRight = 0,
      top: paddingTop = 0,
      bottom: paddingBottom = 0,
    } = padding
    const offsetX =
      clamp((paddingLeft + width - paddingRight) / 2, 0, width) - width / 2
    const offsetY =
      clamp((paddingTop + height - paddingBottom) / 2, 0, height) - height / 2
    left -= offsetX
    right -= offsetX
    bottom += offsetY
    top += offsetY
  }
  return new Matrix4().ortho({ left, right, bottom, top, near, far })
}

// deck.gl's OrthographicViewport deliberately ignores rotation. This mirrors
// its projection and pan behavior but rotates the camera matrix around the
// current target, so image layers, overlays, picking, and coordinate
// unprojection all continue to share one image-pixel coordinate system.
class RotatableOrthographicViewport extends Viewport {
  static displayName = 'RotatableOrthographicViewport'

  target: [number, number, number] | [number, number]
  zoomX: number
  zoomY: number
  flipY: boolean
  rotationOrbit: number

  constructor(props: RotatableOrthographicViewportOptions) {
    const {
      width = 1,
      height = 1,
      near = 0.1,
      far = 1000,
      zoom = 0,
      target = [0, 0, 0],
      padding = null,
      flipY = true,
      rotationOrbit = 0,
    } = props
    const zoomX = props.zoomX ?? (Array.isArray(zoom) ? zoom[0] : zoom)
    const zoomY = props.zoomY ?? (Array.isArray(zoom) ? zoom[1] : zoom)
    const commonZoom = Math.min(zoomX, zoomY)
    const commonScale = Math.pow(2, commonZoom)

    let distanceScales
    if (zoomX !== zoomY) {
      const scaleX = Math.pow(2, zoomX)
      const scaleY = Math.pow(2, zoomY)
      distanceScales = {
        unitsPerMeter: [
          scaleX / commonScale,
          scaleY / commonScale,
          1,
        ],
        metersPerUnit: [
          commonScale / scaleX,
          commonScale / scaleY,
          1,
        ],
      }
    }

    super({
      ...props,
      longitude: undefined,
      position: target,
      // `rotationOrbit` follows the deck.gl camera convention used by its
      // controller: positive values rotate the image clockwise on screen.
      viewMatrix: BASE_VIEW_MATRIX.clone()
        .rotateZ(-rotationOrbit * DEGREES_TO_RADIANS)
        .scale([
          commonScale,
          commonScale * (flipY ? -1 : 1),
          commonScale,
        ]),
      projectionMatrix: projectionMatrix({
        width,
        height,
        padding,
        near,
        far,
      }),
      zoom: commonZoom,
      distanceScales,
    })

    this.target = target
    this.zoomX = zoomX
    this.zoomY = zoomY
    this.flipY = flipY
    this.rotationOrbit = rotationOrbit
  }

  projectFlat([x, y]: number[]): [number, number] {
    const { unitsPerMeter } = this.distanceScales
    return [x * unitsPerMeter[0], y * unitsPerMeter[1]]
  }

  unprojectFlat([x, y]: number[]): [number, number] {
    const { metersPerUnit } = this.distanceScales
    return [x * metersPerUnit[0], y * metersPerUnit[1]]
  }

  panByPosition(
    coordinates: number[],
    pixel: number[],
  ): RotatableOrthographicViewportOptions {
    const projected = this.project(coordinates)
    const targetZ = this.target[2] ?? 0
    return {
      target: this.unproject(
        [
          this.width / 2 + projected[0] - pixel[0],
          this.height / 2 + projected[1] - pixel[1],
        ],
        { targetZ },
      ) as [number, number, number],
    }
  }
}

export class RotatableOrthographicView extends OrthographicView {
  getViewportType(): typeof OrthographicViewport {
    // OrthographicView owns the correct pan/zoom controller. Only the viewport
    // math changes, so cast the compatible constructor at this narrow seam.
    return RotatableOrthographicViewport as unknown as typeof OrthographicViewport
  }
}
