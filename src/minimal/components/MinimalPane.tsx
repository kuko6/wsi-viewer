import { useMinimalAnnotationImport } from '../useMinimalAnnotationImport'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IconFolderOpen } from '@tabler/icons-react'
import type { ImageSource } from '../../lib/loaders'
import { isGeoJsonFile } from '../../lib/geojson'
import {
  WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
  type PaneDropZone,
} from '../../types'
import type { MinimalPaneState } from '../model/paneState'
import type { MinimalViewportController, PanZoomViewState } from '../model/viewport'
import type { OmeLikeMetadata } from '../../lib/imageLoaders/types'
import type { MinimalPaneActions } from '../../types'
import { useMinimalAnnotations } from '../useMinimalAnnotations'
import { useMinimalChannels } from '../useMinimalChannels'
import { useMinimalPaneDragAndDrop } from '../useMinimalPaneDragAndDrop'
import { useMinimalWholeSlideSegmentation } from '../useMinimalWholeSlideSegmentation'
import { annotationDisplayGroupKey } from '../lib/annotationGroups'
import {
  importedSegmentationKind,
  type ImportedSegmentationDisplayMode,
} from '../lib/importedSegmentationAnnotations'
import {
  useMinimalSmartSegmentation,
  type SmartSegmentationPrompt,
} from '../useMinimalSmartSegmentation'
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
  paneActions: Omit<MinimalPaneActions, 'openImage'>
  onPaneDrop: (sourceId: string, zone: PaneDropZone) => void
  onDismissError: () => void
  registerViewportController: (
    controller: MinimalViewportController,
  ) => () => void
  onViewStateChange: (viewState: PanZoomViewState) => void
}) {
  const { pane } = props
  const {
    annotationListOpen,
    onAnnotationListOpenChange,
    onOpenToolChange,
    onToolDockHiddenChange,
    openTool,
    toolDockHidden,
  } = props
  const paneRef = useRef<HTMLElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const wholeSlideRunningRef = useRef(false)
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
    addSmartAnnotation,
    materializeWholeSlideNucleus,
    selectAnnotation,
    deleteAnnotation,
    deleteAnnotations,
    deleteAllAnnotations,
    annotateWholeImage,
    setAnnotationColor,
    renameAnnotation,
    previewAnnotationPoints,
    restoreAnnotationGeometry,
    commitAnnotationGeometry,
    canUndo,
    undo,
    canRedo,
    redo,
    exportAnnotations,
    importAnnotations,
    importSegmentation,
    discardWholeSlideNuclei,
  } = useMinimalAnnotations(pane.session)
  const wholeSlideSegmentation = useMinimalWholeSlideSegmentation(pane.session)
  const { annotationsImporting, annotationImportError, importAnnotationDocument, importDroppedFiles } =
    useMinimalAnnotationImport(
      pane.session,
      { importAnnotations, importSegmentation, discardWholeSlideNuclei },
      wholeSlideSegmentation.importAnnotations,
    )
  const [hiddenAnnotationGroupKeys, setHiddenAnnotationGroupKeys] = useState<
    ReadonlySet<string>
  >(() => new Set())
  const [importedDisplayModes, setImportedDisplayModes] = useState<
    ReadonlyMap<string, ImportedSegmentationDisplayMode>
  >(() => new Map())
  const materializedWholeSlideNuclei = useMemo(
    () =>
      annotations.filter(
        (annotation) =>
          annotation.collectionId === WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
      ),
    [annotations],
  )
  const wholeSlideNucleusCount =
    wholeSlideSegmentation.instanceCount +
    materializedWholeSlideNuclei.length
  const viewerAnnotations = useMemo(
    () =>
      annotations.filter((annotation) => {
        if (
          annotation.collectionId ===
          WHOLE_SLIDE_NUCLEI_COLLECTION_ID
        ) {
          return wholeSlideSegmentation.visible
        }
        const groupKey = annotationDisplayGroupKey(annotation)
        if (hiddenAnnotationGroupKeys.has(groupKey)) return false
        const mode = importedDisplayModes.get(groupKey) ?? 'both'
        return mode === 'both' ||
          importedSegmentationKind(annotation.collectionId) === mode
      }),
    [
      annotations,
      hiddenAnnotationGroupKeys,
      importedDisplayModes,
      wholeSlideSegmentation.visible,
    ],
  )
  const visibleChannelIndices = useMemo(
    () =>
      channels.channelsVisible.flatMap((visible, index) =>
        visible ? [index] : [],
      ),
    [channels.channelsVisible],
  )
  const smartSegmentation = useMinimalSmartSegmentation({
    session: pane.session,
    visibleChannelIndices,
    channelCount: channels.channels.length,
    onCommit: addSmartAnnotation,
  })
  const {
    busy: smartSegmentationBusy,
    globallyBusy: smartSegmentationGloballyBusy,
    run: runSmartSegmentationRequest,
  } = smartSegmentation
  useEffect(() => {
    const wasRunning = wholeSlideRunningRef.current
    wholeSlideRunningRef.current = wholeSlideSegmentation.running
    if (!wasRunning || wholeSlideSegmentation.running) return
    setAnnotationTool(null)
    onAnnotationListOpenChange(true)
  }, [
    onAnnotationListOpenChange,
    setAnnotationTool,
    wholeSlideSegmentation.running,
  ])
  const runSmartSegmentation = useCallback(
    (prompt: SmartSegmentationPrompt) => {
      if (smartSegmentationBusy || smartSegmentationGloballyBusy) return
      selectAnnotation(null)
      void runSmartSegmentationRequest(prompt)
    },
    [
      runSmartSegmentationRequest,
      selectAnnotation,
      smartSegmentationBusy,
      smartSegmentationGloballyBusy,
    ],
  )
  const selectAnnotationFromViewer = useCallback(
    (id: string | null) => {
      selectAnnotation(id)
      if (id === null) return

      // Committed annotations remain clickable while another tool surface is
      // open. Bring the complete annotation UI back for a direct canvas
      // selection so the selected document entry and its controls are visible.
      if (toolDockHidden) onToolDockHiddenChange(false)
      if (openTool !== 'annotations') {
        onOpenToolChange('annotations')
      }
      if (!annotationListOpen) {
        onAnnotationListOpenChange(true)
      }
    },
    [
      annotationListOpen,
      onAnnotationListOpenChange,
      onOpenToolChange,
      onToolDockHiddenChange,
      openTool,
      selectAnnotation,
      toolDockHidden,
    ],
  )
  const makeWholeSlideNucleusEditable = useCallback(
    (chunkId: string, instanceIndex: number, expectedOrdinal?: number) => {
      if (smartSegmentationBusy || smartSegmentationGloballyBusy) return null
      const nucleus = wholeSlideSegmentation.materializeInstance(
        chunkId,
        instanceIndex,
        expectedOrdinal,
      )
      return nucleus ? materializeWholeSlideNucleus(nucleus) : null
    },
    [
      materializeWholeSlideNucleus,
      smartSegmentationBusy,
      smartSegmentationGloballyBusy,
      wholeSlideSegmentation,
    ],
  )
  const selectWholeSlideNucleus = useCallback(
    (chunkId: string, instanceIndex: number) => {
      const id = makeWholeSlideNucleusEditable(chunkId, instanceIndex)
      if (id) selectAnnotationFromViewer(id)
    },
    [makeWholeSlideNucleusEditable, selectAnnotationFromViewer],
  )
  const setWholeSlideNucleiVisible = useCallback(
    (visible: boolean) => {
      wholeSlideSegmentation.setVisible(visible)
      if (
        !visible &&
        selectedAnnotationId &&
        materializedWholeSlideNuclei.some(
          (annotation) => annotation.id === selectedAnnotationId,
        )
      ) {
        selectAnnotation(null)
      }
    },
    [
      materializedWholeSlideNuclei,
      selectAnnotation,
      selectedAnnotationId,
      wholeSlideSegmentation,
    ],
  )
  const deleteAllVisibleAnnotations = useCallback(() => {
    // The store re-checks its live session-owned run token. This remains safe
    // even if a mirror starts work between the confirmation and this callback.
    if (!wholeSlideSegmentation.clear()) return
    deleteAllAnnotations()
  }, [deleteAllAnnotations, wholeSlideSegmentation])
  const paneDrag = useMinimalPaneDragAndDrop({
    paneId: pane.id,
    onPaneDrop: props.onPaneDrop,
  })
  // One action bundle for the chrome and context menu. openImage comes from
  // this pane's hidden file input; everything else is bound by the layout.
  const actions: MinimalPaneActions = useMemo(
    () => ({
      ...props.paneActions,
      openImage: () => fileInputRef.current?.click(),
    }),
    [props.paneActions],
  )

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
    setHiddenAnnotationGroupKeys(new Set())
    setImportedDisplayModes(new Map())
  }, [pane.session?.id])

  useEffect(() => {
    if (!selectedAnnotationId) return
    const selected = annotations.find(
      (annotation) => annotation.id === selectedAnnotationId,
    )
    if (!selected) return
    const groupKey = annotationDisplayGroupKey(selected)
    if (groupKey === WHOLE_SLIDE_NUCLEI_COLLECTION_ID) return
    setHiddenAnnotationGroupKeys((current) => {
      if (!current.has(groupKey)) return current
      const next = new Set(current)
      next.delete(groupKey)
      return next
    })
  }, [annotations, selectedAnnotationId])

  const setAnnotationGroupVisible = useCallback(
    (groupKey: string, visible: boolean) => {
      setHiddenAnnotationGroupKeys((current) => {
        const currentlyVisible = !current.has(groupKey)
        if (currentlyVisible === visible) return current
        const next = new Set(current)
        if (visible) next.delete(groupKey)
        else next.add(groupKey)
        return next
      })
      if (!visible && selectedAnnotationId) {
        const selected = annotations.find(
          (annotation) => annotation.id === selectedAnnotationId,
        )
        if (selected && annotationDisplayGroupKey(selected) === groupKey) {
          selectAnnotation(null)
        }
      }
    },
    [annotations, selectAnnotation, selectedAnnotationId],
  )

  const setImportedDisplayMode = useCallback(
    (groupKey: string, mode: ImportedSegmentationDisplayMode) => {
      setImportedDisplayModes((current) => {
        if ((current.get(groupKey) ?? 'both') === mode) return current
        const next = new Map(current)
        if (mode === 'both') next.delete(groupKey)
        else next.set(groupKey, mode)
        return next
      })
      if (selectedAnnotationId && mode !== 'both') {
        const selected = annotations.find(
          (annotation) => annotation.id === selectedAnnotationId,
        )
        if (
          selected &&
          annotationDisplayGroupKey(selected) === groupKey &&
          importedSegmentationKind(selected.collectionId) !== mode
        ) {
          selectAnnotation(null)
        }
      }
    },
    [annotations, selectAnnotation, selectedAnnotationId],
  )

  const deleteAnnotationGroup = useCallback(
    (groupKey: string, ids: readonly string[]) => {
      deleteAnnotations(ids)
      setHiddenAnnotationGroupKeys((current) => {
        if (!current.has(groupKey)) return current
        const next = new Set(current)
        next.delete(groupKey)
        return next
      })
    },
    [deleteAnnotations],
  )

  const exportAnnotationDocument = useCallback(async () => {
    setAnnotationExportError(null)
    setAnnotationsExporting(true)
    try {
      await exportAnnotations(
        pane.session?.fileName,
        wholeSlideSegmentation.exportAnnotations(),
      )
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
  }, [exportAnnotations, pane.session?.fileName, wholeSlideSegmentation])

  const openFiles = (files: FileList | File[]) => {
    const selected = Array.from(files)
    if (selected.length > 0) props.onOpenSources(selected)
  }

  const dropFiles = (files: FileList) => {
    const dropped = Array.from(files)
    if (dropped.length === 0) return
    const geoJsonFiles = dropped.filter(isGeoJsonFile)
    if (pane.session && !pane.loading && !pane.closing && geoJsonFiles.length > 0) {
      onToolDockHiddenChange(false)
      onOpenToolChange('annotations')
      onAnnotationListOpenChange(true)
      void importDroppedFiles(dropped)
      return
    }
    props.onOpenSources(dropped)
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
        dropFiles(event.dataTransfer.files)
      }}
    >
      <main className="minimal-stage">
        <MinimalVivViewer
          paneId={pane.id}
          session={pane.session}
          displayLoader={channels.displayLoader}
          initialViewState={pane.initialViewState}
          selections={channels.activeSelections}
          colors={channels.activeColors}
          contrastLimits={channels.activeContrastLimits}
          channelsVisible={channels.activeVisible}
          annotationTool={annotationTool}
          annotationEditingEnabled={
            props.active &&
            !pane.loading &&
            props.openTool === 'annotations' &&
            !props.toolDockHidden
          }
          smartSegmentationBusy={
            smartSegmentationBusy || smartSegmentationGloballyBusy
          }
          smartSegmentationPrompt={smartSegmentation.prompt}
          smartSegmentationError={smartSegmentation.error}
          annotations={viewerAnnotations}
          wholeSlideSegmentationChunks={wholeSlideSegmentation.chunks}
          wholeSlideSegmentationVisible={wholeSlideSegmentation.visible}
          onSelectWholeSlideNucleus={selectWholeSlideNucleus}
          selectedAnnotationId={selectedAnnotationId}
          onCreateAnnotation={addAnnotation}
          onSmartSegment={runSmartSegmentation}
          onSelectAnnotation={selectAnnotationFromViewer}
          onPreviewAnnotationPoints={previewAnnotationPoints}
          onRestoreAnnotationGeometry={restoreAnnotationGeometry}
          onCommitAnnotationGeometry={commitAnnotationGeometry}
          onDeleteAnnotation={deleteAnnotation}
          onSetAnnotationColor={setAnnotationColor}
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
          measurementSession={pane.session}
          fileName={pane.session?.fileName ?? null}
          loading={pane.loading}
          channels={channels}
          smartSegmentation={smartSegmentation}
          wholeSlideSegmentation={wholeSlideSegmentation}
          metadata={
            pane.session
              ? pane.session.metadata as OmeLikeMetadata
              : null
          }
          openTool={props.openTool}
          annotationListOpen={props.annotationListOpen}
          onAnnotationListOpenChange={props.onAnnotationListOpenChange}
          toolDockHidden={props.toolDockHidden}
          annotationTool={
            annotationTool === 'smart'
              ? 'click'
              : annotationTool ?? 'select'
          }
          onAnnotationToolChange={(tool) =>
            setAnnotationTool(
              tool === 'select' ? null : tool === 'click' ? 'smart' : tool,
            )
          }
          annotations={annotations}
          hiddenAnnotationGroupKeys={hiddenAnnotationGroupKeys}
          importedDisplayModes={importedDisplayModes}
          onImportedDisplayModeChange={setImportedDisplayMode}
          onAnnotationGroupVisibleChange={setAnnotationGroupVisible}
          onDeleteAnnotationGroup={deleteAnnotationGroup}
          wholeSlideNucleusCount={wholeSlideNucleusCount}
          onMaterializeWholeSlideNucleus={makeWholeSlideNucleusEditable}
          wholeSlideNucleiVisible={wholeSlideSegmentation.visible}
          onWholeSlideNucleiVisibleChange={setWholeSlideNucleiVisible}
          selectedAnnotationId={selectedAnnotationId}
          onSelectAnnotation={selectAnnotation}
          onDeleteAnnotation={deleteAnnotation}
          onDeleteAllAnnotations={deleteAllVisibleAnnotations}
          onAnnotateWholeImage={annotateWholeImage}
          onSetAnnotationColor={setAnnotationColor}
          onRenameAnnotation={renameAnnotation}
          annotationCanUndo={canUndo}
          onUndoAnnotation={undo}
          annotationCanRedo={canRedo}
          onRedoAnnotation={redo}
          annotationsExporting={annotationsExporting}
          annotationExportError={annotationExportError}
          onExportAnnotations={() => void exportAnnotationDocument()}
          annotationsImporting={annotationsImporting}
          annotationImportError={annotationImportError}
          onImportAnnotations={(file) => void importAnnotationDocument(file)}
          isAnchor={props.isAnchor}
          canLink={props.canLink}
          synchronized={props.synchronized}
          canClosePane={props.canClosePane}
          onOpenToolChange={props.onOpenToolChange}
          onToolDockHiddenChange={props.onToolDockHiddenChange}
          actions={actions}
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
            actions={actions}
          />
        )}
      </main>
    </section>
  )
}
