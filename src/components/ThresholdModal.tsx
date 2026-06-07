import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChannelHistogram } from '../lib/histogram'
import type { MorphologyConfig } from '../lib/morphology'
import {
  computeAutomaticThreshold,
  THRESHOLD_METHODS,
  type ThresholdMethod,
} from '../lib/thresholding'

const DEFAULT_WIDTH = 520
const DEFAULT_HEIGHT = 540
const MIN_WIDTH = 400
const MIN_HEIGHT = 480
const PREVIEW_DEBOUNCE_MS = 120
const HISTOGRAM_PAD_LEFT = 42
const HISTOGRAM_PAD_RIGHT = 10
const HISTOGRAM_PAD_TOP = 12
const HISTOGRAM_PAD_BOTTOM = 30
const MARKER_HIT_PX = 6

function niceStep(span: number, targetTicks = 6): number {
  if (span <= 0) return 1
  const raw = span / targetTicks
  const exponent = Math.floor(Math.log10(raw))
  const base = Math.pow(10, exponent)
  const fraction = raw / base
  const nice = fraction < 1.5 ? 1 : fraction < 3 ? 2 : fraction < 7 ? 5 : 10
  return nice * base
}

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

function ThresholdHistogram({
  histogram,
  color,
  threshold,
  domainMax,
  integerValues,
  logScale,
  onPick,
}: {
  histogram: ChannelHistogram | null
  color: [number, number, number]
  threshold: number
  domainMax: number
  integerValues: boolean
  logScale: boolean
  onPick: (value: number) => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [markerHovered, setMarkerHovered] = useState(false)
  const dragRef = useRef<{ plotX: number; plotWidth: number } | null>(null)

  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const observer = new ResizeObserver(([entry]) => {
      setSize({
        width: Math.round(entry.contentRect.width),
        height: Math.round(entry.contentRect.height),
      })
    })
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || size.width <= 0 || size.height <= 0) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(size.width * dpr)
    canvas.height = Math.round(size.height * dpr)
    canvas.style.width = `${size.width}px`
    canvas.style.height = `${size.height}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, size.width, size.height)
    ctx.fillStyle = '#0d0d0d'
    ctx.fillRect(0, 0, size.width, size.height)

    const plotX = HISTOGRAM_PAD_LEFT
    const plotY = HISTOGRAM_PAD_TOP
    const plotWidth = size.width - HISTOGRAM_PAD_LEFT - HISTOGRAM_PAD_RIGHT
    const plotHeight = size.height - HISTOGRAM_PAD_TOP - HISTOGRAM_PAD_BOTTOM
    if (plotWidth <= 0 || plotHeight <= 0) return

    ctx.strokeStyle = '#333'
    ctx.lineWidth = 1
    ctx.strokeRect(plotX + 0.5, plotY + 0.5, plotWidth, plotHeight)

    if (!histogram || histogram.total === 0) {
      ctx.fillStyle = '#888'
      ctx.font = '12px system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText('Histogram unavailable', plotX + plotWidth / 2, plotY + plotHeight / 2)
      return
    }

    let maxCount = 0
    for (let i = 0; i < histogram.binCount; i++) {
      if (histogram.bins[i] > maxCount) maxCount = histogram.bins[i]
    }
    const transform = logScale
      ? (value: number) => Math.log10(value + 1) / Math.log10(maxCount + 1)
      : (value: number) => value / maxCount

    ctx.fillStyle = '#888'
    ctx.font = '10px system-ui, sans-serif'
    ctx.textAlign = 'right'
    ctx.textBaseline = 'middle'
    const yTicks = 4
    for (let tick = 0; tick <= yTicks; tick++) {
      const fraction = tick / yTicks
      const y = plotY + plotHeight - fraction * plotHeight
      ctx.strokeStyle = '#1d1d1d'
      ctx.beginPath()
      ctx.moveTo(plotX, y + 0.5)
      ctx.lineTo(plotX + plotWidth, y + 0.5)
      ctx.stroke()
      const labelValue = logScale
        ? Math.round(Math.pow(10, fraction * Math.log10(maxCount + 1)) - 1)
        : Math.round(fraction * maxCount)
      ctx.fillStyle = '#888'
      ctx.fillText(labelValue.toLocaleString(), plotX - 4, y)
    }

    const xStep = niceStep(domainMax)
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    for (let value = 0; value <= domainMax + 1e-6; value += xStep) {
      const x = plotX + (value / domainMax) * plotWidth
      ctx.strokeStyle = '#1d1d1d'
      ctx.beginPath()
      ctx.moveTo(x + 0.5, plotY)
      ctx.lineTo(x + 0.5, plotY + plotHeight)
      ctx.stroke()
      ctx.fillStyle = '#888'
      ctx.fillText(
        Number.isInteger(xStep) ? String(value) : value.toFixed(2),
        x,
        plotY + plotHeight + 4,
      )
    }

    const barWidth = plotWidth / histogram.binCount
    const [red, green, blue] = color
    ctx.fillStyle = `rgba(${red}, ${green}, ${blue}, 0.9)`
    for (let i = 0; i < histogram.binCount; i++) {
      const count = histogram.bins[i]
      if (count === 0) continue
      const height = transform(count) * plotHeight
      ctx.fillRect(
        plotX + i * barWidth,
        plotY + plotHeight - height,
        Math.max(1, barWidth),
        height,
      )
    }

    const markerX =
      plotX + Math.max(0, Math.min(1, threshold / domainMax)) * plotWidth
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)'
    if (markerX > plotX) {
      ctx.fillRect(plotX, plotY, markerX - plotX, plotHeight)
    }
    ctx.strokeStyle = '#f8d44b'
    ctx.lineWidth = markerHovered ? 2.5 : 1.5
    ctx.beginPath()
    ctx.moveTo(Math.round(markerX) + 0.5, plotY)
    ctx.lineTo(Math.round(markerX) + 0.5, plotY + plotHeight)
    ctx.stroke()
  }, [
    histogram,
    color,
    threshold,
    domainMax,
    logScale,
    markerHovered,
    size,
  ])

  const pxToValue = useCallback(
    (pixelX: number, plotX: number, plotWidth: number) => {
      const fraction = Math.max(0, Math.min(1, (pixelX - plotX) / plotWidth))
      const value = fraction * domainMax
      return integerValues ? Math.round(value) : value
    },
    [domainMax, integerValues],
  )

  const markerX = useCallback(
    (plotX: number, plotWidth: number) =>
      plotX + Math.max(0, Math.min(1, threshold / domainMax)) * plotWidth,
    [threshold, domainMax],
  )

  const getPlotGeometry = () => {
    const width = size.width || wrapRef.current?.clientWidth || 0
    if (width <= 0) return null
    return {
      plotX: HISTOGRAM_PAD_LEFT,
      plotWidth: width - HISTOGRAM_PAD_LEFT - HISTOGRAM_PAD_RIGHT,
    }
  }

  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      const drag = dragRef.current
      const canvas = canvasRef.current
      if (!drag || !canvas) return
      const rect = canvas.getBoundingClientRect()
      onPick(
        pxToValue(
          event.clientX - rect.left,
          drag.plotX,
          drag.plotWidth,
        ),
      )
    }
    const onUp = () => {
      if (!dragRef.current) return
      dragRef.current = null
      setMarkerHovered(false)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [onPick, pxToValue])

  const onCanvasMouseMove = (event: React.MouseEvent<HTMLCanvasElement>) => {
    if (dragRef.current) return
    const geometry = getPlotGeometry()
    if (!geometry) return
    const rect = event.currentTarget.getBoundingClientRect()
    const pixelX = event.clientX - rect.left
    setMarkerHovered(
      Math.abs(pixelX - markerX(geometry.plotX, geometry.plotWidth)) <=
        MARKER_HIT_PX,
    )
  }

  const onCanvasMouseDown = (event: React.MouseEvent<HTMLCanvasElement>) => {
    const geometry = getPlotGeometry()
    if (!geometry) return
    const rect = event.currentTarget.getBoundingClientRect()
    const pixelX = event.clientX - rect.left
    if (
      Math.abs(pixelX - markerX(geometry.plotX, geometry.plotWidth)) >
      MARKER_HIT_PX
    ) {
      return
    }
    event.preventDefault()
    dragRef.current = geometry
    setMarkerHovered(true)
  }

  return (
    <div className="threshold-histogram-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        style={{ cursor: markerHovered ? 'ew-resize' : 'default' }}
        onMouseDown={onCanvasMouseDown}
        onMouseMove={onCanvasMouseMove}
        onMouseLeave={() => {
          if (!dragRef.current) setMarkerHovered(false)
        }}
        aria-label="Channel histogram. Drag the yellow line to set the threshold."
      />
    </div>
  )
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
  const defaultThreshold = integerValues ? Math.round(domainMax / 2) : domainMax / 2
  const [channel, setChannel] = useState(defaultChannel)
  const [method, setMethod] = useState<ThresholdMethod>('manual')
  const [threshold, setThreshold] = useState(defaultThreshold)
  const [logScale, setLogScale] = useState(false)
  const [pos, setPos] = useState(() => ({
    x: Math.max(16, Math.floor((window.innerWidth - DEFAULT_WIDTH) / 2)),
    y: Math.max(16, Math.floor((window.innerHeight - DEFAULT_HEIGHT) / 3)),
  }))
  const [size, setSize] = useState({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT })
  const windowDragRef = useRef<
    | { kind: 'move'; startX: number; startY: number; startPosX: number; startPosY: number }
    | { kind: 'resize'; startX: number; startY: number; startW: number; startH: number }
    | null
  >(null)

  const histogram = histograms[channel] ?? null
  const color = channelColors[channel] ?? [255, 255, 255]
  const normalizedThreshold = integerValues ? Math.round(threshold) : threshold
  const methodInfo = THRESHOLD_METHODS.find((item) => item.id === method)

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

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      const drag = windowDragRef.current
      if (!drag) return
      const dx = event.clientX - drag.startX
      const dy = event.clientY - drag.startY
      if (drag.kind === 'move') {
        setPos({
          x: Math.min(
            window.innerWidth - 60,
            Math.max(-(size.width - 60), drag.startPosX + dx),
          ),
          y: Math.min(window.innerHeight - 24, Math.max(0, drag.startPosY + dy)),
        })
      } else {
        setSize({
          width: Math.max(MIN_WIDTH, drag.startW + dx),
          height: Math.max(MIN_HEIGHT, drag.startH + dy),
        })
      }
    }
    const onUp = () => {
      windowDragRef.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [size.width])

  const onHeaderMouseDown = (event: React.MouseEvent) => {
    if ((event.target as HTMLElement).closest('button')) return
    event.preventDefault()
    windowDragRef.current = {
      kind: 'move',
      startX: event.clientX,
      startY: event.clientY,
      startPosX: pos.x,
      startPosY: pos.y,
    }
  }

  const onResizeHandleMouseDown = (event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    windowDragRef.current = {
      kind: 'resize',
      startX: event.clientX,
      startY: event.clientY,
      startW: size.width,
      startH: size.height,
    }
  }

  const pickThreshold = useCallback(
    (value: number) => {
      if (!Number.isFinite(value)) return
      setMethod('manual')
      setThreshold(Math.max(0, Math.min(domainMax, value)))
    },
    [domainMax],
  )
  const reset = () => {
    onReset()
    onPreviewChange(false)
  }

  const selectedHidden = !(visibleChannels[channel] ?? false)
  const canReset = appliedCount > 0 || preview

  return (
    <div
      className="histogram-window morphology-window threshold-window"
      style={{ left: pos.x, top: pos.y, width: size.width, height: size.height }}
    >
      <div
        className="histogram-window-header"
        onMouseDown={onHeaderMouseDown}
        title="Drag to move"
      >
        <div className="histogram-modal-title">
          <strong>Thresholding</strong>
          {appliedCount > 0 && (
            <span className="morphology-applied">({appliedCount} applied)</span>
          )}
        </div>
        <button
          type="button"
          className="histogram-modal-close"
          onClick={onClose}
          title="Close (Esc)"
        >
          ×
        </button>
      </div>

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
              onChange={(event) => setMethod(event.target.value as ThresholdMethod)}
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

        <ThresholdHistogram
          histogram={histogram}
          color={color}
          threshold={normalizedThreshold}
          domainMax={domainMax}
          integerValues={integerValues}
          logScale={logScale}
          onPick={pickThreshold}
        />
        <div className="threshold-histogram-controls">
          <div
            className="histogram-modal-toggle"
            role="radiogroup"
            aria-label="Y axis scale"
          >
            <button
              type="button"
              role="radio"
              aria-checked={!logScale}
              className={`segmentation-mode-btn${!logScale ? ' active' : ''}`}
              onClick={() => setLogScale(false)}
            >
              Linear
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={logScale}
              className={`segmentation-mode-btn${logScale ? ' active' : ''}`}
              onClick={() => setLogScale(true)}
            >
              Log
            </button>
          </div>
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
              onChange={(event) => pickThreshold(Number(event.target.value))}
            />
            <input
              type="range"
              min={0}
              max={domainMax}
              step={integerValues ? 1 : domainMax / 256}
              value={Math.max(0, Math.min(domainMax, normalizedThreshold))}
              onChange={(event) => pickThreshold(Number(event.target.value))}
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
          <button type="button" className="btn btn-compact" onClick={() => onSave(buildConfig())}>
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

      <div
        className="histogram-window-resize"
        onMouseDown={onResizeHandleMouseDown}
        title="Drag to resize"
      />
    </div>
  )
}
