import { ColorPaletteExtension } from '@hms-dbmi/viv'
import type { Layer, UpdateParameters } from 'deck.gl'

type ChannelLayerProps = {
  selections?: readonly unknown[]
  channelData?: { data?: readonly unknown[] }
}

// Viv 0.22 keeps old tile/raster data during a selection reload, but fills
// missing texture bindings with channel0. Do not color that placeholder as a
// newly added channel. This runs after XRLayer's texture/model update and only
// changes palette uniforms; the normal palette restores them when data arrives.
export class ReadyColorPaletteExtension extends ColorPaletteExtension {
  static extensionName = 'ReadyColorPaletteExtension'

  updateState(
    this: Layer<ChannelLayerProps>,
    params: UpdateParameters<Layer<ChannelLayerProps>>,
  ) {
    ColorPaletteExtension.prototype.updateState.call(this, params)

    const { channelData, selections } = this.props
    if (!channelData) return // Composite layers have no channel textures.
    const available = channelData.data?.length ?? 0
    const requested = selections?.length ?? 0
    if (available >= requested) return

    const colors: Record<string, [number, number, number]> = {}
    for (let index = available; index < requested; index++) {
      colors[`color${index}`] = [0, 0, 0]
    }
    for (const model of this.getModels()) {
      model.shaderInputs.setProps({ colorPaletteModule: colors })
    }
  }
}
