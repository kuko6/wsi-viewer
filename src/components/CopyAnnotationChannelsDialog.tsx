import { useEffect, useState } from 'react'

export function CopyAnnotationChannelsDialog(props: {
  title: string
  subtitle: string
  channelNames: string[]
  initialChannels: number[]
  onCopy: (channelIndices: number[]) => void
  onClose: () => void
}) {
  const {
    title,
    subtitle,
    channelNames,
    initialChannels,
    onCopy,
    onClose,
  } = props
  const [selected, setSelected] = useState(() => new Set(initialChannels))

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const toggleChannel = (channelIndex: number) => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(channelIndex)) {
        next.delete(channelIndex)
      } else {
        next.add(channelIndex)
      }
      return next
    })
  }

  return (
    <div className="export-dialog-backdrop" onMouseDown={onClose}>
      <div
        className="export-dialog copy-channels-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="copy-channels-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="export-dialog-header">
          <div>
            <strong id="copy-channels-dialog-title">{title}</strong>
            <span>{subtitle}</span>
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
          <div className="copy-channels-toolbar">
            <span>Select channels to copy</span>
            <div>
              <button
                type="button"
                className="btn btn-compact"
                onClick={() =>
                  setSelected(new Set(channelNames.map((_, index) => index)))
                }
              >
                All
              </button>
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => setSelected(new Set())}
              >
                None
              </button>
            </div>
          </div>
          <div className="copy-channels-list">
            {channelNames.map((channelName, channelIndex) => (
              <label
                key={channelIndex}
                className="export-dialog-check"
                title={channelName}
              >
                <input
                  type="checkbox"
                  checked={selected.has(channelIndex)}
                  onChange={() => toggleChannel(channelIndex)}
                />
                {channelName}
              </label>
            ))}
          </div>
        </div>

        <div className="export-dialog-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={selected.size === 0}
            onClick={() =>
              onCopy(
                Array.from(selected).sort(
                  (left, right) => left - right,
                ),
              )
            }
          >
            Copy
          </button>
        </div>
      </div>
    </div>
  )
}
