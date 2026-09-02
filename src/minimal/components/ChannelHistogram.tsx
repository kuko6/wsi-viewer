import { memo, useEffect, useRef } from 'react'
import type { ChannelHistogram as Histogram } from '../../lib/histogram'

const HORIZONTAL_INSET = 2
const AXIS_HEIGHT = 15

export const ChannelHistogram = memo(function ChannelHistogram(props: {
  histogram: Histogram | null | undefined
  color: [number, number, number]
  contrast: [number, number]
  height?: number
  onContrastChange?: (edge: 'low' | 'high', value: number) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const draggingRef = useRef<'low' | 'high' | null>(null)
  const height = props.height ?? 38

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
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.clearRect(0, 0, width, height)
      context.fillStyle = 'rgba(0, 0, 0, 0.34)'
      context.fillRect(0, 0, width, height)

      if (props.histogram === undefined) {
        context.fillStyle = '#77777d'
        context.font = '10px system-ui, sans-serif'
        context.textBaseline = 'middle'
        context.fillText('Sampling histogram…', 7, height / 2)
        return
      }
      if (!props.histogram || props.histogram.total === 0) {
        context.fillStyle = '#77777d'
        context.font = '10px system-ui, sans-serif'
        context.textBaseline = 'middle'
        context.fillText('No histogram data', 7, height / 2)
        return
      }

      const { bins, binCount, domainMax } = props.histogram
      const innerWidth = Math.max(1, width - HORIZONTAL_INSET * 2)
      const showAxis = height >= 60
      const plotBottom = height - (showAxis ? AXIS_HEIGHT : 1)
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
        const barHeight =
          (Math.log1p(count) / Math.log1p(maximum)) * innerHeight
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

      context.fillStyle = 'rgba(0, 0, 0, 0.58)'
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

      context.strokeStyle = 'rgba(255, 255, 255, 0.92)'
      context.lineWidth = 1
      context.beginPath()
      for (const markerX of [lowX, highX]) {
        const crispX = Math.round(markerX) + 0.5
        context.moveTo(crispX, 1)
        context.lineTo(crispX, plotBottom)
      }
      context.stroke()

      if (showAxis) {
        context.fillStyle = '#86868c'
        context.font = '9px system-ui, sans-serif'
        context.textBaseline = 'bottom'
        context.textAlign = 'left'
        context.fillText('0', HORIZONTAL_INSET + 2, height - 2)
        context.textAlign = 'right'
        context.fillText(
          domainMax.toLocaleString(),
          width - HORIZONTAL_INSET - 2,
          height - 2,
        )
      }
    }

    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(container)
    return () => observer.disconnect()
  }, [height, props.color, props.contrast, props.histogram])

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
    ? `Sampled intensity histogram with ${props.histogram.total.toLocaleString()} pixels`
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
