import type { ChannelHistogram } from './histogram'

export type AnnotationHistogramGroup = {
  imageName: string
  channelName: string | null
  annotations: {
    name: string
    histogram: ChannelHistogram
  }[]
}

export type AnnotationHistogramExporter = {
  imageName: string
  channelNames: string[]
  initialChannels: number[]
  annotationCount: number
  exportChannels: (
    channelIndices: number[],
  ) => Promise<AnnotationHistogramGroup[]>
}

function tsvCell(value: string): string {
  return value.replace(/[\t\r\n]+/g, ' ').trim()
}

function groupLabel(group: AnnotationHistogramGroup): string {
  const imageName = tsvCell(group.imageName)
  return group.channelName
    ? `${imageName} (${tsvCell(group.channelName)})`
    : imageName
}

// Each image/channel group starts with its own value column because panes may
// use different source types and histogram domains. The following columns are
// the counts for every annotation in that pane.
export function allAnnotationHistogramsToTsv(
  groups: AnnotationHistogramGroup[],
): string {
  const populated = groups.filter((group) => group.annotations.length > 0)
  if (populated.length === 0) return ''

  const header: string[] = []
  let rowCount = 0
  for (const group of populated) {
    header.push(groupLabel(group))
    rowCount = Math.max(
      rowCount,
      ...group.annotations.map(({ histogram }) => histogram.binCount),
    )
    for (const annotation of group.annotations) {
      header.push(tsvCell(annotation.name))
    }
  }

  const lines = [header.join('\t')]
  for (let row = 0; row < rowCount; row++) {
    const cells: (string | number)[] = []
    for (const group of populated) {
      const first = group.annotations[0]?.histogram
      if (!first || row >= first.binCount) {
        cells.push('')
      } else {
        const low = row * first.binWidth
        cells.push(Number.isInteger(first.binWidth) ? String(low) : low.toFixed(4))
      }
      for (const annotation of group.annotations) {
        cells.push(
          row < annotation.histogram.binCount
            ? annotation.histogram.bins[row]
            : '',
        )
      }
    }
    lines.push(cells.join('\t'))
  }
  return lines.join('\n')
}
