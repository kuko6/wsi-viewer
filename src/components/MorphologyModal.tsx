import { useEffect, useRef, useState } from 'react'
import type { MorphologyConfig, MorphologyOp } from '../lib/morphology'

const OPS: { id: MorphologyOp; label: string }[] = [
  { id: 'erode', label: 'Erode' },
  { id: 'dilate', label: 'Dilate' },
  { id: 'open', label: 'Open' },
  { id: 'close', label: 'Close' },
  { id: 'threshold', label: 'Threshold' },
]

const MAX_RADIUS = 10
const DEFAULT_WIDTH = 360
const DEFAULT_HEIGHT = 360
const MIN_WIDTH = 320
const MIN_HEIGHT = 280
// Debounce live-preview pushes so dragging a slider doesn't re-wrap the loader
// (and refetch tiles) on every intermediate value.
const PREVIEW_DEBOUNCE_MS = 120

type Props = {
  channelNames: string[]
  visibleChannels: boolean[]
  domainMax: number
  // uint8/uint16 round the threshold to whole numbers; float keeps fractions.
  integerValues: boolean
  // How many ops are already baked into the image (for the "(N applied)" label).
  appliedCount: number
  // Live preview of the in-progress op, drawn on top of the saved stack. Passing
  // null shows just the saved result (used when preview is off).
  onChange: (cfg: MorphologyConfig | null) => void
  // Bake the current op into the image so the next op stacks on its result.
  onSave: (cfg: MorphologyConfig) => void
  // Drop every baked op (and the preview) — back to the original.
  onReset: () => void
  // Close, discarding the unsaved preview (saved ops stay baked).
  onClose: () => void
}

