// Viv 0.21 hardcodes MAX_CHANNELS=10 in its WebGL shaders and throws if you
// pass more. Files with >10 channels (e.g. 18-channel multiplex) must be
// down-selected before being passed to the viewer.
export const MAX_VIV_CHANNELS = 10
