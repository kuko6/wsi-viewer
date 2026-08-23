import { useMemo } from 'react'
import {
  ColorPaletteExtension,
  DETAIL_VIEW_ID,
  VivViewer,
} from '@hms-dbmi/viv'
import type {
  ActiveAnnotationTool,
  AnnotationFillMode,
  AnnotationPoint,
  AnnotationTool,
  ImageAnnotation,
  LoadedSegmentation,
  PickedSegmentation,
  SegmentationColorMode,
  SegmentationFillMode,
  SegmentationMode,
} from '../types'
import { InvertColorExtension } from '../lib/invert'
import { calculateViewScaleBar } from '../lib/viewScale'
import { physicalPixelSizeMicrons } from '../lib/physicalUnits'
import { useViewerInteraction } from '../hooks/useViewerInteraction'
import type { SmartSegmentationPrompt } from '../hooks/useViewerInteraction'
import { useViewerOverlayLayers } from '../hooks/useViewerOverlayLayers'

const IMAGE_TILE_CACHE_SIZE = 64

// Stand-in loader used whenever the pane is image-less. Satisfies Viv's
// expectations so VivViewer can stay mounted across image close, avoiding the
// luma.gl WebGLDevice resize-listener leak triggered by full teardown.
const BLANK_LOADER: any[] = [
  {
    shape: [1, 1, 1, 1, 1],
    labels: ['t', 'c', 'z', 'y', 'x'],
    dtype: 'Uint8',
    tileSize: 256,
    meta: { photometricInterpretation: 0 },
    getTile: async () => ({
      data: new Uint8Array(0),
      width: 0,
      height: 0,
    }),
    getRaster: async () => ({
      data: new Uint8Array(0),
      width: 0,
      height: 0,
    }),
  },
]

