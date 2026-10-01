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
    ? sourceLabel
    : annotation.name
  const entries: Array<[string, number | string | undefined]> = [
    ['Label', label],
    ['Area', result?.geometry.pixelCount],
    ['Centroid Y', result?.centroid?.y],
    ['Centroid X', result?.centroid?.x],
  ]
  for (const index of request.visibleChannels) {
    const stats = result?.channels.find((channel) => channel.channelIndex === index)
    entries.push(
      [`Median ${request.channelNames[index]}`, stats?.median],
      [`Mean ${request.channelNames[index]}`, stats?.mean],
    )
  }
  const classification = annotation.sourceProperties?.classification?.name

  return (
    <section className="minimal-annotation-selection-details" aria-label={`${annotation.name} details`}>
      <strong>{annotation.name}</strong>
      {classification && <span>{formatClassificationName(classification)}</span>}
      {current?.error
        ? <span role="alert">{current.error}</span>
        : !result && <span role="status">Measuring…</span>}
      <dl>
        {entries.map(([name, value]) => (
          <div key={name}>
            <dt title={name}>{name}</dt>
            <dd title={value == null ? undefined : String(value)}>{typeof value === 'number'
              ? Number.isFinite(value) ? Number(value.toFixed(4)).toLocaleString() : '—'
              : value ?? '—'}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
