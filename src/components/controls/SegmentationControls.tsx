import type {
  LoadedSegmentation,
  SegmentationClass,
  SegmentationColorMode,
  SegmentationFillMode,
  SegmentationMode,
} from '../../types'
import { hexToRgb, rgbToHex } from '../../lib/color'

const MAX_CLASS_ROWS = 64

export type SegmentationControlsProps = {
  segmentation: LoadedSegmentation | null
  segmentationVisible: boolean
  segmentationMode: SegmentationMode
  segmentationColorMode: SegmentationColorMode
  segmentationSingleColor: [number, number, number]
  segmentationClassOverrides: Record<
    string,
    [number, number, number]
  >
  segmentationClasses: SegmentationClass[]
  segmentationFillMode: SegmentationFillMode
  segmentationOpacity: number
  segmentationLoading: boolean
  segmentationError: string | null
  onToggleSegmentation: () => void
  onSetSegmentationMode: (mode: SegmentationMode) => void
  onSetSegmentationColorMode: (
    mode: SegmentationColorMode,
  ) => void
  onSetSegmentationSingleColor: (
    color: [number, number, number],
  ) => void
  onSetSegmentationClassOverride: (
    key: string,
    color: [number, number, number] | null,
  ) => void
  onSetSegmentationFillMode: (mode: SegmentationFillMode) => void
  onSetSegmentationOpacity: (opacity: number) => void
  onClearSegmentation: () => void
}

function SegmentationClassList(props: {
  classes: SegmentationClass[]
  overrides: Record<string, [number, number, number]>
  disabled: boolean
  onSet: (
    key: string,
    color: [number, number, number] | null,
  ) => void
}) {
  const { classes, overrides, disabled, onSet } = props
  const visible = classes.slice(0, MAX_CLASS_ROWS)
  const truncated = classes.length > MAX_CLASS_ROWS

  return (
    <div className="segmentation-classes">
      <div className="segmentation-classes-title">
        Classes{' '}
        <span>
          {truncated
            ? `${visible.length} of ${classes.length}`
            : `${classes.length}`}
        </span>
      </div>
      {visible.map((segmentationClass) => {
        const override = overrides[segmentationClass.key]
        const current = override ?? segmentationClass.color
        return (
          <div
            key={segmentationClass.key}
            className="segmentation-class-row"
          >
            <label
              className="color-swatch"
              style={{
                background: `rgb(${current[0]}, ${current[1]}, ${current[2]})`,
              }}
            >
              <input
                type="color"
                value={rgbToHex(current)}
                disabled={disabled}
                onChange={(event) =>
                  onSet(
                    segmentationClass.key,
                    hexToRgb(event.target.value),
                  )
                }
                aria-label={`Color for ${segmentationClass.name}`}
              />
            </label>
            <div className="segmentation-class-meta">
              <span
                className="segmentation-class-name"
                title={segmentationClass.name}
              >
                {segmentationClass.name}
              </span>
              <span className="segmentation-class-count">
                {segmentationClass.count.toLocaleString()}
              </span>
            </div>
          </div>
        )
      })}
      {truncated && (
        <div className="segmentation-classes-note">
          {classes.length - MAX_CLASS_ROWS} more classes hidden
          (long-tail).
        </div>
      )}
    </div>
  )
}

