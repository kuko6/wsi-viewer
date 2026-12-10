import { isAnnotationDataFile, useAnnotationImport } from '../useAnnotationImport'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IconFolderOpen } from '@tabler/icons-react'
import type { ImageSource } from '../../lib/loaders'
import {
  WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
  type PaneDropZone,
} from '../../types'
import type { PaneState } from '../model/paneState'
import type { ViewportController, PanZoomViewState } from '../model/viewport'
import type { OmeLikeMetadata } from '../../lib/imageLoaders/types'
import type { PaneActions, SegmentationMode } from '../../types'
import { useAnnotations } from '../useAnnotations'
import { useChannels } from '../useChannels'
import { usePaneDragAndDrop } from '../usePaneDragAndDrop'
import { useWholeSlideSegmentation } from '../useWholeSlideSegmentation'
import { useAnnotationDisplay } from '../useAnnotationDisplay'
import {
  annotationClassKey,
  annotationGroupKey,
  annotationVisibleInDisplay,
} from '../model/annotationDisplay'
import {
  useSmartSegmentation,
  type SmartSegmentationPrompt,
} from '../useSmartSegmentation'
import { SlideViewer } from './SlideViewer'
import { PaneMenuPopup } from './PaneMenuPopup'
import { ClassLegend } from './ClassLegend'
import { AnnotationMeasurementDetails } from './AnnotationMeasurementDetails'
import { TabBar, type TabBarTab } from './TabBar'
import { displayTypeOptions } from '../lib/displayTypeOptions'
import { ANNOTATION_FILE_ACCEPT, IMAGE_FILE_ACCEPT } from '../lib/imageFileAccept'
import {
  ViewerChrome,
  type ViewerTool,
} from './ViewerChrome'

