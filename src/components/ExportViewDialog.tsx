import { useEffect, useState } from 'react'
import type {
  SnapshotExportRequest,
  SnapshotLegendPosition,
  SnapshotScale,
} from '../lib/viewSnapshot'

const LEGEND_POSITIONS: {
  value: SnapshotLegendPosition
  label: string
}[] = [
  { value: 'top-left', label: 'Top left' },
  { value: 'top-right', label: 'Top right' },
  { value: 'bottom-left', label: 'Bottom left' },
  { value: 'bottom-right', label: 'Bottom right' },
]

export function ExportViewDialog(props: {
  scale: SnapshotScale
  onExport: (request: SnapshotExportRequest) => void
  onClose: () => void
}) {
  const { scale, onExport, onClose } = props
  const [includeOverlays, setIncludeOverlays] = useState(false)
  const [includeLegend, setIncludeLegend] = useState(false)
  const [includeScaleBar, setIncludeScaleBar] = useState(true)
  const [legendPosition, setLegendPosition] =
    useState<SnapshotLegendPosition>('top-right')

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const scaleLabel =
    scale === 1 ? 'Full size (100%)' : `${Math.round(scale * 100)}%`

  return (
    <div className="export-dialog-backdrop" onMouseDown={onClose}>
      <div
        className="export-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="export-dialog-header">
          <div>
            <strong id="export-dialog-title">Export View as PNG</strong>
            <span>{scaleLabel}</span>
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

        <div className="export-dialog-body">
          <label className="export-dialog-check">
            <input
              type="checkbox"
              checked={includeOverlays}
              onChange={(event) => setIncludeOverlays(event.target.checked)}
            />
            Include visible overlays
          </label>

          <label className="export-dialog-check">
            <input
              type="checkbox"
              checked={includeLegend}
              onChange={(event) => setIncludeLegend(event.target.checked)}
            />
            Include legend
          </label>

          <label className="export-dialog-check">
            <input
              type="checkbox"
              checked={includeScaleBar}
              onChange={(event) => setIncludeScaleBar(event.target.checked)}
            />
            Include scale bar
          </label>

          <fieldset className="export-dialog-position" disabled={!includeLegend}>
            <legend>Legend position</legend>
            <div>
              {LEGEND_POSITIONS.map((position) => (
                <label key={position.value}>
                  <input
                    type="radio"
                    name="legend-position"
                    value={position.value}
                    checked={legendPosition === position.value}
                    onChange={() => setLegendPosition(position.value)}
                  />
                  {position.label}
                </label>
              ))}
            </div>
          </fieldset>
        </div>

        <div className="export-dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() =>
              onExport({
                scale,
                includeOverlays,
                includeLegend,
                includeScaleBar,
                legendPosition,
              })
            }
          >
            Export
          </button>
        </div>
      </div>
    </div>
  )
}
