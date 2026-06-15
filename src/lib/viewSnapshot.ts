export type SnapshotScale = 1 | 0.5 | 0.25
export type SnapshotLegendPosition =
  | 'top-left'
  | 'top-right'
  | 'bottom-left'
  | 'bottom-right'

export type SnapshotExportRequest = {
  scale: SnapshotScale
  includeOverlays: boolean
  includeLegend: boolean
  includeScaleBar: boolean
  legendPosition: SnapshotLegendPosition
}

export type SnapshotLegend = {
  imageName: string
  channels: {
    name: string
    color: [number, number, number]
  }[]
  segmentations: {
    name: string
    color: [number, number, number]
    colors?: [number, number, number][]
  }[]
  annotations: {
    name: string
    color: [number, number, number]
  }[]
}

export type SnapshotScaleBar = {
  label: string
  width: number
}

function snapshotFileName(
  imageName: string | undefined,
  scale: SnapshotScale,
): string {
  const base = (imageName ?? 'image')
    .replace(/\.ome\.tiff?$/i, '')
    .replace(/\.tiff?$/i, '')
  const sizeSuffix = scale === 1 ? 'full' : `${Math.round(scale * 100)}pct`
  return `${base}-view-${sizeSuffix}.png`
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(new Error('The rendered view could not be encoded'))
      },
      'image/png',
    )
  })
}

function escapeXml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&apos;',
      })[character] ?? character,
  )
}

