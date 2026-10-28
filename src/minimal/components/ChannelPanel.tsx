import { useEffect, useMemo, useRef, useState } from 'react'
import { IconSearch } from '@tabler/icons-react'
import { MAX_VIV_CHANNELS } from '../../constants'
import { rgbToHex } from '../../lib/color'
import type { MinimalChannelControls } from '../useMinimalChannels'
import { ChannelHistogram } from './ChannelHistogram'
import { Checkbox } from './Checkbox'

// Files with more channels than this get a "Find a channel" field.
const CHANNEL_SEARCH_THRESHOLD = 8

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
      className="minimal-input"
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
  const [query, setQuery] = useState('')
  // Clicking the edited channel again folds the editor away; picking any
  // channel opens it again.
  const [editorOpen, setEditorOpen] = useState(true)
  // Kept while switching channels: it is how someone likes to read the plot.
  const [logScale, setLogScale] = useState(false)
  // The editor always shows one channel (design system ChannelInspector):
  // the one picked in the list, else the first visible one, else the first.
  const selectedChannel =
    controls.channels.find((channel) => channel.index === selectedChannelIndex) ??
    controls.channels.find((channel) => controls.channelsVisible[channel.index]) ??
    controls.channels[0]
  const selectedIndex = selectedChannel?.index ?? null
  const { requestChannelAnalysis } = controls

  // Hidden channels have no histogram until asked for; the editor asks for
  // whichever channel it shows.
  useEffect(() => {
    if (selectedIndex !== null) requestChannelAnalysis(selectedIndex)
  }, [requestChannelAnalysis, selectedIndex])

  const selectedContrast = selectedChannel
    ? (controls.contrastLimits[selectedChannel.index] ?? [0, 1])
    : null
  const selectedColor = selectedChannel
    ? (controls.colors[selectedChannel.index] ?? [255, 255, 255])
    : null
  const visibleCount = controls.channels.filter(
    (channel) => controls.channelsVisible[channel.index],
  ).length
  const shownChannels = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return needle
      ? controls.channels.filter((channel) =>
          channel.name.toLowerCase().includes(needle) ||
          String(channel.index + 1).padStart(2, '0').includes(needle))
      : controls.channels
  }, [controls.channels, query])
  const atChannelLimit = controls.channels.some(
    (channel) => !controls.canEnable(channel.index),
  )

  return (
    <aside className="minimal-tool-panel minimal-channel-panel">
      <header className="minimal-tool-heading">
        <h2 id="minimal-channel-tools-title">Channels</h2>
        <p className="file">{fileName ?? 'Image'}</p>
        <p className="sub">
          {controls.channels.length.toLocaleString()}{' '}
          {controls.channels.length === 1 ? 'channel' : 'channels'} /{' '}
          {visibleCount.toLocaleString()} visible
        </p>
      </header>
      {editorOpen && selectedChannel && selectedContrast && selectedColor && (
        <section
          className="minimal-tool-section minimal-contrast-editor"
          aria-label={`Display range of ${selectedChannel.name}`}
        >
          <header>
            <span
              className="minimal-swatch"
              style={{ backgroundColor: rgbToHex(selectedColor) }}
              aria-hidden="true"
            />
            <span className="name" title={selectedChannel.name}>
              {selectedChannel.name}
            </span>
            <span className="actions">
              <button
                type="button"
                className="minimal-link"
                aria-pressed={logScale}
                title={logScale
                  ? 'Show pixel counts on a linear scale'
                  : 'Show pixel counts on a log scale, so faint signal shows'}
                onClick={() => setLogScale((current) => !current)}
              >
                Log
              </button>
              <button
                type="button"
                className="minimal-link accent"
                title="Pick the display range from the image"
                onClick={() =>
                  controls.resetChannelContrast(selectedChannel.index)
                }
              >
                Auto
              </button>
              <button
                type="button"
                className="minimal-link"
                title="Show the full value range, from 0 to the pixel type's maximum"
                onClick={() =>
                  controls.setChannelContrastFullRange(selectedChannel.index)
                }
              >
                Reset
              </button>
            </span>
          </header>
          <ChannelHistogram
            histogram={controls.histograms?.[selectedChannel.index]}
            color={selectedColor}
            contrast={selectedContrast}
            log={logScale}
            onContrastChange={(edge, value) =>
              controls.setChannelContrast(selectedChannel.index, edge, value)
            }
          />
          <div className="fields">
            <label className="minimal-field">
              <span>Low</span>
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
            <label className="minimal-field">
              <span>High</span>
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
          </div>
          <span className="source">
            Drag a marker on the histogram, or type a value.
          </span>
        </section>
      )}
      {/* Outside the scrolling list, so it stays put while the list scrolls. */}
      {controls.channels.length > CHANNEL_SEARCH_THRESHOLD && (
        <div className="minimal-channel-search">
          <label className="minimal-search">
            <IconSearch aria-hidden="true" size={14} stroke={1.6} />
            <input
              type="search"
              placeholder="Find a channel…"
              aria-label="Find a channel"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || !query) return
                // First Escape clears the query; the next closes the inspector.
                event.preventDefault()
                event.stopPropagation()
                setQuery('')
              }}
            />
          </label>
        </div>
      )}
      <div className="minimal-tool-body minimal-channel-list">
        {atChannelLimit && (
          <p className="minimal-channel-warning">
            Hide one of the {MAX_VIV_CHANNELS} visible channels to show another.
          </p>
        )}
        <ul className="minimal-channel-rows">
          {shownChannels.map((channel) => {
            const visible = controls.channelsVisible[channel.index] ?? false
            const enabled = controls.canEnable(channel.index)
            const color = controls.colors[channel.index] ?? [255, 255, 255]
            const selected = editorOpen && channel.index === selectedIndex
            const number = String(channel.index + 1).padStart(2, '0')
            return (
              <li
                key={channel.index}
                className={[
                  'minimal-row',
                  'minimal-channel-row',
                  selected ? 'is-selected' : '',
                  visible ? '' : 'is-dim',
                ].filter(Boolean).join(' ')}
              >
                <Checkbox
                  checked={visible}
                  disabled={!enabled}
                  label={`Show ${channel.name}`}
                  title={enabled
                    ? undefined
                    : `Hide one of the ${MAX_VIV_CHANNELS} visible channels to show this one`}
                  onChange={() => controls.toggleChannel(channel.index)}
                />
                <span className="num" aria-hidden="true">{number}</span>
                <button
                  type="button"
                  className="name"
                  aria-pressed={selected}
                  title={selected
                    ? `${channel.name}: click again to hide its display range`
                    : `${channel.name}: adjust its display range above`}
                  onClick={() => {
                    if (selected) {
                      setEditorOpen(false)
                      return
                    }
                    setSelectedChannelIndex(channel.index)
                    setEditorOpen(true)
                  }}
                >
                  {channel.name}
                </button>
                <label
                  className="minimal-swatch"
                  title={`Color of ${channel.name}`}
                  style={{ backgroundColor: rgbToHex(color) }}
                >
                  <input
                    type="color"
                    aria-label={`${channel.name} color`}
                    value={rgbToHex(color)}
                    onChange={(event) =>
                      controls.setChannelColor(channel.index, event.target.value)
                    }
                  />
                </label>
              </li>
            )
          })}
          {shownChannels.length === 0 && (
            <li className="minimal-list-empty">No channels match</li>
          )}
        </ul>
      </div>
    </aside>
  )
}
