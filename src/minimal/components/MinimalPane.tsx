import { useRef } from 'react'
import type { ImageSource } from '../../lib/loaders'
import type { MinimalPaneState } from '../model/paneState'
import { useMinimalChannels } from '../useMinimalChannels'
import { ChannelPanel } from './ChannelPanel'
import { MinimalVivViewer } from './MinimalVivViewer'

export function MinimalPane(props: {
  pane: MinimalPaneState
  active: boolean
  onActivate: () => void
  onOpenSource: (source: ImageSource) => void
  onCloseImage: () => void
  onDismissError: () => void
  onViewStateChange: (viewState: object) => void
}) {
  const { pane } = props
  const fileInputRef = useRef<HTMLInputElement>(null)
  const channels = useMinimalChannels(pane.session)

  const openFiles = (files: FileList | File[]) => {
    const file = files[0]
    if (file) props.onOpenSource(file)
  }

  return (
    <section
      className={`minimal-pane${props.active ? ' active' : ''}`}
      onPointerDown={props.onActivate}
      onDragOver={(event) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={(event) => {
        event.preventDefault()
        props.onActivate()
        openFiles(event.dataTransfer.files)
      }}
    >
      <main className="minimal-stage">
        <MinimalVivViewer
          paneId={pane.id}
          session={pane.session}
          initialViewState={pane.initialViewState}
          selections={channels.activeSelections}
          colors={channels.activeColors}
          contrastLimits={channels.activeContrastLimits}
          channelsVisible={channels.activeVisible}
          onViewStateChange={props.onViewStateChange}
        />
        <header className="minimal-toolbar">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
          >
            Open image
          </button>
          <button
            type="button"
            disabled={!pane.session}
            onClick={props.onCloseImage}
          >
            Close
          </button>
          {pane.session && (
            <div className="minimal-file-summary">
              <strong>{pane.session.fileName}</strong>
              <span>{pane.session.loadTime.toFixed(0)} ms</span>
            </div>
          )}
          {pane.loading && <span className="minimal-status">Opening…</span>}
        </header>
        <input
          ref={fileInputRef}
          className="minimal-file-input"
          type="file"
          accept=".tif,.tiff,.ome.tif,.ome.tiff,.png,.jpg,.jpeg,.svs,.ndpi,.mrxs,.scn,.bif,.czi,.dcm"
          onChange={(event) => {
            if (event.currentTarget.files) {
              openFiles(event.currentTarget.files)
            }
            event.currentTarget.value = ''
          }}
        />
        {!pane.session && !pane.loading && (
          <button
            type="button"
            className="minimal-empty-state"
            onClick={() => fileInputRef.current?.click()}
          >
            <strong>Open a microscopy image</strong>
            <span>Choose a file or drop it here</span>
          </button>
        )}
        {pane.error && (
          <div className="minimal-error" role="alert">
            <strong>Could not open image</strong>
            <span>{pane.error}</span>
            <button type="button" onClick={props.onDismissError}>
              Dismiss
            </button>
          </div>
        )}
      </main>
      {pane.session && <ChannelPanel controls={channels} />}
    </section>
  )
}
