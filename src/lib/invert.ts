import { VivLayerExtension } from '@hms-dbmi/viv'

const invertColorModule = {
  name: 'invertColor',
  inject: {
    'fs:DECKGL_FILTER_COLOR': `
      vec3 sourceColor = clamp(color.rgb, vec3(0.0), vec3(1.0));
      float sourceIntensity = max(sourceColor.r, max(sourceColor.g, sourceColor.b));
      vec3 sourceHue = sourceIntensity > 0.00001
        ? sourceColor / sourceIntensity
        : vec3(1.0);
      color.rgb = (1.0 - sourceIntensity)
        * mix(vec3(1.0), sourceHue, sourceIntensity);
    `,
  },
}

// Run after Viv has contrast-adjusted and composited every visible channel.
// The composite intensity is inverted while a subdued signal hue is retained.
// Inverting channels individually makes every dark channel a bright plane.
export class InvertColorExtension extends VivLayerExtension {
  getVivShaderTemplates() {
    return { modules: [invertColorModule] }
  }
}