// Viv's high-level viewer components hardcode `useDevicePixels: true`, which
// makes deck.gl render at the device pixel ratio (2x on Retina) and quadruples
// texture VRAM. We drop one level to `VivViewer` so we can force it to false.
export function LowDprViewer(props: {
  loader: any[] | null
  imageMetadata: unknown
  contrastLimits: [number, number][]
  colors: [number, number, number][]
  channelsVisible: boolean[]
  selections: any[]
  invertBackground: boolean
  exportOverlaysVisible: boolean
  height: number
  width: number
  initialViewState: any
  viewState: any | null
  segmentation: LoadedSegmentation | null
  segmentationVisible: boolean
  segmentationMode: SegmentationMode
  segmentationColorMode: SegmentationColorMode
  segmentationSingleColor: [number, number, number]
  segmentationClassOverrides: Record<string, [number, number, number]>
  segmentationFillMode: SegmentationFillMode
  segmentationOpacity: number
  pickedSegmentation: PickedSegmentation | null
  annotations: ImageAnnotation[]
  selectedAnnotationId: string | null
  annotationFillMode: AnnotationFillMode
  annotationTool: ActiveAnnotationTool | null
  smartSegmentationBusy: boolean
  onViewportLoad?: () => void
  onViewStateChange?: (args: { viewState: object }) => void
  onPickFeature?: (picked: PickedSegmentation | null) => void
  onCreateAnnotation?: (
    points: AnnotationPoint[],
    tool: AnnotationTool,
  ) => void
  onSmartSegment?: (prompt: SmartSegmentationPrompt) => void
  onUpdateAnnotationPoints?: (
    id: string,
    points: AnnotationPoint[],
  ) => void
  onCommitAnnotationEdit?: (previous: ImageAnnotation) => void
  onSelectAnnotation?: (id: string | null) => void
  onAfterRender?: (canvas: HTMLCanvasElement) => void
}) {
  const extensions = useMemo(
    () => [
      new ColorPaletteExtension(),
      ...(props.invertBackground ? [new InvertColorExtension()] : []),
    ],
    [props.invertBackground],
  )
  const interaction = useViewerInteraction({
    height: props.height,
    width: props.width,
    initialViewState: props.initialViewState,
    viewState: props.viewState,
    loader: props.loader,
    annotationTool: props.annotationTool,
    annotations: props.annotations,
    selectedAnnotationId: props.selectedAnnotationId,
    segmentation: props.segmentation,
    segmentationMode: props.segmentationMode,
    segmentationVisible: props.segmentationVisible,
    smartSegmentationBusy: props.smartSegmentationBusy,
    onViewStateChange: props.onViewStateChange,
    onPickFeature: props.onPickFeature,
    onCreateAnnotation: props.onCreateAnnotation,
    onSmartSegment: props.onSmartSegment,
    onUpdateAnnotationPoints: props.onUpdateAnnotationPoints,
    onCommitAnnotationEdit: props.onCommitAnnotationEdit,
    onSelectAnnotation: props.onSelectAnnotation,
  })
  const zoom = interaction.effectiveViewState?.zoom ?? 0
  const overlayLayers = useViewerOverlayLayers({
    loader: props.loader,
    zoom,
    isInteracting: interaction.isInteracting,
    exportOverlaysVisible: props.exportOverlaysVisible,
    segmentation: props.segmentation,
    segmentationVisible: props.segmentationVisible,
    segmentationMode: props.segmentationMode,
    segmentationColorMode: props.segmentationColorMode,
    segmentationSingleColor: props.segmentationSingleColor,
    segmentationClassOverrides: props.segmentationClassOverrides,
    segmentationFillMode: props.segmentationFillMode,
    segmentationOpacity: props.segmentationOpacity,
    pickedSegmentation: props.pickedSegmentation,
    annotations: props.annotations,
    selectedAnnotationId: props.selectedAnnotationId,
    annotationFillMode: props.annotationFillMode,
    annotationTool: props.annotationTool,
    draftPoints: interaction.draftPoints,
    vertexHandles: interaction.vertexHandles,
    setHoveringVertexHandle: interaction.setHoveringVertexHandle,
    handleVertexClick: interaction.handleVertexClick,
    handleVertexDragStart: interaction.handleVertexDragStart,
    handleVertexDrag: interaction.handleVertexDrag,
    handleVertexDragEnd: interaction.handleVertexDragEnd,
  })
  const scaleBar = useMemo(
    () => calculateViewScaleBar(zoom, props.imageMetadata),
    [props.imageMetadata, zoom],
  )
  const physicalPixelSize = useMemo(
    () => ({
      x: physicalPixelSizeMicrons(props.imageMetadata, 'X'),
      y: physicalPixelSizeMicrons(props.imageMetadata, 'Y'),
    }),
    [props.imageMetadata],
  )
  const layerConfig = {
    loader: props.loader ?? BLANK_LOADER,
    contrastLimits: props.contrastLimits,
    colors: props.colors,
    channelsVisible: props.channelsVisible,
    selections: props.selections,
    onViewportLoad: props.onViewportLoad,
    extensions,
    // The image covers every pixel and would otherwise win deck.gl picking
    // over nearby 1px overlays. Image-pixel inspection is not used here.
    pickable: false,
    maxCacheSize: IMAGE_TILE_CACHE_SIZE,
  }

  return (
    <div
      className={`viewer-interaction-shell${
        interaction.rightButtonPanning ? ' right-button-panning' : ''
      }`}
      onPointerDownCapture={interaction.beginManualPan}
      onPointerMoveCapture={interaction.updateManualPan}
      onPointerUpCapture={interaction.endManualPan}
      onPointerCancelCapture={interaction.endManualPan}
      onPointerLeave={interaction.clearCursorPosition}
      onContextMenu={(event) => {
        if (
          interaction.annotationMode ||
          interaction.panBlockedByVertexHandles
        ) {
          event.preventDefault()
        }
      }}
    >
      <VivViewer
        layerProps={[layerConfig]}
        views={[interaction.detailView]}
        viewStates={[
          {
            ...(interaction.effectiveViewState as object),
            id: DETAIL_VIEW_ID,
          },
        ]}
        onViewStateChange={interaction.handleViewStateChange}
        deckProps={{
          // deck.gl 9.3.4+ regression (#10384): the click recognizer waits out
          // the double-click interval before firing onClick, adding a visible
          // delay to every canvas click. Recognize clicks immediately;
          // double-click still works via its own recognizer.
          eventRecognizerOptions: { click: { interval: 1 } },
          layers: overlayLayers,
          onClick: interaction.onDeckClick,
          onHover: interaction.handleDeckHover,
          onDragStart:
            props.annotationTool &&
            props.annotationTool !== 'polygon'
              ? interaction.handleAnnotationDragStart
              : undefined,
          onDrag:
            props.annotationTool &&
            props.annotationTool !== 'polygon'
              ? interaction.handleAnnotationDrag
              : undefined,
          onDragEnd:
            props.annotationTool &&
            props.annotationTool !== 'polygon'
              ? interaction.handleAnnotationDragEnd
              : undefined,
          onAfterRender: ({ gl }: { gl: WebGL2RenderingContext }) => {
            props.onAfterRender?.(gl.canvas as HTMLCanvasElement)
          },
          // VivViewer overwrites deck's getCursor after spreading deckProps.
          // Annotation cursors are therefore driven by `.pane.annotating`.
        }}
        // @ts-expect-error VivViewer accepts useDevicePixels but isn't in its .d.ts
        useDevicePixels={false}
      />
      {props.loader && (
        <>
          <div
            className="viewer-scale-bar"
            aria-label={`Scale: ${scaleBar.label}`}
          >
            <div
              className="viewer-scale-bar-line"
              style={{ width: scaleBar.width }}
            />
            <span>{scaleBar.label}</span>
          </div>
          <div className="viewer-cursor-position">
            {interaction.cursorPosition ? (
              <>
                <span>
                  x {interaction.cursorPosition[0].toFixed(1)} px
                  {physicalPixelSize.x
                    ? ` / ${(
                        interaction.cursorPosition[0] * physicalPixelSize.x
                      ).toFixed(1)} µm`
                    : ''}
                </span>
                <span>
                  y {interaction.cursorPosition[1].toFixed(1)} px
                  {physicalPixelSize.y
                    ? ` / ${(
                        interaction.cursorPosition[1] * physicalPixelSize.y
                      ).toFixed(1)} µm`
                    : ''}
                </span>
              </>
            ) : (
              <span>x -- px  y -- px</span>
            )}
          </div>
        </>
      )}
    </div>
  )
}