function wrapText(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  fontSize: number,
): string[] {
  context.save()
  context.font =
    `${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
  const lines: string[] = []
  let remaining = text
  while (remaining.length > 0) {
    if (context.measureText(remaining).width <= maxWidth) {
      lines.push(remaining)
      break
    }
    let fit = 1
    let preferredBreak = -1
    while (
      fit < remaining.length &&
      context.measureText(remaining.slice(0, fit + 1)).width <= maxWidth
    ) {
      if (/[\s_\-./]/.test(remaining[fit])) preferredBreak = fit + 1
      fit++
    }
    const breakAt = preferredBreak > 0 ? preferredBreak : fit
    lines.push(remaining.slice(0, breakAt).trimEnd())
    remaining = remaining.slice(breakAt).trimStart()
  }
  context.restore()
  return lines.length > 0 ? lines : ['']
}

async function drawLegend(
  context: CanvasRenderingContext2D,
  legend: SnapshotLegend,
  canvasWidth: number,
  canvasHeight: number,
  pixelDensity: number,
  position: SnapshotLegendPosition,
  includeOverlays: boolean,
  exportScale: SnapshotScale,
): Promise<void> {
  // Keep the card proportional to the exported image. Without this, the
  // fixed 205px card dominates a 25% snapshot even though the image itself
  // has been reduced to one quarter of the viewer dimensions.
  const scaled = (value: number) => value * exportScale
  const margin = scaled(12)
  const padding = scaled(11)
  const width = Math.min(scaled(205), canvasWidth - margin * 2)
  if (width < scaled(110) || canvasHeight < scaled(80)) return
  const minimumRowHeight = scaled(19)
  const entryLineHeight = scaled(14)
  const titleLineHeight = scaled(15)
  const entries = [
    ...legend.channels.map((channel) => ({ ...channel, kind: 'channel' as const })),
    ...(includeOverlays
      ? [
          ...legend.segmentations.map((segmentation) => ({
            ...segmentation,
            kind: 'segmentation' as const,
          })),
          ...legend.annotations.map((annotation) => ({
            ...annotation,
            kind: 'annotation' as const,
          })),
        ]
      : []),
  ]
  const textWidth = width - padding * 2
  const channelTextWidth = textWidth - scaled(18)
  const titleLines = wrapText(
    context,
    legend.imageName,
    textWidth,
    scaled(13),
  )
  const headerHeight = titleLines.length * titleLineHeight + scaled(10)
  const layouts = entries.map((entry) => {
    const lines = wrapText(context, entry.name, channelTextWidth, scaled(12))
    return {
      ...entry,
      lines,
      height: Math.max(
        minimumRowHeight,
        lines.length * entryLineHeight + scaled(4),
      ),
    }
  })
  const maxHeight = canvasHeight - margin * 2
  const visibleLayouts: typeof layouts = []
  let usedHeight = padding + headerHeight
  for (const layout of layouts) {
    if (usedHeight + layout.height > maxHeight) break
    visibleLayouts.push(layout)
    usedHeight += layout.height
  }
  let omittedCount = layouts.length - visibleLayouts.length
  if (omittedCount > 0) {
    while (
      visibleLayouts.length > 0 &&
      usedHeight + minimumRowHeight > maxHeight
    ) {
      const removed = visibleLayouts.pop()
      if (removed) usedHeight -= removed.height
      omittedCount++
    }
  }
  const footerHeight = omittedCount > 0 ? minimumRowHeight : 0
  const emptyHeight = entries.length === 0 ? minimumRowHeight : 0
  const height = usedHeight + footerHeight + emptyHeight
  const left = position.endsWith('right') ? canvasWidth - margin - width : margin
  const top = position.startsWith('bottom')
    ? canvasHeight - margin - height
    : margin
  let rowTop = padding + headerHeight
  const legendRows = visibleLayouts.map((entry, index) => {
    const [r, g, b] = entry.color
    const swatch = entry.kind === 'channel'
      ? `<circle cx="${padding + scaled(5)}" cy="${rowTop + scaled(6)}"
          r="${scaled(4.5)}"
          fill="rgb(${r},${g},${b})" stroke="rgba(255,255,255,0.4)" />`
      : entry.kind === 'segmentation' && entry.colors && entry.colors.length > 1
        ? entry.colors
            .slice(0, 3)
            .map((color, colorIndex, colors) => {
              const segmentWidth = scaled(10) / colors.length
              const x1 = padding + segmentWidth * colorIndex
              const x2 = padding + segmentWidth * (colorIndex + 1)
              return `<line x1="${x1}" y1="${rowTop + scaled(6)}"
                x2="${x2}" y2="${rowTop + scaled(6)}"
                stroke="rgb(${color[0]},${color[1]},${color[2]})"
                stroke-width="${scaled(2.5)}" stroke-linecap="round" />`
            })
            .join('')
        : `<line x1="${padding}" y1="${rowTop + scaled(6)}"
            x2="${padding + scaled(10)}" y2="${rowTop + scaled(6)}"
            stroke="rgb(${r},${g},${b})" stroke-width="${scaled(2.5)}"
            stroke-linecap="round" />`
    const text = entry.lines.map((line, lineIndex) => `
      <tspan x="${padding + scaled(17)}"
        y="${rowTop + scaled(10) + lineIndex * entryLineHeight}">
        ${escapeXml(line)}
      </tspan>`).join('')
    const result = `
      ${swatch}
      <text clip-path="url(#entry-clip-${index})">${text}</text>
      <clipPath id="entry-clip-${index}">
        <rect x="${padding + scaled(17)}" y="${rowTop - scaled(3)}"
          width="${channelTextWidth}" height="${entry.height}" />
      </clipPath>`
    rowTop += entry.height
    return result
  }).join('')
  const emptyRow = entries.length === 0
    ? `<text x="${padding}" y="${padding + headerHeight + scaled(10)}">No legend entries</text>`
    : ''
  const footer = omittedCount > 0
    ? `<text class="muted" x="${padding + scaled(17)}"
        y="${usedHeight + scaled(10)}">
        +${omittedCount} more
      </text>`
    : ''
  const titleText = titleLines.map((line, index) => `
    <tspan x="${padding}" y="${padding + scaled(10) + index * titleLineHeight}">
      ${escapeXml(line)}
    </tspan>`).join('')
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg"
      width="${width * pixelDensity}" height="${height * pixelDensity}"
      viewBox="0 0 ${width} ${height}">
      <style>
        text {
          fill: #e2e8f0;
          font: ${scaled(12)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          dominant-baseline: alphabetic;
        }
        .title { fill: #f8fafc; font-size: ${scaled(13)}px; }
        .muted { fill: #94a3b8; font-size: ${scaled(11)}px; }
      </style>
      <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}"
        rx="${scaled(7)}" fill="rgba(18,20,23,0.68)"
        stroke="rgba(255,255,255,0.2)" />
      <clipPath id="title-clip">
        <rect x="${padding}" y="${scaled(5)}"
          width="${textWidth}" height="${headerHeight}" />
      </clipPath>
      <text class="title" x="${padding}" y="${padding + scaled(10)}"
        clip-path="url(#title-clip)">${titleText}</text>
      ${emptyRow}
      ${legendRows}
      ${footer}
    </svg>`

  const image = new Image()
  const url = URL.createObjectURL(
    new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }),
  )
  try {
    image.src = url
    await image.decode()
    context.drawImage(
      image,
      left * pixelDensity,
      top * pixelDensity,
      width * pixelDensity,
      height * pixelDensity,
    )
  } finally {
    URL.revokeObjectURL(url)
  }
}

