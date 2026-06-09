export type SnapshotScale = 1 | 0.5 | 0.25

export type SnapshotExportRequest = {
  scale: SnapshotScale
  includeOverlays: boolean
  includeLegend: boolean
}

export type SnapshotLegend = {
  imageName: string
  channels: {
    name: string
    color: [number, number, number]
  }[]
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

async function drawLegend(
  context: CanvasRenderingContext2D,
  legend: SnapshotLegend,
  canvasWidth: number,
  canvasHeight: number,
  pixelDensity: number,
): Promise<void> {
  const margin = 12
  const padding = 11
  const width = Math.min(205, canvasWidth - margin * 2)
  if (width < 110 || canvasHeight < 80) return
  const rowHeight = 19
  const headerHeight = 31
  const availableRows = Math.max(
    0,
    Math.floor((canvasHeight - margin * 2 - headerHeight - padding) / rowHeight),
  )
  const maxChannelRows =
    legend.channels.length > availableRows
      ? Math.max(0, availableRows - 1)
      : availableRows
  const visibleChannels = legend.channels.slice(0, maxChannelRows)
  const omittedCount = legend.channels.length - visibleChannels.length
  const footerHeight = omittedCount > 0 ? rowHeight : 0
  const bodyHeight =
    legend.channels.length === 0 ? rowHeight : visibleChannels.length * rowHeight
  const height =
    padding + headerHeight + bodyHeight + footerHeight
  const left = canvasWidth - margin - width
  const top = margin
  const textWidth = width - padding * 2
  const channelTextWidth = textWidth - 18
  const channelRows = visibleChannels.map((channel, index) => {
    const rowTop = padding + headerHeight + index * rowHeight
    const [r, g, b] = channel.color
    return `
      <circle cx="${padding + 5}" cy="${rowTop + 6}" r="4.5"
        fill="rgb(${r},${g},${b})" stroke="rgba(255,255,255,0.4)" />
      <text x="${padding + 17}" y="${rowTop + 10}"
        clip-path="url(#channel-clip-${index})">${escapeXml(channel.name)}</text>
      <clipPath id="channel-clip-${index}">
        <rect x="${padding + 17}" y="${rowTop - 3}"
          width="${channelTextWidth}" height="${rowHeight}" />
      </clipPath>`
  }).join('')
  const emptyRow = legend.channels.length === 0
    ? `<text x="${padding}" y="${padding + headerHeight + 10}">No displayed channels</text>`
    : ''
  const footer = omittedCount > 0
    ? `<text class="muted" x="${padding + 17}"
        y="${padding + headerHeight + visibleChannels.length * rowHeight + 10}">
        +${omittedCount} more
      </text>`
    : ''
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg"
      width="${width * pixelDensity}" height="${height * pixelDensity}"
      viewBox="0 0 ${width} ${height}">
      <style>
        text {
          fill: #e2e8f0;
          font: 12px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          dominant-baseline: alphabetic;
        }
        .title { fill: #f8fafc; font-size: 13px; }
        .muted { fill: #94a3b8; font-size: 11px; }
      </style>
      <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}"
        rx="7" fill="rgba(18,20,23,0.68)" stroke="rgba(255,255,255,0.2)" />
      <clipPath id="title-clip">
        <rect x="${padding}" y="5" width="${textWidth}" height="${headerHeight}" />
      </clipPath>
      <text class="title" x="${padding}" y="${padding + 10}"
        clip-path="url(#title-clip)">${escapeXml(legend.imageName)}</text>
      ${emptyRow}
      ${channelRows}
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

export async function exportViewSnapshot(
  source: HTMLCanvasElement,
  imageName: string | undefined,
  request: SnapshotExportRequest,
  legend: SnapshotLegend,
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
    )
  }

  const blob = await canvasToBlob(output)
  const bytes = new Uint8Array(await blob.arrayBuffer())
  await window.ipcRenderer.invoke('snapshot:save', {
    bytes,
    defaultPath: snapshotFileName(imageName, request.scale),
  })
}
