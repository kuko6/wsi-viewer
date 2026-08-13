import { rgbToHex } from '../../lib/color'
import type { MinimalChannelControls } from '../useMinimalChannels'

export function ChannelPanel({
  controls,
}: {
  controls: MinimalChannelControls
}) {
  return (
    <aside className="minimal-channel-panel">
      <div className="minimal-channel-heading">
        <div>
          <h2>Channels</h2>
          <p>
            {controls.channels.length} available · {controls.loadedCount} loaded
          </p>
        </div>
      </div>
      <div className="minimal-channel-list">
        {controls.channels.map((channel) => {
          const visible = controls.channelsVisible[channel.index] ?? false
          const enabled = controls.canEnable(channel.index)
          const contrast = controls.contrastLimits[channel.index] ?? [0, 1]
          const color = controls.colors[channel.index] ?? [255, 255, 255]
          const maximum =
            controls.channelDomainMax[channel.index] ?? controls.domainMax
          const step = maximum <= 1 ? 0.001 : 1
          return (
            <section
              className={`minimal-channel-row${visible ? ' visible' : ''}`}
              key={channel.index}
            >
              <label className="minimal-channel-toggle">
                <input
                  type="checkbox"
                  checked={visible}
                  disabled={!enabled}
                  onChange={() => controls.toggleChannel(channel.index)}
                />
                <span title={channel.name}>{channel.name}</span>
              </label>
              <input
                className="minimal-color-input"
                type="color"
                aria-label={`${channel.name} color`}
                value={rgbToHex(color)}
                onChange={(event) =>
                  controls.setChannelColor(channel.index, event.target.value)
                }
              />
              <div className="minimal-contrast-row">
                <label>
                  Low
                  <input
                    type="number"
                    min={0}
                    max={maximum}
                    step={step}
                    value={contrast[0]}
                    onChange={(event) =>
                      controls.setChannelContrast(
                        channel.index,
                        'low',
                        event.currentTarget.valueAsNumber,
                      )
                    }
                  />
                </label>
                <label>
                  High
                  <input
                    type="number"
                    min={0}
                    max={maximum}
                    step={step}
                    value={contrast[1]}
                    onChange={(event) =>
                      controls.setChannelContrast(
                        channel.index,
                        'high',
                        event.currentTarget.valueAsNumber,
                      )
                    }
                  />
                </label>
                <button
                  type="button"
                  className="minimal-reset-button"
                  onClick={() =>
                    controls.resetChannelContrast(channel.index)
                  }
                >
                  Reset
                </button>
              </div>
              {!enabled && (
                <p className="minimal-channel-warning">
                  Hide one of the 10 visible channels to load this one.
                </p>
              )}
            </section>
          )
        })}
      </div>
    </aside>
  )
}
