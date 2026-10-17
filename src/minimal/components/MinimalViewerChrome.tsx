import {
  type ComponentType,
  type CSSProperties,
  type ReactNode,
  useEffect,
  useRef,
} from "react";
import { createPortal } from "react-dom";
import {
  IconInfoSquareRounded,
  IconLayersSubtract,
  IconLayout,
  type IconProps,
} from "@tabler/icons-react";

import { IconAnnotationBlob } from "../../icons/custom";

import type { MinimalChannelControls } from "../useMinimalChannels";
import type { MinimalSmartSegmentationController } from "../useMinimalSmartSegmentation";
import type { MinimalWholeSlideSegmentationController } from "../useMinimalWholeSlideSegmentation";
import type {
  ImageAnnotation,
  MinimalPaneActions,
} from "../../types";
import type { OmeLikeMetadata } from "../../lib/imageLoaders/types";
import type { AnnotationStyleResolver } from "../model/annotationDisplay";
import type {
  AnnotationDisplayActions,
  AnnotationGroupView,
} from "../useMinimalAnnotationDisplay";
import { AnnotationListPanel } from "./AnnotationListPanel";
import type { ImageSession } from "../model/imageSession";
import type { ScreenRect } from "../model/screenRect";
import { ChannelPanel } from "./ChannelPanel";
import { InfoPanel } from "./InfoPanel";
import { MinimalPaneOptions } from "./MinimalPaneOptions";
import { AnnotationToolbar } from "./AnnotationToolbar";

export type MinimalViewerTool =
  | "pane"
  | "channels"
  | "annotations"
  | "info"
  | null;

export type MinimalAnnotationTool =
  | "select"
  | "freehand"
  | "polygon"
  | "click"
  | "rectangle"
  | "ellipse";

type IconComponent = ComponentType<IconProps>;

// A split shorter than this leaves an inspector too little height; the
// inspector then uses the whole area below the title bar instead.
const MIN_SPLIT_HEIGHT_FOR_INSPECTOR = 400;

// The focused split's box as CSS variables; minimal.css positions the
// inspector and the annotation toolbar from them.
function splitVariables(rect: ScreenRect): CSSProperties {
  return {
    "--split-left": `${rect.left}px`,
    "--split-top": `${rect.top}px`,
    "--split-width": `${rect.width}px`,
    "--split-height": `${rect.height}px`,
  } as CSSProperties;
}

// icon-md glyphs, the same size as the annotation toolbar's.
function ToolIcon({ icon: Icon }: { icon: IconComponent }) {
  return <Icon aria-hidden="true" size={16} stroke={1.6} />;
}