export function Pane(props: {
  pane: PaneState
  // Whether this pane may hold a viewer. Without one it keeps its session and
  // all pane state, it just renders nothing and reads no pixels. Any pane on
  // screen is live, and nothing that is lost with the viewer needs keeping: a
  // drawing in progress is already discarded when the pane loses focus.
  viewerLive: boolean
  // Every tab of this pane's split when it is the front tab, otherwise empty.
  tabs: readonly TabBarTab[]
  tabScroll: Map<string, number>
  onSelectTab: (paneId: string) => void
  onCloseTab: (paneId: string) => void
  onTabDrop: (sourceId: string, index: number) => void
  active: boolean
  onActivate: () => void
  onOpenSources: (sources: ImageSource[]) => void
  openTool: ViewerTool
  onOpenToolChange: (tool: ViewerTool) => void
  annotationListOpen: boolean
  onAnnotationListOpenChange: (open: boolean) => void
  isAnchor: boolean
  canLink: boolean
  synchronized: boolean
  canClosePane: boolean
  // This split fills the split area / there are other splits to cover.
  maximized: boolean
  canMaximize: boolean
  paneActions: Omit<PaneActions, 'openImage'>
  onPaneDrop: (sourceId: string, zone: PaneDropZone) => void
  onDismissError: () => void
  registerViewportController: (
    controller: ViewportController,
  ) => () => void
  onViewStateChange: (viewState: PanZoomViewState) => void
}) {
  const { pane } = props
  const {
    annotationListOpen,
    onAnnotationListOpenChange,
    onOpenToolChange,
    openTool,
  } = props
  const paneRef = useRef<HTMLElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const geoJsonInputRef = useRef<HTMLInputElement>(null)
  const wholeSlideRunningRef = useRef(false)
  const [contextMenuPoint, setContextMenuPoint] = useState<{
    x: number
    y: number
  } | null>(null)
  // The tab bar's split menu: the same pane actions plus "Display as".
  const [tabMenu, setTabMenu] = useState<{
    point: { x: number; y: number }
    trigger: HTMLElement
  } | null>(null)
  const tabMenuTriggerRef = useRef<HTMLElement | null>(null)
  const [annotationsExporting, setAnnotationsExporting] = useState(false)
  const [annotationExportError, setAnnotationExportError] = useState<
    string | null
  >(null)
  const channels = useChannels(pane.session, props.viewerLive)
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
    importCellClasses,
    discardWholeSlideNuclei,
  } = useAnnotations(pane.session)
  const wholeSlideSegmentation = useWholeSlideSegmentation(pane.session)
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
  const annotationDisplay = useAnnotationDisplay({
    sessionId: pane.session?.id ?? null,
    annotations,
    wholeSlideNucleusCount,
    selectedAnnotationId,
    selectAnnotation,
  })
  const {
    actions: annotationDisplayActions,
    legendAvailable,
    legendGroup,
    legendHidden,
    setLegendHidden,
    viewerAnnotations,
  } = annotationDisplay
  const {
    annotationsImporting,
    annotationImportError,
    annotationImportNotice,
    importAnnotationDocument,
    importCellClassFile,
    importDroppedFiles,
  } = useAnnotationImport(
    pane.session,
    { importAnnotations, importSegmentation, importCellClasses, discardWholeSlideNuclei },
    wholeSlideSegmentation.importAnnotations,
    // Show what a class file did: this split colors the group by class, with
    // every class visible (hidden classes are keyed by color, and new classes
    // may reuse an old color).
    (groupKey) => annotationDisplayActions.updateGroup(groupKey, {
      colorBy: 'class',
      hidden: false,
      hiddenClasses: new Set(),
    }),
  )
  const classLegendOption = useMemo(
    () =>
      legendAvailable
        ? {
            visible: !legendHidden,
            onToggle: () => setLegendHidden((hidden) => !hidden),
          }
        : null,
    [legendAvailable, legendHidden, setLegendHidden],
  )
  // The pane menus' Segmentation submenu: Show, Filled and Hide for every
  // imported segmentation in this pane at once (usually there is one), as
  // its display settings and eye would set them. Show only lists imports
  // with both cells and nuclei; the others have nothing to choose.
  const annotationGroups = annotationDisplay.groups
  const segmentationOption = useMemo(() => {
    const imported = annotationGroups.filter((view) => view.group.kind === 'imported')
    if (imported.length === 0) return null
    const paired = imported.filter((view) => view.cellCount > 0 && view.nucleusCount > 0)
    const shows = new Set(paired.map((view) => view.display.show))
    return {
      show: paired.length === 0 ? undefined : shows.size === 1 ? [...shows][0] : null,
      filled: imported.every((view) => view.display.style === 'filled'),
      hidden: imported.every((view) => view.display.hidden),
      onShowChange: (show: SegmentationMode) => {
        for (const view of paired) annotationDisplayActions.updateGroup(view.group.key, { show })
      },
      onFilledChange: (filled: boolean) => {
        const style = filled ? 'filled' : 'outline'
        for (const view of imported) annotationDisplayActions.updateGroup(view.group.key, { style })
      },
      onHiddenChange: (hidden: boolean) => {
        for (const view of imported) annotationDisplayActions.setGroupVisible(view.group.key, !hidden)
      },
    }
  }, [annotationDisplayActions, annotationGroups])
  const visibleChannelIndices = useMemo(
    () =>
      channels.channelsVisible.flatMap((visible, index) =>
        visible ? [index] : [],
      ),
    [channels.channelsVisible],
  )
  const smartSegmentation = useSmartSegmentation({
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
  // A new whole image run shows its nuclei even where the previous run's were
  // hidden, as fresh results should be seen.
  useEffect(() => {
    if (!wholeSlideSegmentation.running) return
    annotationDisplayActions.setGroupVisible(WHOLE_SLIDE_NUCLEI_COLLECTION_ID, true)
  }, [annotationDisplayActions, wholeSlideSegmentation.running])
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
  // Closing the measurements card hides it until the next selection. Every
  // selection the user makes (on the slide or in the list) shows it again,
  // even of the annotation already selected, which leaves the id unchanged.
  const [measurementsClosedFor, setMeasurementsClosedFor] = useState<
    string | null
  >(null)
  const selectAnnotationFromList = useCallback(
    (id: string | null) => {
      setMeasurementsClosedFor(null)
      selectAnnotation(id)
    },
    [selectAnnotation],
  )
  const selectAnnotationFromViewer = useCallback(
    (id: string | null) => {
      setMeasurementsClosedFor(null)
      selectAnnotation(id)
      if (id === null) return

      // Committed annotations remain clickable while another tool surface is
      // open. Bring the complete annotation UI back for a direct canvas
      // selection so the selected document entry and its controls are visible.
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
      openTool,
      selectAnnotation,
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
  // Whole image nuclei are shown or hidden per split, like every other
  // annotation group (mirrors share the nuclei, not their visibility). Hiding
  // also deselects a hidden editable nucleus (the display hook's commit).
  const wholeSlideNucleiVisible = !annotationDisplay.modelGroup.display.hidden
  const setWholeSlideNucleiVisible = useCallback(
    (visible: boolean) =>
      annotationDisplayActions.setGroupVisible(
        WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
        visible,
      ),
    [annotationDisplayActions],
  )
  const deleteAllVisibleAnnotations = useCallback(() => {
    // The store re-checks its live session-owned run token. This remains safe
    // even if a mirror starts work between the confirmation and this callback.
    if (!wholeSlideSegmentation.clear()) return
    deleteAllAnnotations()
  }, [deleteAllAnnotations, wholeSlideSegmentation])
  const paneDrag = usePaneDragAndDrop({
    tabCount: props.tabs.length,
    onPaneDrop: props.onPaneDrop,
  })
  // One action bundle for the chrome and context menu. openImage comes from
  // this pane's hidden file input; everything else is bound by the layout.
  const actions: PaneActions = useMemo(
    () => ({
      ...props.paneActions,
      openImage: () => fileInputRef.current?.click(),
    }),
    [props.paneActions],
  )

  // Only the active pane may own an annotation gesture. The floating chrome
  // follows pane activation, and closing the Annotations inspector must never
  // leave an invisible drawing mode intercepting the canvas.
  useEffect(() => {
    if (!props.active || pane.loading || props.openTool !== 'annotations') {
      setAnnotationTool(null)
    }
  }, [pane.loading, props.active, props.openTool, setAnnotationTool])

  useEffect(() => {
    setAnnotationsExporting(false)
    setAnnotationExportError(null)
  }, [pane.session?.id])

  const deleteAnnotationGroup = useCallback(
    (groupKey: string, ids: readonly string[]) => {
      deleteAnnotations(ids)
      // Undo restores the group; bring it back visible, as it was drawn.
      annotationDisplayActions.setGroupVisible(groupKey, true)
    },
    [annotationDisplayActions, deleteAnnotations],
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
    const annotationFiles = dropped.filter(isAnnotationDataFile)
    if (pane.session && !pane.loading && !pane.closing && annotationFiles.length > 0) {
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
    if (!props.active || pane.closing) {
      setContextMenuPoint(null)
      setTabMenu(null)
    }
  }, [pane.closing, props.active])

  const closeTabMenu = useCallback((restoreFocus = false) => {
    const trigger = tabMenuTriggerRef.current
    tabMenuTriggerRef.current = null
    setTabMenu(null)
    if (restoreFocus && trigger) requestAnimationFrame(() => trigger.focus())
  }, [])

  const toggleTabMenu = (trigger: HTMLElement) => {
    if (tabMenu) {
      setTabMenu(null)
      return
    }
    props.onActivate()
    setContextMenuPoint(null)
    // Right-aligned under the button; the menu flips to stay in the window.
    const bounds = trigger.getBoundingClientRect()
    tabMenuTriggerRef.current = trigger
    setTabMenu({
      point: { x: bounds.right, y: bounds.bottom + 4 },
      trigger,
    })
  }

  const importAnnotationsOption = useMemo(
    () =>
      pane.session
        ? {
            disabled:
              pane.loading ||
              annotationsImporting ||
              annotationsExporting ||
              wholeSlideSegmentation.running,
            onImport: () => geoJsonInputRef.current?.click(),
          }
        : null,
    [
      annotationsExporting,
      annotationsImporting,
      pane.loading,
      pane.session,
      wholeSlideSegmentation.running,
    ],
  )

  // The class legend folded to its header; this pane stays mounted, so the
  // choice holds across tab and focus changes.
  const [legendCollapsed, setLegendCollapsed] = useState(false)
  // The focused split's selected annotation, measured in the bottom-left
  // corner (measurementsClosedFor, declared with the selection handlers).
  const selectedAnnotation = useMemo(
    () =>
      selectedAnnotationId === null
        ? null
        : annotations.find((annotation) => annotation.id === selectedAnnotationId) ??
          null,
    [annotations, selectedAnnotationId],
  )
  const showMeasurements = Boolean(
    props.active &&
      pane.session &&
      !pane.loading &&
      selectedAnnotation &&
      measurementsClosedFor !== selectedAnnotation.id,
  )
  const showLegend = Boolean(legendGroup && pane.session && !pane.loading)
  // The legend row under the pointer or keyboard focus: its class stands out
  // on the slide while every other annotation fades.
  const [legendHoverClass, setLegendHoverClass] = useState<string | null>(null)
  const highlightedAnnotations = useMemo(() => {
    if (!legendHoverClass || !showLegend || !legendGroup) return null
    const groupKey = legendGroup.group.key
    // Drawn from every annotation, not only the shown ones, so pointing at a
    // hidden class still shows where its cells are (a peek, like hovering a
    // shown one). The group's other filters (Cells/Nuclei) still apply.
    const display = legendGroup.display.hiddenClasses.has(legendHoverClass)
      ? { ...legendGroup.display, hiddenClasses: new Set<string>() }
      : legendGroup.display
    const members = annotations.filter((annotation) =>
      annotationGroupKey(annotation) === groupKey &&
      annotationClassKey(annotation) === legendHoverClass &&
      annotationVisibleInDisplay(annotation, display),
    )
    // An empty class (e.g. every member filtered out by Cells/Nuclei) has
    // nothing to pick out: fading the rest for it would only hide them.
    return members.length > 0 ? members : null
  }, [annotations, legendGroup, legendHoverClass, showLegend])

  const displayTypeChoices = useMemo(
    () => displayTypeOptions(channels.sourcePixelType),
    [channels.sourcePixelType],
  )
  const { setDisplayType } = channels

  const openContextMenu = (x: number, y: number) => {
    props.onActivate()
    // Avoid showing two copies of the same pane options. The sticky Channels
    // drawer is deliberately left open and keeps following the active pane.
    if (props.openTool === 'pane') props.onOpenToolChange(null)
    setTabMenu(null)
    setContextMenuPoint({ x, y })
  }

  return (
    <section
      ref={paneRef}
      className={`app-pane${props.active ? ' active' : ''}`}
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
        openContextMenu(rect.left + 24, rect.top + 48)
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
      <TabBar
        tabs={props.tabs}
        scrollMemory={props.tabScroll}
        activeTabId={pane.id}
        focused={props.active}
        anchor={props.isAnchor && props.canLink}
        draggingTabId={paneDrag.draggingTabId}
        menuOpen={tabMenu !== null}
        onSelectTab={props.onSelectTab}
        onCloseTab={props.onCloseTab}
        onTabDragStart={paneDrag.onTabDragStart}
        onTabDragEnd={paneDrag.onTabDragEnd}
        onTabDrop={props.onTabDrop}
        onTabsDragOver={paneDrag.clearDropTarget}
        onOpenImage={actions.openImage}
        onOpenMenu={toggleTabMenu}
        maximized={props.maximized}
        canMaximize={props.canMaximize}
        onToggleMaximized={actions.toggleMaximized}
      />
      <main className="app-stage">
        {props.viewerLive && (
          <SlideViewer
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
              props.openTool === 'annotations'
            }
            smartSegmentationBusy={
              smartSegmentationBusy || smartSegmentationGloballyBusy
            }
            smartSegmentationPrompt={smartSegmentation.prompt}
            smartSegmentationError={smartSegmentation.error}
            annotations={viewerAnnotations}
            annotationStyleResolver={annotationDisplay.styleResolver}
            highlightedAnnotations={highlightedAnnotations}
            wholeSlideSegmentationChunks={wholeSlideSegmentation.chunks}
            wholeSlideSegmentationVisible={wholeSlideNucleiVisible}
            wholeSlideSegmentationDisplay={annotationDisplay.modelGroup.display}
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
        )}
        {paneDrag.dropZone && (
          <div className="app-pane-drop-overlay" aria-hidden="true">
            <div
              className={`app-pane-drop-preview ${paneDrag.dropZone}`}
            />
          </div>
        )}
        {/* The pane menus' Import segmentation… picker. */}
        <input
          ref={geoJsonInputRef}
          className="app-file-input"
          type="file"
          accept={ANNOTATION_FILE_ACCEPT}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (!file) return
            // Show where the result lands, as a dropped GeoJSON file does.
            onOpenToolChange('annotations')
            onAnnotationListOpenChange(true)
            void importAnnotationDocument(file)
          }}
        />
        <input
          ref={fileInputRef}
          className="app-file-input"
          type="file"
          accept={IMAGE_FILE_ACCEPT}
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
            className="app-empty-state"
            onClick={() => fileInputRef.current?.click()}
          >
            <IconFolderOpen aria-hidden="true" size={22} />
            <strong>Open a microscopy image</strong>
            <span>OME-TIFF, TIFF or a scanner slide. Drop files here or choose them.</span>
            <span className="app-button primary">Choose files…</span>
          </button>
        )}
        {(showMeasurements || showLegend) && (
          // Bottom-left corner: the measurements card stacked above the
          // class legend.
          <div className="app-stage-corner">
            {showMeasurements && selectedAnnotation && pane.session && (
              <AnnotationMeasurementDetails
                key={`${pane.session.id}:${selectedAnnotation.id}`}
                annotation={selectedAnnotation}
                color={annotationDisplay.styleResolver(selectedAnnotation).color}
                session={pane.session}
                channels={channels.channels}
                channelsVisible={channels.channelsVisible}
                pixelType={channels.sourcePixelType}
                onClose={() => setMeasurementsClosedFor(selectedAnnotation.id)}
              />
            )}
            {showLegend && legendGroup && (
              <ClassLegend
                groupLabel={legendGroup.group.label}
                display={legendGroup.display}
                classes={legendGroup.classes}
                onToggleClass={(classKey, visible, isolate) =>
                  isolate
                    ? annotationDisplayActions.isolateClass(legendGroup.group.key, classKey)
                    : annotationDisplayActions.setClassVisible(
                        legendGroup.group.key,
                        classKey,
                        visible,
                      )
                }
                onIsolateClass={(classKey, hiddenBefore) =>
                  annotationDisplayActions.isolateClass(
                    legendGroup.group.key,
                    classKey,
                    hiddenBefore,
                  )
                }
                onHoverClass={setLegendHoverClass}
                collapsed={legendCollapsed}
                onCollapsedChange={setLegendCollapsed}
                onShowAll={() =>
                  annotationDisplayActions.showAllClasses(legendGroup.group.key)
                }
                onHideAll={() =>
                  annotationDisplayActions.hideAllClasses(legendGroup.group.key)
                }
                onClose={() => setLegendHidden(true)}
              />
            )}
          </div>
        )}
        {pane.error && (
          <div className="app-error" role="alert">
            <strong>Could not open image</strong>
            <span>{pane.error}</span>
            <div className="actions">
              <button
                type="button"
                className="app-button"
                onClick={() => fileInputRef.current?.click()}
              >
                Choose another file…
              </button>
              <button
                type="button"
                className="app-button danger"
                onClick={props.onDismissError}
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
        <ViewerChrome
          active={props.active && !pane.closing}
          sessionId={pane.session?.id ?? null}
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
          annotationGroups={annotationDisplay.groups}
          wholeSlideGroup={annotationDisplay.modelGroup}
          annotationGroupOpen={annotationDisplay.groupOpen}
          onAnnotationGroupOpenChange={annotationDisplay.setGroupOpen}
          onCollapseAllAnnotationGroups={annotationDisplay.collapseAllGroups}
          annotationInnerGroupsOpen={annotationDisplay.innerGroupsOpen}
          annotationDisplayActions={annotationDisplayActions}
          annotationStyleResolver={annotationDisplay.styleResolver}
          classLegend={classLegendOption}
          onDeleteAnnotationGroup={deleteAnnotationGroup}
          wholeSlideNucleusCount={wholeSlideNucleusCount}
          onMaterializeWholeSlideNucleus={makeWholeSlideNucleusEditable}
          wholeSlideNucleiVisible={wholeSlideNucleiVisible}
          onWholeSlideNucleiVisibleChange={setWholeSlideNucleiVisible}
          selectedAnnotationId={selectedAnnotationId}
          onSelectAnnotation={selectAnnotationFromList}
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
          annotationImportNotice={annotationImportNotice}
          onImportAnnotations={(file) => void importAnnotationDocument(file)}
          onImportCellClasses={(file, groupKey) => void importCellClassFile(file, groupKey)}
          isAnchor={props.isAnchor}
          canLink={props.canLink}
          synchronized={props.synchronized}
          canClosePane={props.canClosePane}
          maximized={props.maximized}
          canMaximize={props.canMaximize}
          onOpenToolChange={props.onOpenToolChange}
          actions={actions}
        />
        {contextMenuPoint && (
          <PaneMenuPopup
            point={contextMenuPoint}
            loading={pane.loading}
            hasImage={pane.session !== null}
            isAnchor={props.isAnchor}
            canLink={props.canLink}
            synchronized={props.synchronized}
            canClosePane={props.canClosePane}
            maximized={props.maximized}
            canMaximize={props.canMaximize}
            classLegend={classLegendOption}
            segmentation={segmentationOption}
            importAnnotations={importAnnotationsOption}
            onClose={closeContextMenu}
            actions={actions}
          />
        )}
        {tabMenu && (
          <PaneMenuPopup
            point={tabMenu.point}
            trigger={tabMenu.trigger}
            label="Split menu"
            loading={pane.loading}
            hasImage={pane.session !== null}
            isAnchor={props.isAnchor}
            canLink={props.canLink}
            synchronized={props.synchronized}
            canClosePane={props.canClosePane}
            maximized={props.maximized}
            canMaximize={props.canMaximize}
            classLegend={classLegendOption}
            segmentation={segmentationOption}
            displayType={pane.session && !pane.loading
              ? {
                  value: channels.displayType,
                  options: displayTypeChoices,
                  onChange: setDisplayType,
                }
              : null}
            importAnnotations={importAnnotationsOption}
            onClose={closeTabMenu}
            actions={actions}
          />
        )}
      </main>
    </section>
  )
}
