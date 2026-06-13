import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type {
  ActiveAnnotationTool,
  ImageAnnotation,
  LoadedImage,
  PaneDropZone,
} from '../types'
import { loadImage, type ImageSource } from '../lib/loaders'
import { releaseLoaderArray } from '../lib/imageLifecycle'
import type { SegmentationSource } from '../lib/geojson'
import type { AnnotationHistogramExporter } from '../lib/allAnnotationHistograms'
import { usePaneDisplay } from '../hooks/usePaneDisplay'
import { usePaneAnnotations } from '../hooks/usePaneAnnotations'
import { usePaneDragAndDrop } from '../hooks/usePaneDragAndDrop'
import { usePaneKeyboardShortcuts } from '../hooks/usePaneKeyboardShortcuts'
import { usePaneMenu } from '../hooks/usePaneMenu'
import { usePaneSegmentation } from '../hooks/usePaneSegmentation'
import { usePaneSnapshotExport } from '../hooks/usePaneSnapshotExport'
import { usePaneViewport } from '../hooks/usePaneViewport'
import { useAnnotationMeasurements } from '../hooks/useAnnotationMeasurements'
import {
  useSmartSegmentation,
  type SmartSegmentationCommit,
} from '../hooks/useSmartSegmentation'
import { LowDprViewer } from './LowDprViewer'
import { ControlsPanel } from './ControlsPanel'
import { SegmentationInspector } from './SegmentationInspector'
import { AnnotationInspector } from './AnnotationInspector'
import { HistogramModal } from './HistogramModal'
import { MorphologyModal } from './MorphologyModal'
import { ThresholdModal } from './ThresholdModal'
import { ExportViewDialog } from './ExportViewDialog'
import { CopyAnnotationChannelsDialog } from './CopyAnnotationChannelsDialog'
import type { PendingImageLoad } from '../lib/paneCommands'