function drawScaleBar(
  context: CanvasRenderingContext2D,
  scaleBar: SnapshotScaleBar,
  canvasHeight: number,
  pixelDensity: number,
  exportScale: SnapshotScale,
) {
  const scaled = (value: number) => value * exportScale * pixelDensity
  const width = scaleBar.width * exportScale * pixelDensity
  const margin = scaled(16)
  const tickHeight = scaled(8)
  const lineWidth = Math.max(1, scaled(2))
  const left = margin
  const baseline = canvasHeight * pixelDensity - margin - scaled(18)

  context.save()
  context.lineWidth = lineWidth
  context.lineCap = 'square'
  context.strokeStyle = '#fff'
  context.shadowColor = 'rgba(0,0,0,0.9)'
  context.shadowBlur = scaled(3)
  context.beginPath()
  context.moveTo(left, baseline - tickHeight)
  context.lineTo(left, baseline)
  context.lineTo(left + width, baseline)
  context.lineTo(left + width, baseline - tickHeight)
  context.stroke()
  context.font =
    `600 ${scaled(12)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
  context.textAlign = 'center'
  context.textBaseline = 'top'
  context.fillStyle = '#fff'
  context.fillText(scaleBar.label, left + width / 2, baseline + scaled(5))
  context.restore()
}

export async function exportViewSnapshot(
  source: HTMLCanvasElement,
  imageName: string | undefined,
  request: SnapshotExportRequest,
  legend: SnapshotLegend,
  scaleBar: SnapshotScaleBar,
): Promise<void> {
  if (source.width <= 0 || source.height <= 0) {
    throw new Error('The image view is not ready to export')
  }

  // The viewer deliberately renders at 1x device pixels to control GPU memory.
  // A compact legend needs more than that pixel grid can provide for crisp
  // type, so legend-bearing exports use a 2x output density while preserving
  // the same image/card proportions.
  const pixelDensity = request.includeLegend ? 2 : 1
  const imageWidth = Math.max(1, Math.round(source.width * request.scale))
  const imageHeight = Math.max(1, Math.round(source.height * request.scale))
  const output = document.createElement('canvas')
  output.width = imageWidth * pixelDensity
  output.height = imageHeight * pixelDensity
  const context = output.getContext('2d')
  if (!context) throw new Error('Canvas export is unavailable')

  // Match the viewer's black background rather than preserving transparent
  // edge pixels around the rendered image.
  context.fillStyle = '#000'
  context.fillRect(0, 0, output.width, output.height)
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.drawImage(source, 0, 0, output.width, output.height)
  if (request.includeLegend) {
    await drawLegend(
      context,
      legend,
      imageWidth,
      imageHeight,
      pixelDensity,
      request.legendPosition,
      request.includeOverlays,
      request.scale,
    )
  }
  if (request.includeScaleBar) {
    drawScaleBar(
      context,
      scaleBar,
      imageHeight,
      pixelDensity,
      request.scale,
    )
  }

  const blob = await canvasToBlob(output)
  const bytes = new Uint8Array(await blob.arrayBuffer())
  await window.ipcRenderer.invoke('snapshot:save', {
    bytes,
    defaultPath: snapshotFileName(imageName, request.scale),
  })
}
