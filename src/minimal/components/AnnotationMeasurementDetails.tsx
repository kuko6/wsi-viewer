import { useEffect, useMemo, useState } from 'react'
import { IconX } from '@tabler/icons-react'
import {
  quantifyAnnotation,
  type AnnotationQuantificationResult,
} from '../../lib/annotationQuantification'
import { formatClassificationName } from '../../lib/geojson'
import type { ImageAnnotation } from '../../types'
import type { ImageSession } from '../model/imageSession'
import type { MinimalChannel } from '../useMinimalChannels'

type MeasurementRequest = Parameters<typeof quantifyAnnotation>[0]

// An en dash: the placeholder for a value still being measured.
const PLACEHOLDER = '–'

// Locale separators and tabular figures; unknown values keep their cell with
// a dash so the layout does not jump while measuring.
function formatNumber(value: number | undefined, maximumFractionDigits: number) {
  return value !== undefined && Number.isFinite(value)
    ? value.toLocaleString(undefined, { maximumFractionDigits })
    : PLACEHOLDER
}

function unit(value: number | undefined, suffix: string, digits: number) {
  const text = formatNumber(value, digits)
  return text === PLACEHOLDER ? text : `${text} ${suffix}`
}

// The selected annotation's measurements, as a card floating in the focused
// split's top-left corner (MinimalViewerChrome) rather than inside the
// Annotations inspector, where they took the list's room. Values are read
// from the session's raw pixels, never the pane's display-type wrapper.
export function AnnotationMeasurementDetails({
  annotation,
  color,
  session,
  channels,
  channelsVisible,
  pixelType,
  onClose,
}: {
  annotation: ImageAnnotation
  // The color it draws in on the slide.
  color: [number, number, number]
  session: ImageSession
  channels: MinimalChannel[]
  channelsVisible: boolean[]
  pixelType: string
  onClose: () => void
}) {
  const request = useMemo<MeasurementRequest>(() => {
    // Names stay indexed by source channel, even when only channels 2/5/etc.
    // are visible. Filtering the names would attach them to the wrong pixels.
    const channelNames: string[] = []
    for (const channel of channels) channelNames[channel.index] = channel.name
    return {
      loader: session.loader as MeasurementRequest['loader'],
      points: annotation.points,
      visibleChannels: channels
        .filter((channel) => channelsVisible[channel.index])
        .map((channel) => channel.index),
      channelNames,
      pixelType,
    }
  }, [annotation.points, session, channels, channelsVisible, pixelType])
  const [measurement, setMeasurement] = useState<{
    request: MeasurementRequest
    result?: AnnotationQuantificationResult
    error?: string
  } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    // Let selection/vertex dragging settle before reading source tiles.
    const timer = window.setTimeout(() => {
      void quantifyAnnotation({ ...request, signal: controller.signal })
        .then((result) => {
          if (!controller.signal.aborted) setMeasurement({ request, result })
        })
        .catch((error) => {
          if (!controller.signal.aborted) {
            setMeasurement({
              request,
              error: error instanceof Error ? error.message : 'Could not measure annotation',
            })
          }
        })
    }, 120)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [request])

  const current = measurement?.request === request ? measurement : null
  const result = current?.result
  const sourceLabel = annotation.sourceProperties?.measurements?.Label
    ?? annotation.sourceProperties?.sourceFeatureId
  const label = typeof sourceLabel === 'number' || typeof sourceLabel === 'string'
    ? String(sourceLabel)
    : null
  const geometry: Array<[string, string]> = [
    ['Area', unit(result?.geometry.area, 'px²', 1)],
    ['Perimeter', unit(result?.geometry.perimeter, 'px', 1)],
  ]
  // On a row of its own with labelled axes: "x, y" with thousands
  // separators read as four numbers.
  const centroid = result?.centroid
  const classification = annotation.sourceProperties?.classification?.name
  const subtitle = [
    classification ? formatClassificationName(classification) : null,
    label !== null && label !== annotation.name ? `Label ${label}` : null,
  ].filter(Boolean).join(' / ')
  const channelRows = request.visibleChannels.map((index) => {
    const stats = result?.channels.find((channel) => channel.channelIndex === index)
    return {
      index,
      name: request.channelNames[index] ?? `Channel ${index + 1}`,
      values: [stats?.min, stats?.max, stats?.mean, stats?.median],
    }
  })

  return (
    <section
      className="minimal-corner-card minimal-measurements"
      aria-label={`Measurements of ${annotation.name}`}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <header className="minimal-corner-card-head">
        <span
          className="minimal-corner-card-swatch"
          aria-hidden="true"
          style={{ background: `rgb(${color.join(' ')})` }}
        />
        <div className="title">
          <h2 title={annotation.name}>{annotation.name}</h2>
          {subtitle && <p title={subtitle}>{subtitle}</p>}
        </div>
        <button
          type="button"
          className="minimal-icon-button"
          aria-label="Close measurements"
          title="Close (opens again for the next selection)"
          onClick={onClose}
        >
          <IconX aria-hidden="true" size={14} stroke={1.6} />
        </button>
      </header>
      <div className="minimal-corner-card-body minimal-measurements-body">
        {current?.error && (
          <p className="minimal-caption error" role="alert">{current.error}</p>
        )}
        <dl className="minimal-measurements-grid" aria-busy={!result && !current?.error}>
          {geometry.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd title={value}>{value}</dd>
            </div>
          ))}
          <div className="wide">
            <dt>Centroid</dt>
            <dd>
              {centroid ? (
                <>
                  <span className="axis">x</span> {formatNumber(centroid.x, 0)}
                  <span className="axis">y</span> {formatNumber(centroid.y, 0)}
                </>
              ) : PLACEHOLDER}
            </dd>
          </div>
        </dl>
        {channelRows.length > 0 && (
          <table className="minimal-measurements-table">
            <thead>
              <tr>
                <th scope="col">Channel</th>
                <th scope="col">Min</th>
                <th scope="col">Max</th>
                <th scope="col">Mean</th>
                <th scope="col">Median</th>
              </tr>
            </thead>
            <tbody>
              {channelRows.map((row) => (
                <tr key={row.index}>
                  <th scope="row" title={row.name}>{row.name}</th>
                  {row.values.map((value, column) => (
                    <td key={column}>{formatNumber(value, column < 2 ? 0 : 1)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  )
}