export function Pane(props: {
  paneId: string
  image: LoadedImage | null
  setImage: (img: LoadedImage | null) => void
  otherPanes: LoadedImage[]
  paneLabel: string | null
  viewState: any | null
  flex: number
  // Whether this pane is the active (last-clicked) one, and whether to show
  // the active highlight at all (suppressed when there's only one pane).
  isActive: boolean
  showActive: boolean
  onActivate: () => void
  pendingImageLoad?: PendingImageLoad
  pendingSegmentationFile?: SegmentationSource
  // One-shot list of annotations copied here from another pane (see App's
  // copyAnnotationsToOtherPanes); consumed and cleared via onPendingAnnotationsConsumed.
  pendingAnnotations?: ImageAnnotation[]
  // Whether at least one other pane has an image — gates the "copy to other
  // panes" affordance, which is meaningless with nowhere to copy to.
  canCopyAnnotations: boolean
  onLoadFiles: (files: File[], zone: PaneDropZone) => void
  onPendingImageLoadConsumed: () => void
  onPendingSegmentationFileConsumed: () => void
  onPendingAnnotationsConsumed: () => void
  onCopyAnnotationsToOtherPanes: (annotations: ImageAnnotation[]) => void
  onAnnotationHistogramExporterChange: (
    paneId: string,
    exporter: AnnotationHistogramExporter | null,
  ) => void
  onViewStateChange: (vs: any) => void
  onComputedViewState: (vs: any) => void
  onSplitRight: () => void
  onSplitBelow: () => void
  onPaneDrop: (sourceId: string, zone: PaneDropZone) => void
  onClosePane?: (prepareClose: () => void) => void
}) {
  const {
    paneId,
    image,
    setImage,
    otherPanes,
    paneLabel,
    viewState,
    flex,
    isActive,
    showActive,
    onActivate,
    pendingImageLoad,
    pendingSegmentationFile,
    pendingAnnotations,
    canCopyAnnotations,
    onLoadFiles,
    onPendingImageLoadConsumed,
    onPendingSegmentationFileConsumed,
    onPendingAnnotationsConsumed,
    onCopyAnnotationsToOtherPanes,
    onAnnotationHistogramExporterChange,
    onViewStateChange,
    onComputedViewState,
    onSplitRight,
    onSplitBelow,
    onPaneDrop,
    onClosePane,
  } = props

  const [isLoading, setIsLoading] = useState(false)
  // True only during the brief teardown gap of an image *replace* (see
  // loadFile): the image is momentarily null but we don't want the empty-pane
  // dropzone to flash — the gap should read as a normal load transition.
  const [replacing, setReplacing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [controlsOpen, setControlsOpen] = useState(true)

  const {
    activeCount,
    activeColors,
    activeContrastLimits,
    activeLoader,
    activeSelections,
    activeVisible,
    autoContrastLimits,
    canDowncast,
    changeMorphology: handleMorphologyChange,
    changeThreshold: handleThresholdChange,
    channelsVisible,
    closeMorphology,
    closeThresholding,
    colors,
    contrastLimits,
    copyFullResHistogramCsv,
    downcastEnabled,
    effectiveDomainMax,
    grayscaleEnabled,
    histogramModalChannel,
    histograms,
    invertEnabled,
    morphologyAppliedCount,
    morphologyOpen,
    morphologyPreviewEnabled,
    onViewportLoad,
    openMorphology,
    openThresholding,
    preDowncastLimits,
    renderTime,
    resetChannelContrast,
    resetMorphology: handleMorphologyReset,
    saveMorphology: handleMorphologySave,
    saveThreshold: handleThresholdSave,
    selectionCount,
    setChannelColor,
    setChannelContrast,
    setHistogramModalChannel,
    setMorphologyPreviewEnabled,
    setThresholdPreviewEnabled,
    sourcePixelType,
    thresholdingOpen,
    thresholdPreviewEnabled,
    toggleChannel,
    toggleDowncast,
    toggleGrayscale,
    toggleInvert,
    visibleChannelIndices,
  } = usePaneDisplay(image)
  const {
    tool: annotationTool,
    setTool: setAnnotationTool,
    annotations,
    setAnnotations,
    selectedAnnotationId,
    setSelectedAnnotationId,
    fillMode: annotationFillMode,
    setFillMode: setAnnotationFillMode,
    canUndo: canUndoAnnotationAction,
    annotationHistogramModal,
    setAnnotationHistogramModal,
    copySelectedChannels: copyAnnotationChannels,
    setCopySelectedChannels: setCopyAnnotationChannels,
    copyPaneChannels: copyPaneAnnotationChannels,
    setCopyPaneChannels: setCopyPaneAnnotationChannels,
    addAnnotation,
    renameAnnotation,
    deleteAnnotation,
    undo: undoLastAnnotationAction,
    updateAnnotationPoints,
    commitAnnotationPointsEdit,
    importAnnotations,
    copyToOtherPanes: copyAnnotationsToOtherPanes,
    exportAnnotations,
    openCopySelectedChannels: openCopyAnnotationChannelsDialog,
    openCopyPaneChannels: openCopyPaneAnnotationChannelsDialog,
  } = usePaneAnnotations({
    paneId,
    image,
    visibleChannelIndices,
    channelCount: colors.length,
    pendingAnnotations,
    onPendingAnnotationsConsumed,
    onCopyAnnotationsToOtherPanes,
  })
  const annotationMode = annotationTool !== null

  const {
    segmentation,
    visible: segmentationVisible,
    mode: segmentationMode,
    colorMode: segmentationColorMode,
    singleColor: segmentationSingleColor,
    classOverrides: segmentationClassOverrides,
    classes: segmentationClasses,
    fillMode: segmentationFillMode,
    opacity: segmentationOpacity,
    picked: pickedSegmentation,
    loading: segmentationLoading,
    error: segmentationError,
    clear: clearSegmentation,
    invalidate: invalidateSegmentation,
    load: loadGeoJsonFile,
    prepareForImageLoad: prepareSegmentationForImageLoad,
    queueForImage: queueSegmentationForImage,
    setClassOverride: setSegmentationClassOverride,
    setColorMode: setSegmentationColorMode,
    setFillMode: setSegmentationFillMode,
    setMode: setSegmentationMode,
    setOpacity: setSegmentationOpacity,
    setPicked: setPickedSegmentation,
    setSingleColor: setSegmentationSingleColor,
    toggleVisible: toggleSegmentationVisible,
  } = usePaneSegmentation({
    image,
    pendingSource: pendingSegmentationFile,
    isImageLoading: isLoading,
    replacingImage: replacing,
    onPendingSourceConsumed: onPendingSegmentationFileConsumed,
    onImportAnnotations: importAnnotations,
  })

  const containerRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const loadGenerationRef = useRef(0)
  const {
    dragOver,
    dropZone,
    isDragSource,
    onDragLeave,
    onDragOver,
    onDrop,
    onLabelDragEnd,
    onLabelDragStart,
  } = usePaneDragAndDrop({
    paneId,
    onLoadFiles,
    onPaneDrop,
  })
  const {
    dimensions: dims,
    initialViewState,
  } = usePaneViewport({
    image,
    containerRef,
    viewState,
    onComputedViewState,
  })

  useEffect(() => {
    const loadGeneration = loadGenerationRef
    return () => {
      loadGeneration.current++
    }
  }, [])

  const {
    beginExport: beginSnapshotExport,
    capturePending: capturePendingSnapshot,
    closeDialog: closeSnapshotExportDialog,
    dialogScale: exportDialogScale,
    exportOverlaysVisible,
    openDialog: openSnapshotExportDialog,
  } = usePaneSnapshotExport({
    image,
    containerRef,
    visibleChannelIndices,
    colors,
    grayscaleEnabled,
    annotations,
    selectedAnnotationId,
    viewState,
    initialViewState,
  })

  const closeImage = useCallback(() => {
    loadGenerationRef.current++
    invalidateSegmentation()
    setIsLoading(false)
    setReplacing(false)
    // Mirror App.closePane's pattern: force the image=null commit synchronously
    // so deck.gl receives loader=null and segmentationLayers=[] in the same
    // render and processes the diff (MultiscaleImageLayer → BLANK_LOADER,
    // GeoJsonLayer removed) without racing the user's next interaction.
    flushSync(() => setImage(null))
  }, [invalidateSegmentation, setImage])

  const requestClosePane = useCallback(() => {
    onClosePane?.(closeImage)
  }, [closeImage, onClosePane])

  const loadFile = async (
    source: ImageSource,
    matchingSegmentation?: SegmentationSource,
  ) => {
    const loadGeneration = ++loadGenerationRef.current
    prepareSegmentationForImageLoad()
    setIsLoading(true)
    setError(null)
    const start = performance.now()
    const displayName = source instanceof File ? source.name : source.name
    try {
      const result = await loadImage(source)
      const t = performance.now() - start
      const loaded = {
        loader: result.data,
        metadata: result.metadata,
        fileName: displayName,
        loadTime: t,
      }
      if (loadGeneration !== loadGenerationRef.current) {
        releaseLoaderArray(result.data)
        return
      }
      if (image) {
        // Replacing an existing image (vs. first load into an empty pane).
        //
        // deck.gl matches layers by id and only diffs them once per animation
        // frame, against the *latest* layers prop. Viv derives the image
        // layer's id from loader[0].constructor.name — "TiffPixelSource" for
        // every TIFF — so the outgoing and incoming images share an id.
        // Swapping the loader in a single commit therefore updates that layer
        // in place, keeping the old image's Tileset2D: its cached overview tile
        // (the same 0,0,0 index the reset-to-overview view re-requests) then
        // flashes under the new image until the new tiles load. A plain
        // flushSync(null) before the swap doesn't help — both commits land
        // before deck's next frame, so it never sees the BLANK_LOADER layer and
        // still diffs old→new directly.
        //
        // So we tear down to BLANK_LOADER and let deck.gl actually finalize the
        // old layer across two frames (the same two-rAF teardown closePane
        // relies on) *before* building the new one. The replacement then gets a
        // fresh, empty tileset and can never show a tile from the previous
        // image. `replacing` suppresses the dropzone so the gap reads as black
        // (a normal load), not the empty-pane prompt.
        flushSync(() => {
          setReplacing(true)
          setImage(null)
        })
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (loadGeneration !== loadGenerationRef.current) {
              releaseLoaderArray(loaded.loader)
              setReplacing(false)
              return
            }
            setImage(loaded)
            if (matchingSegmentation) {
              queueSegmentationForImage(
                matchingSegmentation,
                loaded.loader,
              )
            }
            setReplacing(false)
          })
        })
      } else {
        setImage(loaded)
        if (matchingSegmentation) {
          queueSegmentationForImage(matchingSegmentation, loaded.loader)
        }
      }
    } catch (err) {
      if (loadGeneration !== loadGenerationRef.current) return
      console.error(err)
      setError(err instanceof Error ? err.message : 'Failed to load image')
    } finally {
      if (loadGeneration === loadGenerationRef.current) setIsLoading(false)
    }
  }

  // A matching segmentation remains attached to the image command until the
  // intended loader is committed. This prevents GeoJSON from loading against
  // the outgoing image during replacement.
  useEffect(() => {
    if (pendingImageLoad) {
      void loadFile(
        pendingImageLoad.source,
        pendingImageLoad.segmentation,
      )
      onPendingImageLoadConsumed()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingImageLoad])

  const {
    clearAnnotationModalHistogram,
    copyPaneAnnotationHistograms,
    copyAnnotationHistogramCsv,
    copySelectedAnnotationHistogramCsv,
    measurementDomainMax: annotationMeasurementDomainMax,
    measurementIntegerValues: annotationMeasurementIntegerValues,
    annotationModalHistogram,
  } = useAnnotationMeasurements({
    paneId,
    image,
    annotations,
    setAnnotations,
    visibleChannelIndices,
    channelCount: colors.length,
    selectionCount,
    annotationHistogramModal,
    onAnnotationHistogramExporterChange,
  })

  const setAnnotationToolActive = useCallback((tool: ActiveAnnotationTool | null) => {
    setAnnotationTool(tool)
    if (tool) setPickedSegmentation(null)
  }, [setAnnotationTool, setPickedSegmentation])

  const prepareSmartSegmentation = useCallback(() => {
    setPickedSegmentation(null)
    setSelectedAnnotationId(null)
  }, [setPickedSegmentation, setSelectedAnnotationId])

  const commitSmartSegmentation = useCallback(({
    points,
    namePrefix,
    provenance,
  }: SmartSegmentationCommit) => {
    addAnnotation(points, 'polygon', {
      namePrefix,
      smartSegmentation: provenance,
    })
  }, [addAnnotation])

  const {
    addModel: addSmartSegmentationModel,
    channel: smartSegmentationChannel,
    globallyBusy: smartSegmentationGlobalBusy,
    modelBusy: smartSegmentationModelBusy,
    modelId: smartSegmentationModelId,
    models: smartSegmentationModels,
    mode: smartSegmentationMode,
    removeSelectedModel: removeSelectedSmartSegmentationModel,
    retry: retrySmartSegmentation,
    run: runSmartSegmentation,
    selectModel: selectSmartSegmentationModel,
    setChannel: setSmartSegmentationChannel,
    setMode: setSmartSegmentationMode,
    ui: smartSegmentationUi,
  } = useSmartSegmentation({
    image,
    visibleChannelIndices,
    channelCount: colors.length,
    onStart: prepareSmartSegmentation,
    onCommit: commitSmartSegmentation,
  })

  // Selecting an annotation from the sidebar list pops the floating AnnotationInspector;
  // clear any picked cell so its inspector (same bottom-left slot) doesn't
  // stack on top. The viewer's click path already clears the other way around.
  const selectAnnotationFromList = useCallback((id: string | null) => {
    setSelectedAnnotationId(id)
    if (id) setPickedSegmentation(null)
  }, [setPickedSegmentation, setSelectedAnnotationId])

  usePaneKeyboardShortcuts({
    isActive,
    hasImage: image !== null,
    hasOpenCopyDialog:
      copyAnnotationChannels !== null || copyPaneAnnotationChannels !== null,
    annotationTool,
    selectedAnnotationId,
    hasPickedSegmentation: pickedSegmentation !== null,
    hasAnnotations: annotations.length > 0,
    hasChannels: colors.length > 0,
    hasVisibleChannels: visibleChannelIndices.length > 0,
    canCopyAnnotationsToPanes: canCopyAnnotations,
    actions: {
      clearAnnotationSelection: () => setSelectedAnnotationId(null),
      copyAnnotationsToPanes: copyAnnotationsToOtherPanes,
      deleteAnnotation,
      openCopyPaneAnnotations: openCopyPaneAnnotationChannelsDialog,
      openCopySelectedAnnotation: openCopyAnnotationChannelsDialog,
      setAnnotationTool: setAnnotationToolActive,
      undoAnnotationAction: undoLastAnnotationAction,
    },
  })

  // Stable callbacks for the histogram strip — passed through the memoized
  // ChannelsList, so they must not change identity per render.
  const openHistogramModal = useCallback((index: number) => {
    setAnnotationHistogramModal(null)
    setHistogramModalChannel(index)
  }, [setAnnotationHistogramModal])

  const openAnnotationHistogramModal = useCallback((annotationId: string, channelIndex: number) => {
    setHistogramModalChannel(null)
    clearAnnotationModalHistogram()
    setAnnotationHistogramModal({ annotationId, channelIndex })
  }, [clearAnnotationModalHistogram, setAnnotationHistogramModal])

  usePaneMenu({
    paneId,
    isActive,
    image,
    hasSegmentation: segmentation !== null,
    downcastEnabled,
    canDowncast,
    canClosePane: onClosePane !== undefined,
    annotationTool,
    annotations,
    selectedAnnotationId,
    pickedSegmentation,
    canCopyAnnotationsToPanes: canCopyAnnotations,
    canUndoAnnotationAction,
    visibleChannelIndices,
    channelCount: colors.length,
    actions: {
      closeImage,
      closePane: requestClosePane,
      closeSegmentation: clearSegmentation,
      copyAnnotationsToPanes: copyAnnotationsToOtherPanes,
      deleteAnnotation,
      exportAnnotations,
      openCopyImageHistograms: openCopyPaneAnnotationChannelsDialog,
      openCopySelectedHistogram: openCopyAnnotationChannelsDialog,
      openImageHistogram: openHistogramModal,
      openMorphology,
      openAnnotationHistogram: openAnnotationHistogramModal,
      openThresholding,
      openViewExport: openSnapshotExportDialog,
      setAnnotationTool: setAnnotationToolActive,
      clearAnnotationSelection: () => setSelectedAnnotationId(null),
      toggleDowncast,
      undoAnnotationAction: undoLastAnnotationAction,
    },
  })

  const hasImage = image !== null

  const selectedAnnotation = selectedAnnotationId
    ? annotations.find((annotation) => annotation.id === selectedAnnotationId) ?? null
    : null
  const annotationHistogramAnnotation = annotationHistogramModal
    ? annotations.find((annotation) => annotation.id === annotationHistogramModal.annotationId) ?? null
    : null
  const copySelectedAnnotation = copyAnnotationChannels
    ? annotations.find((annotation) => annotation.id === copyAnnotationChannels.annotationId) ?? null
    : null
  const annotationHistogramDomainMax = annotationMeasurementDomainMax
  const annotationHistogramContrast =
    annotationHistogramModal === null
      ? [0, annotationHistogramDomainMax] as [number, number]
      : downcastEnabled
      ? preDowncastLimits?.[annotationHistogramModal.channelIndex] ??
        autoContrastLimits?.[annotationHistogramModal.channelIndex] ??
        [0, annotationHistogramDomainMax] as [number, number]
      : contrastLimits[annotationHistogramModal.channelIndex] ??
        [0, annotationHistogramDomainMax] as [number, number]

  return (
    <div
      ref={containerRef}
      className={`pane${showActive && isActive ? ' active' : ''}${
        annotationMode ? ' annotating' : ''
      }${
        annotationTool === 'smart' && smartSegmentationGlobalBusy
          ? ' smart-segmentation-busy'
          : ''
      }`}
      style={{ flex: `${flex} 1 0` }}
      // Capture phase so a click anywhere in the pane (including the deck.gl
      // canvas) marks it active before the interaction it triggers. Skipped
      // when already active to avoid a redundant state update per pointerdown.
      onPointerDownCapture={isActive ? undefined : onActivate}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {dropZone && (
        <div className="pane-drop-overlay" aria-hidden="true">
          <div className={`pane-drop-preview ${dropZone}`} />
        </div>
      )}
      <div
        className={`pane-label${isDragSource ? ' dragging' : ''}`}
        draggable
        onDragStart={onLabelDragStart}
        onDragEnd={onLabelDragEnd}
        title="Drag to reorder"
      >
        {paneLabel && (
          <>
            <span>{paneLabel}</span>
            <div style={{ flex: 1 }} />
          </>
        )}
        <button className="btn-icon" onClick={onSplitRight} title="Split right">
          |
        </button>
        <button className="btn-icon" onClick={onSplitBelow} title="Split below">
          -
        </button>
        {onClosePane && (
          <button
            className="btn-icon"
            onClick={requestClosePane}
            title="Close pane"
          >
            x
          </button>
        )}
      </div>

      {!hasImage && !replacing && (
        <div className={`dropzone${dragOver ? ' dragover' : ''}`}>
          <h1>WSI viewer</h1>
          <p>Drag and drop TIFF, JPEG, PNG, OpenSlide, or OME-Zarr images, optionally with GeoJSON segmentation</p>
          <button className="btn" onClick={() => fileInputRef.current?.click()}>
            Or choose files
          </button>
          <button
            className="btn"
            onClick={() => window.ipcRenderer.send('image:pick-zarr')}
          >
            Choose OME-Zarr folder
          </button>
          <input
            ref={fileInputRef}
            className="file-input"
            type="file"
            accept=".tif,.tiff,.ome.tif,.ome.tiff,.png,.jpg,.jpeg,.avs,.bif,.czi,.dcm,.mrxs,.ndpi,.scn,.svs,.svslide,.vms,.vmu,.geojson,.json"
            multiple
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              if (files.length > 0) onLoadFiles(files, 'center')
              // Reset so picking the same file(s) again still fires change.
              e.target.value = ''
            }}
          />
          {otherPanes.length > 0 && (
            <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center' }}>
              <p style={{ color: '#888', fontSize: '0.8rem', margin: 0 }}>Or mirror another pane:</p>
              {otherPanes.map((img, i) => (
                <button key={i} className="btn" onClick={() => setImage(img)}>
                  Mirror {img.fileName}
                </button>
              ))}
            </div>
          )}
          {isLoading && <div className="loading">Loading...</div>}
          {error && <div className="error">{error}</div>}
          {segmentationLoading && <div className="loading">Loading segmentation...</div>}
          {segmentationError && <div className="error">{segmentationError}</div>}
        </div>
      )}

      {dims.width > 0 && dims.height > 0 && (
        <LowDprViewer
          // Persistent mount: deck.gl/luma 9.x leaks the WebGLDevice's
          // window resize listener on finalize, which keeps the entire Deck
          // graph alive across image close. Mounting once per pane and
          // letting deck.gl diff layers between images uses the working
          // path (layer diff finalizes individual layers cleanly), avoiding
          // the broken full-teardown path.
          loader={activeLoader}
          imageMetadata={image?.metadata}
          contrastLimits={activeContrastLimits}
          colors={activeColors}
          channelsVisible={activeVisible}
          selections={activeSelections}
          invertBackground={invertEnabled}
          exportOverlaysVisible={exportOverlaysVisible}
          height={dims.height}
          width={dims.width}
          initialViewState={initialViewState}
          viewState={viewState}
          segmentation={segmentation}
          segmentationVisible={segmentationVisible}
          segmentationMode={segmentationMode}
          segmentationColorMode={segmentationColorMode}
          segmentationSingleColor={segmentationSingleColor}
          segmentationClassOverrides={segmentationClassOverrides}
          segmentationFillMode={segmentationFillMode}
          segmentationOpacity={segmentationOpacity}
          pickedSegmentation={pickedSegmentation}
          annotations={annotations}
          selectedAnnotationId={selectedAnnotationId}
          annotationFillMode={annotationFillMode}
          annotationTool={annotationTool}
          smartSegmentationBusy={smartSegmentationGlobalBusy}
          onViewportLoad={onViewportLoad}
          onViewStateChange={({ viewState: vs }) => onViewStateChange(vs)}
          onAfterRender={capturePendingSnapshot}
          onPickFeature={setPickedSegmentation}
          onCreateAnnotation={addAnnotation}
          onSmartSegment={(point) => {
            void runSmartSegmentation(point)
          }}
          onUpdateAnnotationPoints={updateAnnotationPoints}
          onCommitAnnotationEdit={commitAnnotationPointsEdit}
          onSelectAnnotation={setSelectedAnnotationId}
        />
      )}

      {hasImage && segmentation && pickedSegmentation && (
        <SegmentationInspector
          picked={pickedSegmentation}
          onClose={() => setPickedSegmentation(null)}
        />
      )}

      {hasImage && selectedAnnotation && (
        <AnnotationInspector
          annotation={selectedAnnotation}
          onClose={() => setSelectedAnnotationId(null)}
          onRename={renameAnnotation}
          onCopyAnnotationHistogram={copyAnnotationHistogramCsv}
          onExpandAnnotationHistogram={openAnnotationHistogramModal}
        />
      )}

      {hasImage && !controlsOpen && (
        <button
          className="controls-toggle"
          onClick={() => setControlsOpen(true)}
          title="Show controls"
        >
          {"<"}
        </button>
      )}

      {hasImage && histogramModalChannel !== null && image && (
        <HistogramModal
          channelIndex={histogramModalChannel}
          channelName={
            image.metadata?.Pixels?.Channels?.[histogramModalChannel]?.Name ??
            `Channel ${histogramModalChannel}`
          }
          histogram={histograms[histogramModalChannel] ?? null}
          color={colors[histogramModalChannel] ?? [255, 255, 255]}
          contrastMin={contrastLimits[histogramModalChannel]?.[0] ?? 0}
          contrastMax={contrastLimits[histogramModalChannel]?.[1] ?? effectiveDomainMax}
          domainMax={effectiveDomainMax}
          // Float images use fractional contrast values; integer images round
          // drags to whole numbers so the contrast inputs stay in step.
          integerValues={
            downcastEnabled ||
            (sourcePixelType !== 'float' && sourcePixelType !== 'double')
          }
          onChangeContrast={(min, max) =>
            setChannelContrast(histogramModalChannel, min, max)
          }
          onReset={() => resetChannelContrast(histogramModalChannel)}
          onCopyCsv={(onProgress, signal) =>
            copyFullResHistogramCsv(histogramModalChannel, onProgress, signal)
          }
          onClose={() => setHistogramModalChannel(null)}
        />
      )}

      {hasImage && morphologyOpen && image && (
        <MorphologyModal
          channelNames={colors.map(
            (_, i) =>
              image.metadata?.Pixels?.Channels?.[i]?.Name ?? `Channel ${i}`,
          )}
          visibleChannels={channelsVisible}
          domainMax={effectiveDomainMax}
          appliedCount={morphologyAppliedCount}
          preview={morphologyPreviewEnabled}
          onPreviewChange={setMorphologyPreviewEnabled}
          onChange={handleMorphologyChange}
          onSave={handleMorphologySave}
          onReset={handleMorphologyReset}
          onClose={closeMorphology}
        />
      )}

      {hasImage && thresholdingOpen && image && (
        <ThresholdModal
          channelNames={colors.map(
            (_, i) =>
              image.metadata?.Pixels?.Channels?.[i]?.Name ?? `Channel ${i}`,
          )}
          visibleChannels={channelsVisible}
          histograms={histograms}
          channelColors={colors}
          domainMax={effectiveDomainMax}
          integerValues={
            sourcePixelType !== 'float' && sourcePixelType !== 'double'
          }
          appliedCount={morphologyAppliedCount}
          preview={thresholdPreviewEnabled}
          onPreviewChange={setThresholdPreviewEnabled}
          onChange={handleThresholdChange}
          onSave={handleThresholdSave}
          onReset={handleMorphologyReset}
          onClose={closeThresholding}
        />
      )}

      {hasImage && annotationHistogramModal && annotationHistogramAnnotation && image && (
        <HistogramModal
          channelIndex={annotationHistogramModal.channelIndex}
          channelName={`${annotationHistogramAnnotation.name} · ${
            image.metadata?.Pixels?.Channels?.[annotationHistogramModal.channelIndex]?.Name ??
            `Channel ${annotationHistogramModal.channelIndex}`
          }`}
          histogram={annotationModalHistogram}
          color={colors[annotationHistogramModal.channelIndex] ?? [255, 255, 255]}
          contrastMin={annotationHistogramContrast[0]}
          contrastMax={annotationHistogramContrast[1]}
          domainMax={annotationHistogramDomainMax}
          integerValues={annotationMeasurementIntegerValues}
          showContrastWindow={false}
          onCopyCsv={(onProgress, signal) =>
            copyAnnotationHistogramCsv(
              annotationHistogramModal.annotationId,
              annotationHistogramModal.channelIndex,
              onProgress,
              signal,
            )
          }
          onClose={() => {
            setAnnotationHistogramModal(null)
            clearAnnotationModalHistogram()
          }}
        />
      )}

      {hasImage && exportDialogScale !== null && (
        <ExportViewDialog
          scale={exportDialogScale}
          onExport={beginSnapshotExport}
          onClose={closeSnapshotExportDialog}
        />
      )}

      {hasImage && copyAnnotationChannels && copySelectedAnnotation && image && (
        <CopyAnnotationChannelsDialog
          title="Copy Annotation Histogram"
          subtitle={copySelectedAnnotation.name}
          channelNames={colors.map(
            (_, index) =>
              image.metadata?.Pixels?.Channels?.[index]?.Name ??
              `Channel ${index}`,
          )}
          initialChannels={copyAnnotationChannels.initialChannels}
          onCopy={(channelIndices) => {
            setCopyAnnotationChannels(null)
            void copySelectedAnnotationHistogramCsv(
              copySelectedAnnotation.id,
              channelIndices,
            ).catch((error) => {
              console.warn('Annotation histogram copy failed:', error)
            })
          }}
          onClose={() => setCopyAnnotationChannels(null)}
        />
      )}

      {hasImage && copyPaneAnnotationChannels && image && (
        <CopyAnnotationChannelsDialog
          title="Copy Image Annotation Histograms"
          subtitle={`${image.fileName} · ${annotations.length} ${
            annotations.length === 1 ? 'annotation' : 'annotations'
          }`}
          channelNames={colors.map(
            (_, index) =>
              image.metadata?.Pixels?.Channels?.[index]?.Name ??
              `Channel ${index}`,
          )}
          initialChannels={copyPaneAnnotationChannels}
          onCopy={(channelIndices) => {
            setCopyPaneAnnotationChannels(null)
            void copyPaneAnnotationHistograms(channelIndices).catch((error) => {
              console.warn('Image annotation histogram copy failed:', error)
            })
          }}
          onClose={() => setCopyPaneAnnotationChannels(null)}
        />
      )}

      {hasImage && controlsOpen && image && (
        <ControlsPanel
          image={image}
          viewState={viewState}
          renderTime={renderTime}
          colors={colors}
          contrastLimits={contrastLimits}
          channelsVisible={channelsVisible}
          activeCount={activeCount}
          histograms={histograms}
          domainMaxOverride={effectiveDomainMax}
          downcastEnabled={downcastEnabled}
          grayscaleEnabled={grayscaleEnabled}
          invertEnabled={invertEnabled}
          onToggleGrayscale={toggleGrayscale}
          onToggleInvert={toggleInvert}
          castType={(activeLoader?.[0] as { dtype?: string })?.dtype ?? 'Uint8'}
          onExpandHistogram={openHistogramModal}
          onResetHistogram={resetChannelContrast}
          annotationTool={annotationTool}
          smartSegmentationMode={smartSegmentationMode}
          smartSegmentationChannel={smartSegmentationChannel}
          smartSegmentationBusy={smartSegmentationGlobalBusy}
          smartSegmentationMessage={smartSegmentationUi.message}
          smartSegmentationProgress={smartSegmentationUi.progress}
          smartSegmentationError={smartSegmentationUi.error}
          annotations={annotations}
          selectedAnnotationId={selectedAnnotationId}
          annotationFillMode={annotationFillMode}
          canCopyAnnotationsToPanes={canCopyAnnotations}
          onCopyAnnotationsToPanes={copyAnnotationsToOtherPanes}
          onSetAnnotationFillMode={setAnnotationFillMode}
          onImportAnnotations={(file) => {
            void loadGeoJsonFile(file)
          }}
          onExportAnnotations={exportAnnotations}
          segmentation={segmentation}
          segmentationVisible={segmentationVisible}
          segmentationMode={segmentationMode}
          segmentationColorMode={segmentationColorMode}
          segmentationSingleColor={segmentationSingleColor}
          segmentationClassOverrides={segmentationClassOverrides}
          segmentationClasses={segmentationClasses}
          segmentationFillMode={segmentationFillMode}
          segmentationOpacity={segmentationOpacity}
          segmentationLoading={segmentationLoading}
          segmentationError={segmentationError}
          onToggleChannel={toggleChannel}
          onSetChannelColor={setChannelColor}
          onSetChannelContrast={setChannelContrast}
          onSetAnnotationTool={setAnnotationToolActive}
          onSetSmartSegmentationMode={setSmartSegmentationMode}
          onSetSmartSegmentationChannel={setSmartSegmentationChannel}
          smartSegmentationModels={smartSegmentationModels}
          smartSegmentationModelId={smartSegmentationModelId}
          smartSegmentationModelBusy={smartSegmentationModelBusy}
          onSetSmartSegmentationModel={selectSmartSegmentationModel}
          onAddSmartSegmentationModel={() => {
            void addSmartSegmentationModel()
          }}
          onRemoveSmartSegmentationModel={() => {
            void removeSelectedSmartSegmentationModel()
          }}
          onRetrySmartSegmentation={retrySmartSegmentation}
          onSelectAnnotation={selectAnnotationFromList}
          onDeleteAnnotation={deleteAnnotation}
          onToggleSegmentation={toggleSegmentationVisible}
          onSetSegmentationMode={setSegmentationMode}
          onSetSegmentationColorMode={setSegmentationColorMode}
          onSetSegmentationSingleColor={setSegmentationSingleColor}
          onSetSegmentationClassOverride={setSegmentationClassOverride}
          onSetSegmentationFillMode={setSegmentationFillMode}
          onSetSegmentationOpacity={setSegmentationOpacity}
          onClearSegmentation={clearSegmentation}
          onHide={() => setControlsOpen(false)}
          onClose={closeImage}
        />
      )}
    </div>
  )
}
