import { useEffect, useMemo, useState } from 'react'
import {
  quantifyAnnotation,
  type AnnotationQuantificationResult,
} from '../../lib/annotationQuantification'
import { formatClassificationName } from '../../lib/geojson'
import type { ImageAnnotation } from '../../types'
import type { ImageSession } from '../model/imageSession'
import type { MinimalChannel } from '../useMinimalChannels'

type MeasurementRequest = Parameters<typeof quantifyAnnotation>[0]

const PLACEHOLDER = '—'

// Locale separators and tabular figures; unknown values keep their row with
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

export function AnnotationMeasurementDetails({
  annotation,
  session,
  channels,
  channelsVisible,
  pixelType,
}: {
  annotation: ImageAnnotation
  session: ImageSession
  channels: MinimalChannel[]
  channelsVisible: boolean[]
  pixelType: string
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
    ...(label !== null && label !== annotation.name
      ? [['Label', label] as [string, string]]
      : []),
    ['Area', unit(result?.geometry.area, 'px²', 1)],
    ['Perimeter', unit(result?.geometry.perimeter, 'px', 1)],
    ['Pixels', formatNumber(result?.geometry.pixelCount, 0)],
    [
      'Centroid',
      result?.centroid
        ? `${formatNumber(result.centroid.x, 1)}, ${formatNumber(result.centroid.y, 1)}`
        : PLACEHOLDER,
    ],
  ]
  const classification = annotation.sourceProperties?.classification?.name

  return (
    <section
      className="minimal-tool-section minimal-annotation-selection-details"
      aria-label={`${annotation.name} details`}
    >
      <h3 className="minimal-h3" title={annotation.name}>{annotation.name}</h3>
      {classification && (
        <p className="minimal-caption">{formatClassificationName(classification)}</p>
      )}
      {current?.error
        ? <p className="minimal-caption error" role="alert">{current.error}</p>
        : !result && <p className="minimal-caption" role="status">Measuring…</p>}
      <dl className="minimal-kv compact">
        {geometry.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd title={value}>{value}</dd>
          </div>
        ))}
      </dl>
      {request.visibleChannels.length > 0 && (
        <>
          <h3 className="minimal-h3 spaced">Channel statistics</h3>
          {request.visibleChannels.map((index) => {
            const stats = result?.channels.find(
              (channel) => channel.channelIndex === index,
            )
            return (
              <div key={index} className="minimal-channel-stats">
                <p className="minimal-caption" title={request.channelNames[index]}>
                  {request.channelNames[index]}
                </p>
                <div className="minimal-stats">
                  {([
                    ['Min', stats?.min],
                    ['Max', stats?.max],
                    ['Mean', stats?.mean],
                    ['Median', stats?.median],
                  ] as const).map(([name, value]) => (
                    <div key={name}>
                      <span>{name}</span>
                      <strong>{formatNumber(value, 2)}</strong>
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </>
      )}
    </section>
  )
}
