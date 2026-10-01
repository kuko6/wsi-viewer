import { type ComponentType, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
  IconChevronLeft,
  IconChevronRight,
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
import type { ImportedSegmentationDisplayMode } from "../lib/importedSegmentationAnnotations";
import { AnnotationListPanel } from "./AnnotationListPanel";
import type { ImageSession } from "../model/imageSession";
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

function ToolIcon({ icon: Icon }: { icon: IconComponent }) {
  return <Icon aria-hidden="true" size={19} stroke={1.6} />;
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
  toolDockHidden: boolean;
  annotationTool: MinimalAnnotationTool;
  onAnnotationToolChange: (tool: MinimalAnnotationTool) => void;
  annotations: ImageAnnotation[];
  hiddenAnnotationGroupKeys: ReadonlySet<string>;
  importedDisplayModes: ReadonlyMap<string, ImportedSegmentationDisplayMode>;
  onImportedDisplayModeChange: (
    groupKey: string,
    mode: ImportedSegmentationDisplayMode,
  ) => void;
  onAnnotationGroupVisibleChange: (
    groupKey: string,
    visible: boolean,
  ) => void;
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
  onToolDockHiddenChange: (hidden: boolean) => void;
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
    toolDockHidden,
  } = props;

  useEffect(() => {
    if (!active || !openTool || toolDockHidden) return;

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
    toolDockHidden,
  ]);

  if (!props.active) return null;

  const toggleTool = (
    tool: Exclude<MinimalViewerTool, null>,
    trigger: HTMLButtonElement,
  ) => {
    lastTriggerRef.current = trigger;
    const nextTool = openTool === tool ? null : tool;
    if (nextTool === "annotations") {
      props.onAnnotationListOpenChange(true);
    }
    props.onOpenToolChange(nextTool);
  };
  const hasImage = props.sessionId !== null;

  return createPortal(
    <>
      <div
        className={[
          "minimal-floating-chrome",
          openTool ? "open" : "",
          props.toolDockHidden ? "hidden" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {!props.toolDockHidden && openTool === "info" && hasImage && (
          <section
            id="minimal-info-tools"
            className="minimal-tool-surface minimal-info-drawer"
            role="dialog"
            aria-modal="false"
            aria-labelledby="minimal-info-tools-title"
          >
            <InfoPanel fileName={props.fileName} metadata={props.metadata} />
          </section>
        )}

        {!props.toolDockHidden && openTool === "pane" && (
          <section
            id="minimal-pane-tools"
            className="minimal-tool-surface minimal-pane-menu"
            role="dialog"
            aria-modal="false"
            aria-labelledby="minimal-pane-tools-title"
          >
            <header className="minimal-tool-heading">
              <div>
                <h2 id="minimal-pane-tools-title">Pane</h2>
                <p>{props.fileName ?? "Empty pane"}</p>
              </div>
            </header>
            <MinimalPaneOptions
              variant="drawer"
              loading={props.loading}
              hasImage={hasImage}
              isAnchor={props.isAnchor}
              canLink={props.canLink}
              synchronized={props.synchronized}
              canClosePane={props.canClosePane}
              onRequestClose={() => props.onOpenToolChange(null)}
              actions={props.actions}
            />
          </section>
        )}

        {!props.toolDockHidden && openTool === "channels" && hasImage && (
          <section
            id="minimal-channel-tools"
            className="minimal-tool-surface minimal-channel-drawer"
            role="dialog"
            aria-modal="false"
            aria-labelledby="minimal-channel-tools-title"
          >
            <ChannelPanel
              controls={props.channels}
              fileName={props.fileName}
            />
          </section>
        )}

        {!props.toolDockHidden &&
          openTool === "annotations" &&
          props.annotationListOpen &&
          hasImage && (
            <section
              id="minimal-annotation-list-tools"
              className="minimal-tool-surface minimal-annotation-drawer"
              role="dialog"
              aria-modal="false"
              aria-labelledby="minimal-annotation-list-tools-title"
            >
              <AnnotationListPanel
                fileName={props.fileName}
                measurementSession={props.measurementSession}
                measurementPixelType={props.channels.sourcePixelType}
                annotations={props.annotations}
                hiddenAnnotationGroupKeys={props.hiddenAnnotationGroupKeys}
                importedDisplayModes={props.importedDisplayModes}
                onImportedDisplayModeChange={props.onImportedDisplayModeChange}
                onAnnotationGroupVisibleChange={
                  props.onAnnotationGroupVisibleChange
                }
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
          )}

        {props.toolDockHidden
          ? (
            <button
              type="button"
              className="minimal-edge-reveal"
              aria-label="Show pane tools"
              title="Show tools"
              onClick={() => props.onToolDockHiddenChange(false)}
            >
              <IconChevronLeft aria-hidden="true" size={14} stroke={1.8} />
              {props.synchronized && (
                <span className="minimal-sync-indicator" aria-hidden="true" />
              )}
            </button>
          )
          : (
            <nav
              className="minimal-edge-launcher"
              role="toolbar"
              aria-label="Active pane tools"
              aria-orientation="vertical"
            >
              {/* Image info */}
              <button
                type="button"
                className={openTool === "info" ? "selected" : ""}
                disabled={!hasImage}
                aria-label="Image info"
                aria-pressed={openTool === "info"}
                aria-expanded={openTool === "info"}
                aria-controls="minimal-info-tools"
                title={hasImage ? "Info" : "Open an image to view its info"}
                onClick={(event) => toggleTool("info", event.currentTarget)}
              >
                <ToolIcon icon={IconInfoSquareRounded} />
              </button>
              {/* Pane tools */}
              <button
                type="button"
                className={openTool === "pane" ? "selected" : ""}
                aria-label={props.synchronized
                  ? "Pane controls — movement synchronized"
                  : "Pane controls"}
                aria-pressed={openTool === "pane"}
                aria-expanded={openTool === "pane"}
                aria-controls="minimal-pane-tools"
                title={props.synchronized
                  ? "Pane · movement synchronized"
                  : "Pane"}
                onClick={(event) => toggleTool("pane", event.currentTarget)}
              >
                <ToolIcon icon={IconLayout} />
                {props.synchronized && (
                  <span className="minimal-sync-indicator" aria-hidden="true" />
                )}
              </button>
              {/* Channel tools */}
              <button
                type="button"
                className={openTool === "channels" ? "selected" : ""}
                disabled={!hasImage}
                aria-label="Channel controls"
                aria-pressed={openTool === "channels"}
                aria-expanded={openTool === "channels"}
                aria-controls="minimal-channel-tools"
                title={hasImage
                  ? "Channels"
                  : "Open an image to adjust channels"}
                onClick={(event) => toggleTool("channels", event.currentTarget)}
              >
                <ToolIcon icon={IconLayersSubtract} />
              </button>
              {/* Annotation tools */}
              <button
                type="button"
                className={openTool === "annotations" ? "selected" : ""}
                disabled={!hasImage || props.loading}
                aria-label="Annotations controls"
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
                onClick={(event) =>
                  toggleTool("annotations", event.currentTarget)}
              >
                {/* TODO: find a better icon for this */}
                <ToolIcon icon={IconAnnotationBlob} />
              </button>
              {/* Hide tools */}
              <button
                type="button"
                className="minimal-dock-collapse"
                aria-label="Hide pane tools"
                title="Hide tools"
                onClick={() => {
                  // props.onOpenToolChange(null);
                  props.onToolDockHiddenChange(true);
                }}
              >
                <IconChevronRight aria-hidden="true" size={14} stroke={1.7} />
              </button>
            </nav>
          )}
      </div>
      {!props.toolDockHidden &&
        openTool === "annotations" &&
        !props.loading &&
        hasImage && (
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
