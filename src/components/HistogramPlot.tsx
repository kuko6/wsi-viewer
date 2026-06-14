import {
  type MouseEvent as ReactMouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'
import type { ChannelHistogram } from '../lib/histogram'

type PlotPadding = {
  left: number
  right: number
  top: number
  bottom: number
}

export type HistogramMarker = {
  id: string
  value: number
}

export type HistogramShade = {
  start: number
  end: number
  color: string
}

type Props = {
  className: string
  histogram: ChannelHistogram | null
  color: [number, number, number]
  domainMax: number
  integerValues: boolean
  logScale: boolean
  markers?: readonly HistogramMarker[]
  shades?: readonly HistogramShade[]
  padding?: PlotPadding
  emptyMessage: string
  showFrameWhenEmpty?: boolean
  centerEmptyInPlot?: boolean
  ariaLabel: string
  onMarkerChange?: (markerId: string, value: number) => void
}

const DEFAULT_PADDING: PlotPadding = {
  left: 48,
  right: 12,
  top: 14,
  bottom: 30,
}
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

function valueToPixel(
  value: number,
  domainMax: number,
  plotX: number,
  plotWidth: number,
) {
  const fraction =
    domainMax > 0 ? Math.max(0, Math.min(1, value / domainMax)) : 0
  return plotX + fraction * plotWidth
}

export function HistogramPlot({
  className,
  histogram,
  color,
  domainMax,
  integerValues,
  logScale,
  markers = [],
  shades = [],
  padding = DEFAULT_PADDING,
  emptyMessage,
  showFrameWhenEmpty = true,
  centerEmptyInPlot = false,
  ariaLabel,
  onMarkerChange,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const dragRef = useRef<{
    markerId: string
    plotX: number
    plotWidth: number
  } | null>(null)
  const markersRef = useRef(markers)
  markersRef.current = markers
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [hoveredMarker, setHoveredMarker] = useState<string | null>(null)

  useEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const observer = new ResizeObserver(([entry]) => {
      const next = {
        width: Math.round(entry.contentRect.width),
        height: Math.round(entry.contentRect.height),
      }
      setSize((current) =>
        current.width === next.width && current.height === next.height
          ? current
          : next,
      )
    })
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    const wrap = wrapRef.current
    if (!canvas || !wrap) return
    const width = size.width || wrap.clientWidth
    const height = size.height || wrap.clientHeight
    if (width <= 0 || height <= 0) return

    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    canvas.style.width = `${width}px`
    canvas.style.height = `${height}px`

    const context = canvas.getContext('2d')
    if (!context) return
    context.setTransform(dpr, 0, 0, dpr, 0, 0)
    context.clearRect(0, 0, width, height)
    context.fillStyle = '#0d0d0d'
    context.fillRect(0, 0, width, height)

    const plotX = padding.left
    const plotY = padding.top
    const plotWidth = width - padding.left - padding.right
    const plotHeight = height - padding.top - padding.bottom
    if (plotWidth <= 0 || plotHeight <= 0) return

    const drawFrame = () => {
      context.strokeStyle = '#333'
      context.lineWidth = 1
      context.strokeRect(plotX + 0.5, plotY + 0.5, plotWidth, plotHeight)
    }

    if (!histogram || histogram.total === 0) {
      if (showFrameWhenEmpty) drawFrame()
      context.fillStyle = '#888'
      context.font = '12px system-ui, sans-serif'
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      context.fillText(
        emptyMessage,
        centerEmptyInPlot ? plotX + plotWidth / 2 : width / 2,
        centerEmptyInPlot ? plotY + plotHeight / 2 : height / 2,
      )
      return
    }

    drawFrame()
    let maxCount = 0
    for (let index = 0; index < histogram.binCount; index++) {
      if (histogram.bins[index] > maxCount) {
        maxCount = histogram.bins[index]
      }
    }
    if (maxCount <= 0) return

    const transformCount = logScale
      ? (value: number) =>
          Math.log10(value + 1) / Math.log10(maxCount + 1)
      : (value: number) => value / maxCount

    context.fillStyle = '#888'
    context.font = '10px system-ui, sans-serif'
    context.textAlign = 'right'
    context.textBaseline = 'middle'
    const yTicks = 4
    for (let tick = 0; tick <= yTicks; tick++) {
      const fraction = tick / yTicks
      const y = plotY + plotHeight - fraction * plotHeight
      context.strokeStyle = '#1d1d1d'
      context.beginPath()
      context.moveTo(plotX, y + 0.5)
      context.lineTo(plotX + plotWidth, y + 0.5)
      context.stroke()
      const labelValue = logScale
        ? Math.round(
            Math.pow(10, fraction * Math.log10(maxCount + 1)) - 1,
          )
        : Math.round(fraction * maxCount)
      context.fillStyle = '#888'
      context.fillText(labelValue.toLocaleString(), plotX - 4, y)
    }

    const xStep = niceStep(domainMax)
    context.textAlign = 'center'
    context.textBaseline = 'top'
    for (let value = 0; value <= domainMax + 1e-6; value += xStep) {
      const x = valueToPixel(value, domainMax, plotX, plotWidth)
      context.strokeStyle = '#1d1d1d'
      context.beginPath()
      context.moveTo(x + 0.5, plotY)
      context.lineTo(x + 0.5, plotY + plotHeight)
      context.stroke()
      context.fillStyle = '#888'
      context.fillText(
        Number.isInteger(xStep) ? String(value) : value.toFixed(2),
        x,
        plotY + plotHeight + 4,
      )
    }

    const [red, green, blue] = color
    context.fillStyle = `rgba(${red}, ${green}, ${blue}, 0.9)`
    const barWidth = plotWidth / histogram.binCount
    for (let index = 0; index < histogram.binCount; index++) {
      const count = histogram.bins[index]
      if (count === 0) continue
      const barHeight = transformCount(count) * plotHeight
      context.fillRect(
        plotX + index * barWidth,
        plotY + plotHeight - barHeight,
        Math.max(1, barWidth),
        barHeight,
      )
    }

    for (const shade of shades) {
      const startX = valueToPixel(
        shade.start,
        domainMax,
        plotX,
        plotWidth,
      )
      const endX = valueToPixel(shade.end, domainMax, plotX, plotWidth)
      context.fillStyle = shade.color
      context.fillRect(
        Math.min(startX, endX),
        plotY,
        Math.abs(endX - startX),
        plotHeight,
      )
    }

    context.strokeStyle = '#f8d44b'
    for (const marker of markers) {
      const markerX = valueToPixel(
        marker.value,
        domainMax,
        plotX,
        plotWidth,
      )
      context.lineWidth = hoveredMarker === marker.id ? 2.5 : 1.5
      context.beginPath()
      context.moveTo(Math.round(markerX) + 0.5, plotY)
      context.lineTo(Math.round(markerX) + 0.5, plotY + plotHeight)
      context.stroke()
    }
  }, [
    color,
    centerEmptyInPlot,
    domainMax,
    emptyMessage,
    histogram,
    hoveredMarker,
    logScale,
    markers,
    padding,
    shades,
    showFrameWhenEmpty,
    size.height,
    size.width,
  ])

  const pixelToValue = useCallback(
    (pixelX: number, plotX: number, plotWidth: number) => {
      const fraction = Math.max(
        0,
        Math.min(1, (pixelX - plotX) / plotWidth),
      )
      const value = fraction * domainMax
      return integerValues ? Math.round(value) : value
    },
    [domainMax, integerValues],
  )

  const getPlotGeometry = () => {
    const width = size.width || wrapRef.current?.clientWidth || 0
    const plotWidth = width - padding.left - padding.right
    if (width <= 0 || plotWidth <= 0) return null
    return { plotX: padding.left, plotWidth }
  }

  const hitMarker = (
    pixelX: number,
    plotX: number,
    plotWidth: number,
  ) => {
    let closest: { id: string; distance: number } | null = null
    for (const marker of markersRef.current) {
      const distance = Math.abs(
        pixelX -
          valueToPixel(marker.value, domainMax, plotX, plotWidth),
      )
      if (
        distance <= MARKER_HIT_PX &&
        (!closest || distance < closest.distance)
      ) {
        closest = { id: marker.id, distance }
      }
    }
    return closest?.id ?? null
  }

  useEffect(() => {
    const onMouseMove = (event: MouseEvent) => {
      const drag = dragRef.current
      const canvas = canvasRef.current
      if (!drag || !canvas || !onMarkerChange) return
      const rect = canvas.getBoundingClientRect()
      onMarkerChange(
        drag.markerId,
        pixelToValue(
          event.clientX - rect.left,
          drag.plotX,
          drag.plotWidth,
        ),
      )
    }
    const onMouseUp = () => {
      if (!dragRef.current) return
      dragRef.current = null
      setHoveredMarker(null)
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [onMarkerChange, pixelToValue])

  const onCanvasMouseMove = (
    event: ReactMouseEvent<HTMLCanvasElement>,
  ) => {
    if (!onMarkerChange || dragRef.current) return
    const geometry = getPlotGeometry()
    if (!geometry) return
    const rect = event.currentTarget.getBoundingClientRect()
    setHoveredMarker(
      hitMarker(
        event.clientX - rect.left,
        geometry.plotX,
        geometry.plotWidth,
      ),
    )
  }

  const onCanvasMouseDown = (
    event: ReactMouseEvent<HTMLCanvasElement>,
  ) => {
    if (!onMarkerChange) return
    const geometry = getPlotGeometry()
    if (!geometry) return
    const rect = event.currentTarget.getBoundingClientRect()
    const markerId = hitMarker(
      event.clientX - rect.left,
      geometry.plotX,
      geometry.plotWidth,
    )
    if (!markerId) return
    event.preventDefault()
    dragRef.current = { markerId, ...geometry }
    setHoveredMarker(markerId)
  }

  return (
    <div className={className} ref={wrapRef}>
      <canvas
        ref={canvasRef}
        style={{
          cursor:
            onMarkerChange && hoveredMarker ? 'ew-resize' : 'default',
        }}
        onMouseDown={onCanvasMouseDown}
        onMouseMove={onCanvasMouseMove}
        onMouseLeave={() => {
          if (!dragRef.current) setHoveredMarker(null)
        }}
        aria-label={ariaLabel}
      />
    </div>
  )
}

export function HistogramScaleToggle({
  logScale,
  onChange,
}: {
  logScale: boolean
  onChange: (logScale: boolean) => void
}) {
  return (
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
        onClick={() => onChange(false)}
      >
        Linear
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={logScale}
        className={`segmentation-mode-btn${logScale ? ' active' : ''}`}
        onClick={() => onChange(true)}
      >
        Log
      </button>
    </div>
  )
}
