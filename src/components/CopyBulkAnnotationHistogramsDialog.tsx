import { useEffect, useMemo, useState } from 'react'

export type BulkHistogramImageOption = {
  paneId: string
  imageName: string
  channelNames: string[]
  initialChannels: number[]
  annotationCount: number
}

function selectionKey(paneId: string, channelIndex: number): string {
  return `${paneId}:${channelIndex}`
}

export function CopyBulkAnnotationHistogramsDialog(props: {
  images: BulkHistogramImageOption[]
  onCopy: (selection: Map<string, number[]>) => void
  onClose: () => void
}) {
  const { images, onCopy, onClose } = props
  const allKeys = useMemo(
    () =>
      images.flatMap((image) =>
        image.channelNames.map((_, channelIndex) =>
          selectionKey(image.paneId, channelIndex),
        ),
      ),
    [images],
  )
  const [selected, setSelected] = useState(
    () =>
      new Set(
        images.flatMap((image) =>
          image.initialChannels.map((channelIndex) =>
            selectionKey(image.paneId, channelIndex),
          ),
        ),
      ),
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const setImageSelected = (
    image: BulkHistogramImageOption,
    checked: boolean,
  ) => {
    setSelected((previous) => {
      const next = new Set(previous)
      image.channelNames.forEach((_, channelIndex) => {
        const key = selectionKey(image.paneId, channelIndex)
        if (checked) next.add(key)
        else next.delete(key)
      })
      return next
    })
  }

  const toggleChannel = (paneId: string, channelIndex: number) => {
    setSelected((previous) => {
      const next = new Set(previous)
      const key = selectionKey(paneId, channelIndex)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const submit = () => {
    const selection = new Map<string, number[]>()
    for (const image of images) {
      const channels = image.channelNames
        .map((_, channelIndex) => channelIndex)
        .filter((channelIndex) =>
          selected.has(selectionKey(image.paneId, channelIndex)),
        )
      if (channels.length > 0) selection.set(image.paneId, channels)
    }
    onCopy(selection)
  }

  return (
    <div className="export-dialog-backdrop" onMouseDown={onClose}>
      <div
        className="export-dialog copy-channels-dialog bulk-copy-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="bulk-copy-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="export-dialog-header">
          <div>
            <strong id="bulk-copy-dialog-title">
              Copy All Annotation Histograms
            </strong>
            <span>Select images and channels</span>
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
            <span>{images.length} images with annotations</span>
            <div>
              <button
                type="button"
                className="btn btn-compact"
                onClick={() => setSelected(new Set(allKeys))}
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

          <div className="bulk-copy-list">
            {images.map((image) => {
              const selectedCount = image.channelNames.filter((_, index) =>
                selected.has(selectionKey(image.paneId, index)),
              ).length
              const allSelected =
                image.channelNames.length > 0 &&
                selectedCount === image.channelNames.length
              return (
                <fieldset key={image.paneId} className="bulk-copy-image">
                  <legend>
                    <label>
                      <input
                        type="checkbox"
                        checked={allSelected}
                        ref={(input) => {
                          if (input) {
                            input.indeterminate =
                              selectedCount > 0 && !allSelected
                          }
                        }}
                        onChange={(event) =>
                          setImageSelected(image, event.target.checked)
                        }
                      />
                      <span title={image.imageName}>{image.imageName}</span>
                      <small>
                        {image.annotationCount}{' '}
                        {image.annotationCount === 1
                          ? 'annotation'
                          : 'annotations'}
                      </small>
                    </label>
                  </legend>
                  <div>
                    {image.channelNames.map((channelName, channelIndex) => (
                      <label
                        key={channelIndex}
                        className="export-dialog-check"
                        title={channelName}
                      >
                        <input
                          type="checkbox"
                          checked={selected.has(
                            selectionKey(image.paneId, channelIndex),
                          )}
                          onChange={() =>
                            toggleChannel(image.paneId, channelIndex)
                          }
                        />
                        {channelName}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )
            })}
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
            onClick={submit}
          >
            Copy
          </button>
        </div>
      </div>
    </div>
  )
}
