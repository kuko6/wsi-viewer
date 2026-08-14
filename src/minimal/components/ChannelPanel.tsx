import { useEffect, useRef, useState } from 'react'
import { IconX } from '@tabler/icons-react'
import { rgbToHex } from '../../lib/color'
import type { MinimalChannelControls } from '../useMinimalChannels'

function IntegerInput(props: {
  label: string
  value: number
  onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState(String(props.value))
  const editingRef = useRef(false)

  useEffect(() => {
    if (!editingRef.current) setDraft(String(props.value))
  }, [props.value])

  const commit = () => {
    if (!editingRef.current) return
    editingRef.current = false
    if (!/^\d+$/.test(draft)) {
      setDraft(String(props.value))
      return
    }
    const value = Number(draft)
    if (!Number.isSafeInteger(value)) {
      setDraft(String(props.value))
      return
    }
    props.onCommit(value)
  }

  return (
    <input
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      aria-label={props.label}
      value={draft}
      onFocus={() => {
        editingRef.current = true
      }}
      onChange={(event) => {
        const next = event.currentTarget.value
        if (/^\d*$/.test(next)) setDraft(next)
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          editingRef.current = false
          setDraft(String(props.value))
          event.currentTarget.blur()
        }
      }}
    />
  )
}

export function ChannelPanel({
  controls,
  onClose,
}: {
  controls: MinimalChannelControls
  onClose: () => void
}) {
  return (
    <aside className="minimal-channel-panel">
      <div className="minimal-channel-heading">
        <div>
          <h2 id="minimal-channel-tools-title">Channels</h2>
          <p>
            {controls.channels.length} available · {controls.loadedCount} loaded
          </p>
        </div>
        <button
          type="button"
          className="minimal-tool-close"
          aria-label="Close channel controls"
          onClick={onClose}
        >
          <IconX aria-hidden="true" size={18} stroke={1.6} />
        </button>
      </div>
      <div className="minimal-channel-list">
        {controls.channels.map((channel) => {
          const visible = controls.channelsVisible[channel.index] ?? false
          const enabled = controls.canEnable(channel.index)
          const contrast = controls.contrastLimits[channel.index] ?? [0, 1]
          const color = controls.colors[channel.index] ?? [255, 255, 255]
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
                  <IntegerInput
                    label={`${channel.name} low contrast`}
                    value={contrast[0]}
                    onCommit={(value) =>
                      controls.setChannelContrast(
                        channel.index,
                        'low',
                        value,
                      )
                    }
                  />
                </label>
                <label>
                  High
                  <IntegerInput
                    label={`${channel.name} high contrast`}
                    value={contrast[1]}
                    onCommit={(value) =>
                      controls.setChannelContrast(
                        channel.index,
                        'high',
                        value,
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
