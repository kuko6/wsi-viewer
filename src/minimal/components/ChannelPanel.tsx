import { useEffect, useRef, useState } from 'react'
import { rgbToHex } from '../../lib/color'
import type {
  MinimalChannelControls,
  MinimalDisplayType,
} from '../useMinimalChannels'
import { ChannelHistogram } from './ChannelHistogram'

const DISPLAY_TYPE_LABELS = {
  uint8: '8-bit',
  uint16: '16-bit',
  float32: '32-bit (float)',
} as const

function sourceDisplayType(
  sourcePixelType: string,
): Exclude<MinimalDisplayType, 'source'> | null {
  if (sourcePixelType === 'uint8') return 'uint8'
  if (sourcePixelType === 'uint16') return 'uint16'
  if (sourcePixelType === 'float' || sourcePixelType === 'float32') {
    return 'float32'
  }
  return null
}

function formatNumericValue(value: number): string {
  if (Number.isInteger(value)) return String(value)
  return String(Number(value.toPrecision(6)))
}

function NumericInput(props: {
  label: string
  value: number
  onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState(formatNumericValue(props.value))
  const editingRef = useRef(false)

  useEffect(() => {
    if (!editingRef.current) setDraft(formatNumericValue(props.value))
  }, [props.value])

  const commit = () => {
    if (!editingRef.current) return
    editingRef.current = false
    if (!/^\d+(?:\.\d+)?$/.test(draft)) {
      setDraft(formatNumericValue(props.value))
      return
    }
    const value = Number(draft)
    if (!Number.isFinite(value) || value < 0) {
      setDraft(formatNumericValue(props.value))
      return
    }
    props.onCommit(value)
  }

  return (
    <input
      type="text"
      inputMode="decimal"
      pattern="[0-9]+([.][0-9]+)?"
      aria-label={props.label}
      value={draft}
      onFocus={() => {
        editingRef.current = true
      }}
      onChange={(event) => {
        const next = event.currentTarget.value
        if (/^\d*(?:\.\d*)?$/.test(next)) setDraft(next)
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          editingRef.current = false
          setDraft(formatNumericValue(props.value))
          event.currentTarget.blur()
        }
      }}
    />
  )
}

export function ChannelPanel({
  controls,
  fileName,
}: {
  controls: MinimalChannelControls
  fileName: string | null
}) {
  const [selectedChannelIndex, setSelectedChannelIndex] = useState<
    number | null
  >(null)
  const selectedChannel = controls.channels.find(
    (channel) => channel.index === selectedChannelIndex,
  )

  useEffect(() => {
    if (selectedChannelIndex !== null && !selectedChannel) {
      setSelectedChannelIndex(controls.channels[0]?.index ?? null)
    }
  }, [controls.channels, selectedChannel, selectedChannelIndex])

  const selectedContrast = selectedChannel
    ? (controls.contrastLimits[selectedChannel.index] ?? [0, 1])
    : null
  const selectedColor = selectedChannel
    ? (controls.colors[selectedChannel.index] ?? [255, 255, 255])
    : null
  const sourceType = sourceDisplayType(controls.sourcePixelType)

  return (
    <aside className="minimal-channel-panel">
      <div className="minimal-channel-heading">
        <div>
          <h2 id="minimal-channel-tools-title">Channels</h2>
          <p>{fileName ?? "Image"}</p>
          <p>
            {controls.channels.length} available · {controls.loadedCount} loaded
          </p>
          <label className="minimal-display-type">
            <span>
              Display type
              <small>
                View only · source stays {controls.sourcePixelType}
              </small>
            </span>
            <select
              aria-label="Display pixel type"
              value={controls.displayType}
              onChange={(event) =>
                controls.setDisplayType(
                  event.currentTarget.value as MinimalDisplayType,
                )
              }
            >
              <option value="source">
                {sourceType
                  ? `${DISPLAY_TYPE_LABELS[sourceType]} (source)`
                  : `Original (${controls.sourcePixelType})`}
              </option>
              {(
                ['uint8', 'uint16', 'float32'] as const
              ).map((type) =>
                type === sourceType ? null : (
                  <option value={type} key={type}>
                    {DISPLAY_TYPE_LABELS[type]}
                  </option>
                ),
              )}
            </select>
          </label>
        </div>
      </div>
      {selectedChannel && selectedContrast && selectedColor && (
        <section className="minimal-contrast-editor">
          <header>
            <div>
              <span
                className="minimal-contrast-swatch"
                style={{ backgroundColor: rgbToHex(selectedColor) }}
              />
              <span title={selectedChannel.name}>{selectedChannel.name}</span>
            </div>
            <button
              type="button"
              aria-label="Close contrast editor"
              title="Close contrast editor"
              onClick={() => setSelectedChannelIndex(null)}
            >
              ×
            </button>
          </header>
          <ChannelHistogram
            histogram={controls.histograms?.[selectedChannel.index]}
            color={selectedColor}
            contrast={selectedContrast}
            height={86}
            onContrastChange={(edge, value) =>
              controls.setChannelContrast(selectedChannel.index, edge, value)
            }
          />
          <div className="minimal-contrast-row">
            <label>
              Low
              <NumericInput
                label={`${selectedChannel.name} low contrast`}
                value={selectedContrast[0]}
                onCommit={(value) =>
                  controls.setChannelContrast(
                    selectedChannel.index,
                    'low',
                    value,
                  )
                }
              />
            </label>
            <label>
              High
              <NumericInput
                label={`${selectedChannel.name} high contrast`}
                value={selectedContrast[1]}
                onCommit={(value) =>
                  controls.setChannelContrast(
                    selectedChannel.index,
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
                controls.resetChannelContrast(selectedChannel.index)
              }
            >
              Auto
            </button>
          </div>
          <p>Drag either white marker to adjust the display range.</p>
        </section>
      )}
      <div className="minimal-channel-list">
        {controls.channels.map((channel) => {
          const visible = controls.channelsVisible[channel.index] ?? false
          const enabled = controls.canEnable(channel.index)
          const contrast = controls.contrastLimits[channel.index] ?? [0, 1]
          const color = controls.colors[channel.index] ?? [255, 255, 255]
          return (
            <section
              className={`minimal-channel-row${visible ? ' visible' : ''}${
                selectedChannelIndex === channel.index ? ' editing' : ''
              }`}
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
              <button
                type="button"
                className="minimal-channel-contrast-button"
                aria-pressed={selectedChannelIndex === channel.index}
                title={`Adjust contrast (${contrast[0].toLocaleString()}–${contrast[1].toLocaleString()})`}
                onClick={() => {
                  controls.requestChannelAnalysis(channel.index)
                  setSelectedChannelIndex(channel.index)
                }}
              >
                <span>Contrast</span>
                <span>
                  {contrast[0].toLocaleString()}–{contrast[1].toLocaleString()}
                </span>
              </button>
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