export function MinimalViewerChrome(props: {
  active: boolean;
  sessionId: string | null;
  measurementSession: ImageSession | null;
  fileName: string | null;
  loading: boolean;
  channels: MinimalChannelControls;
  smartSegmentation: MinimalSmartSegmentationController;
  wholeSlideSegmentation: MinimalWholeSlideSegmentationController;
  metadata: OmeLikeMetadata | null;
  openTool: MinimalViewerTool;
  annotationListOpen: boolean;
  onAnnotationListOpenChange: (open: boolean) => void;
  screenRect: ScreenRect | null;
  annotationTool: MinimalAnnotationTool;
  onAnnotationToolChange: (tool: MinimalAnnotationTool) => void;
  annotations: ImageAnnotation[];
  annotationGroups: AnnotationGroupView[];
  wholeSlideGroup: AnnotationGroupView;
  annotationGroupOpen: ReadonlyMap<string, boolean>;
  onAnnotationGroupOpenChange: (key: string, open: boolean) => void;
  annotationDisplayActions: AnnotationDisplayActions;
  annotationStyleResolver: AnnotationStyleResolver;
  classLegend: { visible: boolean; onToggle: () => void } | null;
  onDeleteAnnotationGroup: (
    groupKey: string,
    ids: readonly string[],
  ) => void;
  wholeSlideNucleusCount: number;
  onMaterializeWholeSlideNucleus: (
    chunkId: string,
    instanceIndex: number,
    expectedOrdinal?: number,
  ) => string | null;
  wholeSlideNucleiVisible: boolean;
  onWholeSlideNucleiVisibleChange: (visible: boolean) => void;
  selectedAnnotationId: string | null;
  onSelectAnnotation: (id: string | null) => void;
  onDeleteAnnotation: (id: string) => void;
  onDeleteAllAnnotations: () => void;
  onAnnotateWholeImage: () => void;
  onSetAnnotationColor: (
    id: string,
    color: [number, number, number],
  ) => void;
  onRenameAnnotation: (id: string, name: string) => void;
  annotationCanUndo: boolean;
  onUndoAnnotation: () => void;
  annotationCanRedo: boolean;
  onRedoAnnotation: () => void;
  annotationsExporting: boolean;
  annotationExportError: string | null;
  onExportAnnotations: () => void;
  annotationsImporting: boolean;
  annotationImportError: string | null;
  onImportAnnotations: (file: File) => void;
  isAnchor: boolean;
  canLink: boolean;
  synchronized: boolean;
  canClosePane: boolean;
  onOpenToolChange: (tool: MinimalViewerTool) => void;
  actions: MinimalPaneActions;
}) {
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null);
  const {
    active,
    annotationCanUndo,
    annotationCanRedo,
    onOpenToolChange,
    onRedoAnnotation,
    onUndoAnnotation,
    openTool,
  } = props;

  useEffect(() => {
    if (!active || !openTool) return;

    const onDocumentKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const editingText =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable);
      if (openTool === "annotations" && !editingText) {
        const key = event.key.toLowerCase();
        const modifier = event.metaKey || event.ctrlKey;
        const redoShortcut =
          modifier &&
          ((key === "z" && event.shiftKey) ||
            (key === "y" && !event.shiftKey));
        if (redoShortcut && annotationCanRedo) {
          event.preventDefault();
          onRedoAnnotation();
          return;
        }
        if (
          modifier &&
          key === "z" &&
          !event.shiftKey &&
          annotationCanUndo
        ) {
          event.preventDefault();
          onUndoAnnotation();
          return;
        }
      }
      if (event.key !== "Escape") return;
      onOpenToolChange(null);
      requestAnimationFrame(() => lastTriggerRef.current?.focus());
    };
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => {
      document.removeEventListener("keydown", onDocumentKeyDown);
    };
  }, [
    onOpenToolChange,
    openTool,
    active,
    annotationCanUndo,
    annotationCanRedo,
    onRedoAnnotation,
    onUndoAnnotation,
  ]);

  if (!props.active) return null;

  const toggleTool = (
    tool: Exclude<MinimalViewerTool, null>,
    trigger: HTMLButtonElement,
  ) => {
    lastTriggerRef.current = trigger;
    // Annotations reopens as it was left: a list hidden with the toolbar's
    // list button stays hidden. Selecting on the slide, a finished run or a
    // dropped GeoJSON still bring it back (MinimalPane).
    const nextTool = openTool === tool ? null : tool;
    props.onOpenToolChange(nextTool);
  };
  const hasImage = props.sessionId !== null;

  const splitStyle = props.screenRect
    ? splitVariables(props.screenRect)
    : undefined;
  const inspectorOnSplit =
    props.screenRect !== null &&
    props.screenRect.height >= MIN_SPLIT_HEIGHT_FOR_INSPECTOR;

  let inspector: ReactNode = null;
  if (openTool === "info" && hasImage) {
    inspector = (
      <section
        id="minimal-info-tools"
        className="minimal-tool-surface"
        role="dialog"
        aria-modal="false"
        aria-labelledby="minimal-info-tools-title"
      >
        <InfoPanel fileName={props.fileName} metadata={props.metadata} />
      </section>
    );
  } else if (openTool === "pane") {
    inspector = (
      <section
        id="minimal-pane-tools"
        className="minimal-tool-surface"
        role="dialog"
        aria-modal="false"
        aria-labelledby="minimal-pane-tools-title"
      >
        <header className="minimal-tool-heading">
          <h2 id="minimal-pane-tools-title">Pane</h2>
          <p className="file">{props.fileName ?? "Empty pane"}</p>
        </header>
        <MinimalPaneOptions
          variant="drawer"
          loading={props.loading}
          hasImage={hasImage}
          isAnchor={props.isAnchor}
          canLink={props.canLink}
          synchronized={props.synchronized}
          canClosePane={props.canClosePane}
          classLegend={props.classLegend}
          onRequestClose={() => props.onOpenToolChange(null)}
          actions={props.actions}
        />
      </section>
    );
  } else if (openTool === "channels" && hasImage) {
    inspector = (
      <section
        id="minimal-channel-tools"
        className="minimal-tool-surface"
        role="dialog"
        aria-modal="false"
        aria-labelledby="minimal-channel-tools-title"
      >
        <ChannelPanel controls={props.channels} fileName={props.fileName} />
      </section>
    );
  } else if (
    openTool === "annotations" &&
    props.annotationListOpen &&
    hasImage
  ) {
    inspector = (
      <section
        id="minimal-annotation-list-tools"
        className="minimal-tool-surface"
        role="dialog"
        aria-modal="false"
        aria-labelledby="minimal-annotation-list-tools-title"
      >
        <AnnotationListPanel
          fileName={props.fileName}
          measurementSession={props.measurementSession}
          measurementPixelType={props.channels.sourcePixelType}
          annotations={props.annotations}
          groups={props.annotationGroups}
          wholeSlideGroup={props.wholeSlideGroup}
          groupOpen={props.annotationGroupOpen}
          onGroupOpenChange={props.onAnnotationGroupOpenChange}
          displayActions={props.annotationDisplayActions}
          styleResolver={props.annotationStyleResolver}
          onDeleteAnnotationGroup={props.onDeleteAnnotationGroup}
          channels={props.channels.channels}
          channelsVisible={props.channels.channelsVisible}
          smartSegmentation={props.smartSegmentation}
          wholeSlideSegmentation={props.wholeSlideSegmentation}
          wholeSlideNucleusCount={props.wholeSlideNucleusCount}
          onMaterializeWholeSlideNucleus={props.onMaterializeWholeSlideNucleus}
          wholeSlideNucleiVisible={props.wholeSlideNucleiVisible}
          selectedAnnotationId={props.selectedAnnotationId}
          exporting={props.annotationsExporting}
          exportError={props.annotationExportError}
          importing={props.annotationsImporting}
          importError={props.annotationImportError}
          onSelectAnnotation={props.onSelectAnnotation}
          onDeleteAnnotation={props.onDeleteAnnotation}
          onDeleteAllAnnotations={props.onDeleteAllAnnotations}
          onWholeSlideNucleiVisibleChange={
            props.onWholeSlideNucleiVisibleChange
          }
          onSetAnnotationColor={props.onSetAnnotationColor}
          onRenameAnnotation={props.onRenameAnnotation}
          onExport={props.onExportAnnotations}
          onImport={props.onImportAnnotations}
        />
      </section>
    );
  }

  return createPortal(
    <>
      {/* The tool rail's buttons (design system ToolRail). The rail strip
          itself is a fixed column of the workspace grid; the active pane
          fills it, so the buttons always act on the focused split. */}
      <nav
        className="minimal-tool-rail"
        role="toolbar"
        aria-label="Inspectors"
        aria-orientation="vertical"
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <button
          type="button"
          className={openTool === "info" ? "selected" : ""}
          disabled={!hasImage}
          aria-label="Info"
          aria-pressed={openTool === "info"}
          aria-expanded={openTool === "info"}
          aria-controls="minimal-info-tools"
          title={hasImage ? "Info" : "Open an image to view its info"}
          onClick={(event) => toggleTool("info", event.currentTarget)}
        >
          <ToolIcon icon={IconInfoSquareRounded} />
        </button>
        <button
          type="button"
          className={openTool === "pane" ? "selected" : ""}
          aria-label="Pane"
          aria-pressed={openTool === "pane"}
          aria-expanded={openTool === "pane"}
          aria-controls="minimal-pane-tools"
          title="Pane"
          onClick={(event) => toggleTool("pane", event.currentTarget)}
        >
          <ToolIcon icon={IconLayout} />
        </button>
        <button
          type="button"
          className={openTool === "channels" ? "selected" : ""}
          disabled={!hasImage}
          aria-label="Channels"
          aria-pressed={openTool === "channels"}
          aria-expanded={openTool === "channels"}
          aria-controls="minimal-channel-tools"
          title={hasImage ? "Channels" : "Open an image to adjust channels"}
          onClick={(event) => toggleTool("channels", event.currentTarget)}
        >
          <ToolIcon icon={IconLayersSubtract} />
        </button>
        <button
          type="button"
          className={openTool === "annotations" ? "selected" : ""}
          disabled={!hasImage || props.loading}
          aria-label="Annotations"
          aria-pressed={openTool === "annotations"}
          aria-expanded={openTool === "annotations"}
          aria-controls="minimal-annotations-tools"
          title={
            !hasImage
              ? "Open an image to annotate"
              : props.loading
                ? "Annotations are paused while the image changes"
                : "Annotations"
          }
          onClick={(event) => toggleTool("annotations", event.currentTarget)}
        >
          <ToolIcon icon={IconAnnotationBlob} />
        </button>
      </nav>
      {inspector && (
        <div
          className={`minimal-floating-chrome${inspectorOnSplit ? " on-split" : ""}`}
          style={inspectorOnSplit ? splitStyle : undefined}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          {inspector}
        </div>
      )}
      {openTool === "annotations" && !props.loading && hasImage && (
        <AnnotationToolbar
          activeTool={props.annotationTool}
          onToolChange={props.onAnnotationToolChange}
          listOpen={props.annotationListOpen}
          onListOpenChange={props.onAnnotationListOpenChange}
          onAnnotateWholeImage={props.onAnnotateWholeImage}
          channels={props.channels.channels}
          smartSegmentation={props.smartSegmentation}
        />
      )}
    </>,
    document.body,
  );
}
