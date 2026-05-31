import type { PickedSegmentation } from '../types'
import { formatClassificationName } from '../lib/geojson'

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return '—'
  if (typeof v === 'number') {
    return Number.isInteger(v) ? v.toString() : v.toFixed(4)
  }
  if (typeof v === 'string') return v
  return JSON.stringify(v)
}

export function SegmentationInspector(props: {
  picked: PickedSegmentation
  onClose: () => void
}) {
  const { picked, onClose } = props
  const { source, cellIndex, nucleusIndex, properties } = picked
  const displayIndex = source === 'nucleus' && nucleusIndex !== null ? nucleusIndex : cellIndex
  const classification = properties.classification
  const measurements = properties.measurements

  // Everything that isn't already shown above (classification / measurements /
  // objectType) gets dumped at the bottom so nothing is hidden.
  const otherKeys = Object.keys(properties).filter(
    (k) => k !== 'classification' && k !== 'measurements' && k !== 'objectType',
  )

  return (
    <div className="seg-inspector">
      <div className="seg-inspector-header">
        <strong>
          {source === 'cell' ? 'Cell' : 'Nucleus'} #{displayIndex}
        </strong>
        <button
          type="button"
          className="seg-inspector-close"
          onClick={onClose}
          title="Close"
        >
          ×
        </button>
      </div>

      {properties.objectType && (
        <div className="seg-inspector-row">
          <span className="seg-inspector-key">Type</span>
          <span>{String(properties.objectType)}</span>
        </div>
      )}

      {classification && (
        <div className="seg-inspector-row">
          <span className="seg-inspector-key">Class</span>
          <span className="seg-inspector-class">
            {Array.isArray(classification.color) &&
              classification.color.length >= 3 && (
                <span
                  className="seg-inspector-swatch"
                  style={{
                    background: `rgb(${classification.color[0]}, ${classification.color[1]}, ${classification.color[2]})`,
                  }}
                />
              )}
            {classification.name
              ? formatClassificationName(classification.name) || classification.name
              : '(unnamed)'}
          </span>
        </div>
      )}

      {measurements && Object.keys(measurements).length > 0 && (
        <div className="seg-inspector-section">
          <div className="seg-inspector-section-title">Measurements</div>
          {Object.entries(measurements).map(([k, v]) => (
            <div key={k} className="seg-inspector-row">
              <span className="seg-inspector-key" title={k}>
                {k}
              </span>
              <span>{formatValue(v)}</span>
            </div>
          ))}
        </div>
      )}

      {otherKeys.length > 0 && (
        <details className="seg-inspector-section">
          <summary>Other properties</summary>
          {otherKeys.map((k) => (
            <div key={k} className="seg-inspector-row">
              <span className="seg-inspector-key" title={k}>
                {k}
              </span>
              <span>{formatValue(properties[k])}</span>
            </div>
          ))}
        </details>
      )}
    </div>
  )
}
