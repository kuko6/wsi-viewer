import { useCallback, useEffect, useRef, useState } from 'react'
import { IconFolderOpen } from '@tabler/icons-react'
import type { ImageSource } from '../../lib/loaders'
import type { PaneDropZone } from '../../types'
import type { MinimalPaneState } from '../model/paneState'
import type { MinimalViewportController } from '../model/viewport'
import type { OmeLikeMetadata } from '../../lib/imageLoaders/types'
import { useMinimalAnnotations } from '../useMinimalAnnotations'
import { useMinimalChannels } from '../useMinimalChannels'
import { useMinimalPaneDragAndDrop } from '../useMinimalPaneDragAndDrop'
import { MinimalVivViewer } from './MinimalVivViewer'
import { MinimalPaneContextMenu } from './MinimalPaneContextMenu'
import {
  MinimalViewerChrome,
  type MinimalViewerTool,
} from './MinimalViewerChrome'

export function MinimalPane(props: {
  pane: MinimalPaneState
  active: boolean
  onActivate: () => void
  onOpenSources: (sources: ImageSource[]) => void
  onCloseImage: () => void
  openTool: MinimalViewerTool
  onOpenToolChange: (tool: MinimalViewerTool) => void
  annotationListOpen: boolean
  onAnnotationListOpenChange: (open: boolean) => void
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
  const paneRef = useRef<HTMLElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [contextMenuPoint, setContextMenuPoint] = useState<{
    x: number
    y: number
  } | null>(null)
  const [annotationsExporting, setAnnotationsExporting] = useState(false)
  const [annotationExportError, setAnnotationExportError] = useState<
    string | null
  >(null)
  const channels = useMinimalChannels(pane.session)
  const {
    tool: annotationTool,
    setTool: setAnnotationTool,
    annotations,
    selectedAnnotationId,
    addAnnotation,
    selectAnnotation,
    deleteAnnotation,
    setAnnotationColor,
    renameAnnotation,
    canUndo,
    undo,
    exportAnnotations,
  } = useMinimalAnnotations(pane.session)
  const paneDrag = useMinimalPaneDragAndDrop({
    paneId: pane.id,
    onPaneDrop: props.onPaneDrop,
  })

  // Only the active pane may own an annotation gesture. The floating chrome
  // follows pane activation, and hiding it must never leave an invisible
  // drawing mode intercepting the canvas.
  useEffect(() => {
    if (
      !props.active ||
      pane.loading ||
      props.openTool !== 'annotations' ||
      props.toolDockHidden
    ) {
      setAnnotationTool(null)
    }
  }, [pane.loading, props.active, props.openTool, props.toolDockHidden, setAnnotationTool])

  useEffect(() => {
    setAnnotationsExporting(false)
    setAnnotationExportError(null)
  }, [pane.session?.id])

  const exportAnnotationDocument = useCallback(async () => {
    setAnnotationExportError(null)
    setAnnotationsExporting(true)
    try {
      await exportAnnotations(pane.session?.fileName)
    } catch (error) {
      console.error('Unable to export annotations', error)
      setAnnotationExportError(
        error instanceof Error
          ? error.message
          : 'Could not save the annotation file.',
      )
    } finally {
      setAnnotationsExporting(false)
    }
  }, [exportAnnotations, pane.session?.fileName])

  const openFiles = (files: FileList | File[]) => {
    const selected = Array.from(files)
    if (selected.length > 0) props.onOpenSources(selected)
  }

  const closeContextMenu = useCallback((restoreFocus = false) => {
    setContextMenuPoint(null)
    if (restoreFocus) {
      requestAnimationFrame(() => paneRef.current?.focus())
    }
  }, [])

  useEffect(() => {
    if (!props.active || pane.closing) setContextMenuPoint(null)
  }, [pane.closing, props.active])

  const openContextMenu = (x: number, y: number) => {
    props.onActivate()
    // Avoid showing two copies of the same pane options. The sticky Channels
    // drawer is deliberately left open and keeps following the active pane.
    if (props.openTool === 'pane') props.onOpenToolChange(null)
    setContextMenuPoint({ x, y })
  }

  return (
    <section
      ref={paneRef}
      className={`minimal-pane${props.active ? ' active' : ''}`}
      tabIndex={-1}
      onPointerDown={props.onActivate}
      onContextMenu={(event) => {
        event.preventDefault()
        openContextMenu(event.clientX, event.clientY)
      }}
      onKeyDown={(event) => {
        if (
          event.key !== 'ContextMenu' &&
          !(event.shiftKey && event.key === 'F10')
        ) {
          return
        }
        event.preventDefault()
        const rect = event.currentTarget.getBoundingClientRect()
        openContextMenu(rect.left + 24, rect.top + 40)
      }}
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
          annotationTool={annotationTool}
          annotations={annotations}
          selectedAnnotationId={selectedAnnotationId}
          onCreateAnnotation={addAnnotation}
          onSelectAnnotation={selectAnnotation}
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
          multiple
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
            <span>Choose one or more files, or drop them here</span>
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
          metadata={
            pane.session
              ? pane.session.metadata as OmeLikeMetadata
              : null
          }
          openTool={props.openTool}
          annotationListOpen={props.annotationListOpen}
          onAnnotationListOpenChange={props.onAnnotationListOpenChange}
          toolDockHidden={props.toolDockHidden}
          annotationTool={annotationTool ?? 'select'}
          onAnnotationToolChange={(tool) =>
            setAnnotationTool(tool === 'freehand' ? 'freehand' : null)
          }
          annotations={annotations}
          selectedAnnotationId={selectedAnnotationId}
          onSelectAnnotation={selectAnnotation}
          onDeleteAnnotation={deleteAnnotation}
          onSetAnnotationColor={setAnnotationColor}
          onRenameAnnotation={renameAnnotation}
          annotationCanUndo={canUndo}
          onUndoAnnotation={undo}
          annotationsExporting={annotationsExporting}
          annotationExportError={annotationExportError}
          onExportAnnotations={() => void exportAnnotationDocument()}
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
        {contextMenuPoint && (
          <MinimalPaneContextMenu
            point={contextMenuPoint}
            loading={pane.loading}
            hasImage={pane.session !== null}
            isAnchor={props.isAnchor}
            canLink={props.canLink}
            synchronized={props.synchronized}
            canClosePane={props.canClosePane}
            onClose={closeContextMenu}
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
        )}
      </main>
    </section>
  )
}
