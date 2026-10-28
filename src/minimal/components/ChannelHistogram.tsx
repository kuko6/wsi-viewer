import { memo, useEffect, useRef } from 'react'
import type { ChannelHistogram as Histogram } from '../../lib/histogram'

const HORIZONTAL_INSET = 2
// A 64px well with 2px markers (design system ChannelInspector).
const DEFAULT_HEIGHT = 64
const MARKER_WIDTH = 2
// The part of the range outside the display window is dimmed by drawing the
// stage color over it at this strength.
const OUTSIDE_WINDOW_ALPHA = 0.58

// The canvas cannot use CSS variables, so the design tokens are read from the
// element's computed style each draw (they are constant, the read is cheap).
function canvasTokens(element: HTMLElement) {
  const style = getComputedStyle(element)
  const token = (name: string) => style.getPropertyValue(name).trim()
  return {
    stage: token('--surface-stage'),
    marker: token('--accent'),
    caption: token('--text-muted'),
    font: `${token('--type-caption-size')} ${style.fontFamily}`,
  }
}

export const ChannelHistogram = memo(function ChannelHistogram(props: {
  histogram: Histogram | null | undefined
  color: [number, number, number]
  contrast: [number, number]
  // Counts on a log scale, so faint signal stays visible next to the
  // background's peak; linear otherwise.
  log: boolean
  height?: number
  onContrastChange?: (edge: 'low' | 'high', value: number) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const draggingRef = useRef<'low' | 'high' | null>(null)
  const height = props.height ?? DEFAULT_HEIGHT

  useEffect(() => {
    const container = containerRef.current
    const canvas = canvasRef.current
    if (!container || !canvas) return

    const draw = () => {
      const width = container.clientWidth
      if (width <= 0) return
      const dpr = window.devicePixelRatio || 1
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`

      const context = canvas.getContext('2d')
      if (!context) return
      const tokens = canvasTokens(container)
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.clearRect(0, 0, width, height)
      context.fillStyle = tokens.stage
      context.fillRect(0, 0, width, height)

      if (!props.histogram || props.histogram.total === 0) {
        context.fillStyle = tokens.caption
        context.font = tokens.font
        context.textBaseline = 'middle'
        context.fillText(
          props.histogram === undefined
            ? 'Sampling histogram…'
            : 'No histogram data',
          8,
          height / 2,
        )
        return
      }

      const { bins, binCount, domainMax } = props.histogram
      const innerWidth = Math.max(1, width - HORIZONTAL_INSET * 2)
      const plotBottom = height - 1
      const innerHeight = plotBottom - 1
      let maximum = 0
      for (let index = 0; index < binCount; index++) {
        maximum = Math.max(maximum, bins[index])
      }
      if (maximum === 0) return

      const [red, green, blue] = props.color
      context.fillStyle = `rgba(${red}, ${green}, ${blue}, 0.82)`
      const barWidth = innerWidth / binCount
      for (let index = 0; index < binCount; index++) {
        const count = bins[index]
        if (count === 0) continue
        const barHeight = props.log
          ? (Math.log1p(count) / Math.log1p(maximum)) * innerHeight
          : (count / maximum) * innerHeight
        context.fillRect(
          HORIZONTAL_INSET + index * barWidth,
          plotBottom - barHeight,
          Math.max(1, barWidth),
          barHeight,
        )
      }

      const xForValue = (value: number) =>
        HORIZONTAL_INSET +
        Math.max(0, Math.min(1, value / domainMax)) * innerWidth
      const lowX = xForValue(props.contrast[0])
      const highX = xForValue(props.contrast[1])

      context.fillStyle = tokens.stage
      context.globalAlpha = OUTSIDE_WINDOW_ALPHA
      if (lowX > HORIZONTAL_INSET) {
        context.fillRect(
          HORIZONTAL_INSET,
          1,
          lowX - HORIZONTAL_INSET,
          innerHeight,
        )
      }
      if (highX < HORIZONTAL_INSET + innerWidth) {
        context.fillRect(
          highX,
          1,
          HORIZONTAL_INSET + innerWidth - highX,
          innerHeight,
        )
      }

      context.globalAlpha = 1

      context.fillStyle = tokens.marker
      for (const markerX of [lowX, highX]) {
        const left = Math.round(
          Math.max(0, Math.min(width - MARKER_WIDTH, markerX - MARKER_WIDTH / 2)),
        )
        context.fillRect(left, 0, MARKER_WIDTH, height)
      }
    }

    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(container)
    return () => observer.disconnect()
  }, [height, props.color, props.contrast, props.histogram, props.log])

  const updateFromPointer = (
    event: React.PointerEvent<HTMLCanvasElement>,
    edge: 'low' | 'high',
  ) => {
    if (!props.histogram || !props.onContrastChange) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const ratio = Math.max(
      0,
      Math.min(
        1,
        (event.clientX - bounds.left - HORIZONTAL_INSET) /
          Math.max(1, bounds.width - HORIZONTAL_INSET * 2),
      ),
    )
    const value = ratio * props.histogram.domainMax
    props.onContrastChange(
      edge,
      Number.isInteger(props.histogram.binWidth) ? Math.round(value) : value,
    )
  }

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!props.histogram || !props.onContrastChange) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const value =
      (Math.max(0, Math.min(bounds.width, event.clientX - bounds.left)) /
        Math.max(1, bounds.width)) *
      props.histogram.domainMax
    const edge =
      Math.abs(value - props.contrast[0]) <=
      Math.abs(value - props.contrast[1])
        ? 'low'
        : 'high'
    draggingRef.current = edge
    event.currentTarget.setPointerCapture(event.pointerId)
    updateFromPointer(event, edge)
  }

  const description = props.histogram
    ? `Sampled intensity histogram with ${props.histogram.total.toLocaleString()} pixels, 0 to ${props.histogram.domainMax.toLocaleString()}`
    : props.histogram === undefined
      ? 'Sampling intensity histogram'
      : 'Histogram unavailable'

  return (
    <div
      className={`minimal-channel-histogram${
        props.onContrastChange ? ' interactive' : ''
      }`}
      ref={containerRef}
      title={description}
      style={{ height }}
    >
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={description}
        onPointerDown={handlePointerDown}
        onPointerMove={(event) => {
          if (draggingRef.current) {
            updateFromPointer(event, draggingRef.current)
          }
        }}
        onPointerUp={(event) => {
          draggingRef.current = null
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId)
          }
        }}
        onPointerCancel={() => {
          draggingRef.current = null
        }}
      />
    </div>
  )
})
