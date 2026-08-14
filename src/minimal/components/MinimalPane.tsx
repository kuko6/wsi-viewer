import { useRef } from 'react'
import { IconFolderOpen } from '@tabler/icons-react'
import type { ImageSource } from '../../lib/loaders'
import type { PaneDropZone } from '../../types'
import type { MinimalPaneState } from '../model/paneState'
import type { MinimalViewportController } from '../model/viewport'
import { useMinimalChannels } from '../useMinimalChannels'
import { useMinimalPaneDragAndDrop } from '../useMinimalPaneDragAndDrop'
import { MinimalVivViewer } from './MinimalVivViewer'
import {
  MinimalViewerChrome,
  type MinimalViewerTool,
} from './MinimalViewerChrome'

export function MinimalPane(props: {
  pane: MinimalPaneState
  active: boolean
  onActivate: () => void
  onOpenSource: (source: ImageSource) => void
  onCloseImage: () => void
  openTool: MinimalViewerTool
  onOpenToolChange: (tool: MinimalViewerTool) => void
  toolDockHidden: boolean
  onToolDockHiddenChange: (hidden: boolean) => void
  isAnchor: boolean
  canLink: boolean
  synchronized: boolean
  canClosePane: boolean
  onSplitRight: () => void
  onSplitBelow: () => void
  onMirror: () => void
  onSetAnchor: () => void
  onMatchToAnchor: () => void
  onToggleSynchronized: () => void
  onClosePane: () => void
  onPaneDrop: (sourceId: string, zone: PaneDropZone) => void
  onDismissError: () => void
  registerViewportController: (
    controller: MinimalViewportController,
  ) => () => void
  onViewStateChange: (viewState: object) => void
}) {
  const { pane } = props
  const fileInputRef = useRef<HTMLInputElement>(null)
  const channels = useMinimalChannels(pane.session)
  const paneDrag = useMinimalPaneDragAndDrop({
    paneId: pane.id,
    onPaneDrop: props.onPaneDrop,
  })

  const openFiles = (files: FileList | File[]) => {
    const file = files[0]
    if (file) props.onOpenSource(file)
  }

  return (
    <section
      className={`minimal-pane${props.active ? ' active' : ''}`}
      onPointerDown={props.onActivate}
      onDragOver={(event) => {
        if (paneDrag.onPaneDragOver(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={paneDrag.onPaneDragLeave}
      onDrop={(event) => {
        if (paneDrag.onPaneDrop(event)) return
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
          registerViewportController={props.registerViewportController}
          onViewStateChange={props.onViewStateChange}
        />
        {(pane.session || pane.loading) && (
          <div
            className={[
              'minimal-image-label',
              props.active ? 'active' : '',
              props.isAnchor ? 'anchor' : '',
              paneDrag.isDragSource ? 'dragging' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-live="polite"
            draggable
            title="Drag to move pane"
            onDragStart={paneDrag.onLabelDragStart}
            onDragEnd={paneDrag.onLabelDragEnd}
          >
            <span className="minimal-active-dot" aria-hidden="true" />
            <span className="minimal-image-name">
              {pane.session?.fileName ?? 'Opening image…'}
            </span>
          </div>
        )}
        {paneDrag.dropZone && (
          <div className="minimal-pane-drop-overlay" aria-hidden="true">
            <div
              className={`minimal-pane-drop-preview ${paneDrag.dropZone}`}
            />
          </div>
        )}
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
            <IconFolderOpen aria-hidden="true" size={22} stroke={1.5} />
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
        <MinimalViewerChrome
          active={props.active && !pane.closing}
          sessionId={pane.session?.id ?? null}
          fileName={pane.session?.fileName ?? null}
          loading={pane.loading}
          channels={channels}
          openTool={props.openTool}
          toolDockHidden={props.toolDockHidden}
          isAnchor={props.isAnchor}
          canLink={props.canLink}
          synchronized={props.synchronized}
          canClosePane={props.canClosePane}
          onOpenToolChange={props.onOpenToolChange}
          onToolDockHiddenChange={props.onToolDockHiddenChange}
          onOpenImage={() => fileInputRef.current?.click()}
          onCloseImage={props.onCloseImage}
          onSplitRight={props.onSplitRight}
          onSplitBelow={props.onSplitBelow}
          onMirror={props.onMirror}
          onSetAnchor={props.onSetAnchor}
          onMatchToAnchor={props.onMatchToAnchor}
          onToggleSynchronized={props.onToggleSynchronized}
          onClosePane={props.onClosePane}
        />
      </main>
    </section>
  )
}