export function MorphologyModal(props: Props) {
  const {
    channelNames,
    visibleChannels,
    domainMax,
    integerValues,
    appliedCount,
    onChange,
    onSave,
    onReset,
    onClose,
  } = props

  const firstVisible = visibleChannels.findIndex((v) => v)
  const defaultChannel = firstVisible >= 0 ? firstVisible : 0
  const [channel, setChannel] = useState(defaultChannel)
  const [op, setOp] = useState<MorphologyOp>('dilate')
  const [radius, setRadius] = useState(1)
  const [threshold, setThreshold] = useState(Math.round(domainMax / 2))
  // Master switch for the live preview. On by default; toggling off shows the
  // saved/original result so you can A/B against the in-progress op. Editing any
  // control turns it back on (you're configuring something you want to see).
  const [preview, setPreview] = useState(true)

  // Free-floating window position/size, mirroring HistogramModal.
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

  const buildConfig = (): MorphologyConfig => ({
    channel,
    op,
    radius: Math.max(1, Math.min(MAX_RADIUS, Math.round(radius))),
    threshold: integerValues ? Math.round(threshold) : threshold,
    domainMax,
  })

  // Debounced live preview — pushes the current config up whenever a control
  // changes (and once on open), or null when preview is off.
  useEffect(() => {
    const id = window.setTimeout(() => {
      onChange(
        preview
          ? {
              channel,
              op,
              radius: Math.max(1, Math.min(MAX_RADIUS, Math.round(radius))),
              threshold: integerValues ? Math.round(threshold) : threshold,
              domainMax,
            }
          : null,
      )
    }, PREVIEW_DEBOUNCE_MS)
    return () => window.clearTimeout(id)
  }, [preview, channel, op, radius, threshold, domainMax, integerValues, onChange])

  // ESC closes (keeps the saved stack, drops the unsaved preview).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  // Document-level handlers drive the window move/resize while a drag is active.
  useEffect(() => {
    const onMove = (ev: MouseEvent) => {
      const d = windowDragRef.current
      if (!d) return
      const dx = ev.clientX - d.startX
      const dy = ev.clientY - d.startY
      if (d.kind === 'move') {
        const maxX = window.innerWidth - 60
        const maxY = window.innerHeight - 24
        setPos({
          x: Math.min(maxX, Math.max(-(size.width - 60), d.startPosX + dx)),
          y: Math.min(maxY, Math.max(0, d.startPosY + dy)),
        })
      } else {
        setSize({
          width: Math.max(MIN_WIDTH, d.startW + dx),
          height: Math.max(MIN_HEIGHT, d.startH + dy),
        })
      }
    }
    const onUp = () => {
      if (windowDragRef.current) windowDragRef.current = null
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [size.width])

  const onHeaderMouseDown = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    e.preventDefault()
    windowDragRef.current = {
      kind: 'move',
      startX: e.clientX,
      startY: e.clientY,
      startPosX: pos.x,
      startPosY: pos.y,
    }
  }

  const onResizeHandleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    windowDragRef.current = {
      kind: 'resize',
      startX: e.clientX,
      startY: e.clientY,
      startW: size.width,
      startH: size.height,
    }
  }

  // Control edits re-enable the preview so you always see what you're tuning.
  const pickChannel = (v: number) => {
    setChannel(v)
    setPreview(true)
  }
  const pickOp = (v: MorphologyOp) => {
    setOp(v)
    setPreview(true)
  }
  const pickRadius = (v: number) => {
    setRadius(v)
    setPreview(true)
  }
  const pickThreshold = (v: number) => {
    setThreshold(v)
    setPreview(true)
  }

  // Bake the current op; then drop the preview so the view shows the saved
  // result cleanly (editing again re-enables the preview for the next op).
  const save = () => {
    onSave(buildConfig())
    setPreview(false)
  }

  const reset = () => {
    onReset()
    setChannel(defaultChannel)
    setOp('dilate')
    setRadius(1)
    setThreshold(Math.round(domainMax / 2))
    setPreview(false)
  }

  const isThreshold = op === 'threshold'
  const selectedHidden = !(visibleChannels[channel] ?? false)
  const canReset = appliedCount > 0 || preview

  return (
    <div
      className="histogram-window morphology-window"
      style={{ left: pos.x, top: pos.y, width: size.width, height: size.height }}
    >
      <div
        className="histogram-window-header"
        onMouseDown={onHeaderMouseDown}
        title="Drag to move"
      >
        <div className="histogram-modal-title">
          <strong>Morphology</strong>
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
              onChange={(e) => setPreview(e.target.checked)}
            />
            Live preview
          </label>
        </div>

        <div className="morphology-row">
          <label htmlFor="morphology-channel">Channel</label>
          <select
            id="morphology-channel"
            value={channel}
            onChange={(e) => pickChannel(Number(e.target.value))}
          >
            {channelNames.map((name, i) => (
              <option key={i} value={i}>
                {name}
                {!(visibleChannels[i] ?? false) ? ' (hidden)' : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="morphology-row">
          <label>Operation</label>
          <div
            className="segmentation-mode"
            role="radiogroup"
            aria-label="Morphological operation"
          >
            {OPS.map((o) => (
              <button
                key={o.id}
                type="button"
                role="radio"
                aria-checked={op === o.id}
                className={`segmentation-mode-btn${op === o.id ? ' active' : ''}`}
                onClick={() => pickOp(o.id)}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>

        {isThreshold ? (
          <div className="morphology-row">
            <label htmlFor="morphology-threshold">Threshold</label>
            <div className="contrast-row">
              <input
                id="morphology-threshold"
                className="contrast-input"
                type="number"
                min={0}
                max={domainMax}
                step={integerValues ? 1 : domainMax / 256}
                value={threshold}
                onChange={(e) => pickThreshold(Number(e.target.value))}
              />
              <input
                type="range"
                min={0}
                max={domainMax}
                step={integerValues ? 1 : domainMax / 256}
                value={Math.max(0, Math.min(domainMax, threshold))}
                onChange={(e) => pickThreshold(Number(e.target.value))}
              />
            </div>
          </div>
        ) : (
          <div className="morphology-row">
            <label htmlFor="morphology-radius">Radius</label>
            <div className="contrast-row">
              <input
                id="morphology-radius"
                className="contrast-input"
                type="number"
                min={1}
                max={MAX_RADIUS}
                step={1}
                value={radius}
                onChange={(e) => pickRadius(Number(e.target.value))}
              />
              <input
                type="range"
                min={1}
                max={MAX_RADIUS}
                step={1}
                value={Math.max(1, Math.min(MAX_RADIUS, radius))}
                onChange={(e) => pickRadius(Number(e.target.value))}
              />
            </div>
          </div>
        )}

        <div className="morphology-note">
          {!preview ? 'Preview off — showing the saved result. ' : ''}
          {selectedHidden
            ? 'This channel is hidden — enable it in the controls to see the result. '
            : ''}
          {isThreshold
            ? 'Threshold is pointwise (no tile seams). '
            : 'Neighborhood ops may show thin seams along tile edges. '}
          Save bakes the current op into the image so you can stack another;
          Reset restores the original.
        </div>

        <div className="morphology-actions">
          <button
            type="button"
            className="btn btn-compact"
            onClick={reset}
            disabled={!canReset}
          >
            Reset
          </button>
          <div style={{ flex: 1 }} />
          <button type="button" className="btn btn-compact" onClick={save}>
            Save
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