export function SegmentationControls({
  segmentation,
  segmentationVisible,
  segmentationMode,
  segmentationColorMode,
  segmentationSingleColor,
  segmentationClassOverrides,
  segmentationClasses,
  segmentationFillMode,
  segmentationOpacity,
  segmentationLoading,
  segmentationError,
  onToggleSegmentation,
  onSetSegmentationMode,
  onSetSegmentationColorMode,
  onSetSegmentationSingleColor,
  onSetSegmentationClassOverride,
  onSetSegmentationFillMode,
  onSetSegmentationOpacity,
  onClearSegmentation,
}: SegmentationControlsProps) {
  if (!segmentation && !segmentationLoading && !segmentationError) {
    return null
  }

  return (
    <div className="segmentation-panel">
      <div className="segmentation-header">
        <h3>Segmentation</h3>
        {segmentation && (
          <label className="segmentation-toggle">
            <input
              type="checkbox"
              checked={segmentationVisible}
              onChange={onToggleSegmentation}
            />
            Show
          </label>
        )}
      </div>
      {segmentation && (
        <>
          <div
            className="segmentation-meta"
            title={segmentation.fileName}
          >
            <strong>{segmentation.fileName}</strong>
            <span>
              {segmentation.featureCount.toLocaleString()} features
              {segmentation.nucleusCount > 0 && (
                <>
                  {' '}
                  | {segmentation.nucleusCount.toLocaleString()} with
                  nuclei
                </>
              )}{' '}
              | Load: {segmentation.loadTime.toFixed(0)} ms
            </span>
          </div>
          {segmentation.nucleusCount > 0 && (
            <div
              className="segmentation-mode"
              role="radiogroup"
              aria-label="Segmentation outlines"
            >
              {(['cell', 'nucleus', 'both'] as SegmentationMode[]).map(
                (mode) => (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={segmentationMode === mode}
                    className={`segmentation-mode-btn${
                      segmentationMode === mode ? ' active' : ''
                    }`}
                    onClick={() => onSetSegmentationMode(mode)}
                    disabled={!segmentationVisible}
                  >
                    {mode === 'cell'
                      ? 'Cell'
                      : mode === 'nucleus'
                        ? 'Nuclei'
                        : 'Both'}
                  </button>
                ),
              )}
            </div>
          )}
          <div
            className="segmentation-mode"
            role="radiogroup"
            aria-label="Segmentation color mode"
          >
            {(
              ['single', 'class', 'unique'] as SegmentationColorMode[]
            ).map((mode) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={segmentationColorMode === mode}
                className={`segmentation-mode-btn${
                  segmentationColorMode === mode ? ' active' : ''
                }`}
                onClick={() => onSetSegmentationColorMode(mode)}
                disabled={!segmentationVisible}
              >
                {mode === 'single'
                  ? 'Single'
                  : mode === 'class'
                    ? 'Class'
                    : 'Unique'}
              </button>
            ))}
          </div>

          {segmentationColorMode === 'single' && (
            <div className="segmentation-color-row">
              <label
                className="color-swatch"
                style={{
                  background: `rgb(${segmentationSingleColor[0]}, ${segmentationSingleColor[1]}, ${segmentationSingleColor[2]})`,
                }}
              >
                <input
                  type="color"
                  value={rgbToHex(segmentationSingleColor)}
                  disabled={!segmentationVisible}
                  onChange={(event) =>
                    onSetSegmentationSingleColor(
                      hexToRgb(event.target.value),
                    )
                  }
                  aria-label="Single outline color"
                />
              </label>
              <span>All outlines</span>
            </div>
          )}

          {segmentationColorMode === 'class' &&
            segmentationClasses.length > 0 && (
              <SegmentationClassList
                classes={segmentationClasses}
                overrides={segmentationClassOverrides}
                disabled={!segmentationVisible}
                onSet={onSetSegmentationClassOverride}
              />
            )}

          <div
            className="segmentation-mode"
            role="radiogroup"
            aria-label="Segmentation fill"
          >
            {(
              ['outline', 'filled'] as SegmentationFillMode[]
            ).map((mode) => (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={segmentationFillMode === mode}
                className={`segmentation-mode-btn${
                  segmentationFillMode === mode ? ' active' : ''
                }`}
                onClick={() => onSetSegmentationFillMode(mode)}
                disabled={!segmentationVisible}
              >
                {mode === 'outline' ? 'Outline' : 'Filled'}
              </button>
            ))}
          </div>

          <div className="segmentation-opacity">
            <label>
              Opacity
              <span>{Math.round(segmentationOpacity * 100)}%</span>
            </label>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={segmentationOpacity}
              disabled={!segmentationVisible}
              onChange={(event) =>
                onSetSegmentationOpacity(Number(event.target.value))
              }
            />
          </div>
          <div className="segmentation-actions">
            <button
              className="btn btn-compact"
              onClick={onClearSegmentation}
            >
              Clear
            </button>
          </div>
        </>
      )}
      {segmentationLoading && (
        <div className="loading">Loading segmentation...</div>
      )}
      {segmentationError && <div className="error">{segmentationError}</div>}
    </div>
  )
}
