import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ChannelHistogram } from '../lib/histogram'
import type { MorphologyConfig } from '../lib/morphology'
import {
  computeAutomaticThreshold,
  THRESHOLD_METHODS,
  type ThresholdMethod,
} from '../lib/thresholding'
import { FloatingWindow } from './FloatingWindow'
import {
  HistogramPlot,
  HistogramScaleToggle,
} from './HistogramPlot'

const DEFAULT_WIDTH = 520
const DEFAULT_HEIGHT = 540
const MIN_WIDTH = 400
const MIN_HEIGHT = 480
const PREVIEW_DEBOUNCE_MS = 120
const HISTOGRAM_PADDING = { left: 42, right: 10, top: 12, bottom: 30 }

type Props = {
  channelNames: string[]
  visibleChannels: boolean[]
  histograms: (ChannelHistogram | null)[]
  channelColors: [number, number, number][]
  domainMax: number
  integerValues: boolean
  appliedCount: number
  preview: boolean
  onPreviewChange: (enabled: boolean) => void
  onChange: (cfg: MorphologyConfig | null) => void
  onSave: (cfg: MorphologyConfig) => void
  onReset: () => void
  onClose: () => void
}

export function ThresholdModal(props: Props) {
  const {
    channelNames,
    visibleChannels,
    histograms,
    channelColors,
    domainMax,
    integerValues,
    appliedCount,
    preview,
    onPreviewChange,
    onChange,
    onSave,
    onReset,
    onClose,
  } = props

  const firstVisible = visibleChannels.findIndex((visible) => visible)
  const defaultChannel = firstVisible >= 0 ? firstVisible : 0
  const defaultThreshold = integerValues
    ? Math.round(domainMax / 2)
    : domainMax / 2
  const [channel, setChannel] = useState(defaultChannel)
  const [method, setMethod] = useState<ThresholdMethod>('manual')
  const [threshold, setThreshold] = useState(defaultThreshold)
  const [logScale, setLogScale] = useState(false)

  const histogram = histograms[channel] ?? null
  const color = channelColors[channel] ?? [255, 255, 255]
  const normalizedThreshold = integerValues
    ? Math.round(threshold)
    : threshold
  const methodInfo = THRESHOLD_METHODS.find((item) => item.id === method)
  const histogramMarkers = useMemo(
    () => [{ id: 'threshold', value: normalizedThreshold }],
    [normalizedThreshold],
  )
  const histogramShades = useMemo(
    () => [
      {
        start: 0,
        end: normalizedThreshold,
        color: 'rgba(0, 0, 0, 0.35)',
      },
    ],
    [normalizedThreshold],
  )

  useEffect(() => {
    if (method === 'manual' || !histogram || histogram.total === 0) return
    const automatic = computeAutomaticThreshold(histogram, method)
    setThreshold(integerValues ? Math.round(automatic) : automatic)
  }, [method, histogram, integerValues])

  const buildConfig = useCallback(
    (): MorphologyConfig => ({
      channel,
      op: 'threshold',
      radius: 1,
      threshold: normalizedThreshold,
      domainMax,
    }),
    [channel, normalizedThreshold, domainMax],
  )

  useEffect(() => {
    const id = window.setTimeout(() => {
      onChange(preview ? buildConfig() : null)
    }, PREVIEW_DEBOUNCE_MS)
    return () => window.clearTimeout(id)
  }, [preview, buildConfig, onChange])

  const pickThreshold = useCallback(
    (value: number) => {
      if (!Number.isFinite(value)) return
      setMethod('manual')
      setThreshold(Math.max(0, Math.min(domainMax, value)))
    },
    [domainMax],
  )
  const changeThresholdMarker = useCallback(
    (_markerId: string, value: number) => pickThreshold(value),
    [pickThreshold],
  )
  const reset = () => {
    onReset()
    onPreviewChange(false)
  }

  const selectedHidden = !(visibleChannels[channel] ?? false)
  const canReset = appliedCount > 0 || preview

  return (
    <FloatingWindow
      className="morphology-window threshold-window"
      defaultWidth={DEFAULT_WIDTH}
      defaultHeight={DEFAULT_HEIGHT}
      minWidth={MIN_WIDTH}
      minHeight={MIN_HEIGHT}
      onClose={onClose}
      header={(
        <div className="histogram-modal-title">
          <strong>Thresholding</strong>
          {appliedCount > 0 && (
            <span className="morphology-applied">
              ({appliedCount} applied)
            </span>
          )}
        </div>
      )}
    >
      <div className="morphology-body">
        <div className="morphology-preview-row">
          <label>
            <input
              type="checkbox"
              checked={preview}
              onChange={(event) => onPreviewChange(event.target.checked)}
            />
            Live preview
          </label>
        </div>

        <div className="threshold-top-row">
          <div className="morphology-row">
            <label htmlFor="threshold-channel">Channel</label>
            <select
              id="threshold-channel"
              value={channel}
              onChange={(event) => setChannel(Number(event.target.value))}
            >
              {channelNames.map((name, index) => (
                <option key={index} value={index}>
                  {name}
                  {!(visibleChannels[index] ?? false) ? ' (hidden)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="morphology-row">
            <label htmlFor="threshold-method">Method</label>
            <select
              id="threshold-method"
              value={method}
              onChange={(event) =>
                setMethod(event.target.value as ThresholdMethod)}
            >
              {THRESHOLD_METHODS.map((item) => (
                <option
                  key={item.id}
                  value={item.id}
                  disabled={item.id !== 'manual' && !histogram}
                >
                  {item.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <HistogramPlot
          className="threshold-histogram-wrap"
          histogram={histogram}
          color={color}
          domainMax={domainMax}
          integerValues={integerValues}
          logScale={logScale}
          markers={histogramMarkers}
          shades={histogramShades}
          padding={HISTOGRAM_PADDING}
          emptyMessage="Histogram unavailable"
          centerEmptyInPlot
          ariaLabel="Channel histogram. Drag the yellow line to set the threshold."
          onMarkerChange={changeThresholdMarker}
        />
        <div className="threshold-histogram-controls">
          <HistogramScaleToggle
            logScale={logScale}
            onChange={setLogScale}
          />
          <div className="histogram-modal-hint">
            Drag the yellow line to set the threshold.
          </div>
        </div>

        <div className="morphology-row">
          <label htmlFor="threshold-value">Threshold</label>
          <div className="contrast-row">
            <input
              id="threshold-value"
              className="contrast-input"
              type="number"
              min={0}
              max={domainMax}
              step={integerValues ? 1 : domainMax / 256}
              value={normalizedThreshold}
              onChange={(event) =>
                pickThreshold(Number(event.target.value))}
            />
            <input
              type="range"
              min={0}
              max={domainMax}
              step={integerValues ? 1 : domainMax / 256}
              value={Math.max(
                0,
                Math.min(domainMax, normalizedThreshold),
              )}
              onChange={(event) =>
                pickThreshold(Number(event.target.value))}
            />
          </div>
          <div className="threshold-method-description">
            {methodInfo?.description}
          </div>
        </div>

        <div className="morphology-note">
          {!preview ? 'Preview off — showing the original image. ' : ''}
          {selectedHidden
            ? 'This channel is hidden — enable it in the controls to see the result. '
            : ''}
          Automatic methods use the sampled overview histogram. Save applies
          the threshold to the image; Reset restores the original.
        </div>

        <div className="morphology-actions threshold-actions">
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => onSave(buildConfig())}
          >
            Save
          </button>
          <button
            type="button"
            className="btn btn-compact"
            onClick={reset}
            disabled={!canReset}
          >
            Reset
          </button>
        </div>
      </div>
    </FloatingWindow>
  )
}
