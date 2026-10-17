import { AnnotationRow, type AnnotationRowActions } from "./AnnotationRow";
import { VirtualAnnotationList } from "./VirtualAnnotationList";
import { WholeSlideAnnotationCollection } from "./WholeSlideAnnotationCollection";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconFileExport,
  IconFileImport,
  IconSparkles,
  IconTrash,
} from "@tabler/icons-react";
import { AnnotationMeasurementDetails } from "./AnnotationMeasurementDetails";
import { AnnotationDisplaySettings } from "./AnnotationDisplaySettings";
import { AnnotationGroup, type AnnotationGroupChips } from "./AnnotationGroup";
import { getUniqueSegmentationColor } from "../../lib/geojson";
import {
  WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
  type ImageAnnotation,
} from "../../types";
import type { MinimalChannel } from "../useMinimalChannels";
import type { ImageSession } from "../model/imageSession";
import type { MinimalSmartSegmentationController } from "../useMinimalSmartSegmentation";
import type { MinimalWholeSlideSegmentationController } from "../useMinimalWholeSlideSegmentation";
import type { AnnotationDisplayGroup } from "../lib/annotationGroups";
import {
  ANNOTATION_DEFAULT_COLOR,
  annotationClassKey,
  annotationGroupKey,
  classColorFor,
  type AnnotationStyleResolver,
} from "../model/annotationDisplay";
import type {
  AnnotationDisplayActions,
  AnnotationGroupView,
} from "../useMinimalAnnotationDisplay";

// Matches the class cap in the display settings: never cut a list silently.
const CLASS_SUBGROUP_LIMIT = 64;
const VIRTUAL_ROW_THRESHOLD = 100;

function classSubgroupKey(groupKey: string, classKey: string) {
  return `${groupKey}\u0000class:${classKey}`;
}

function groupChips(view: AnnotationGroupView): AnnotationGroupChips {
  if (view.colorBy === "class") {
    return {
      dots: view.classes
        .slice(0, 4)
        .map((entry) => classColorFor(view.display, entry)),
    };
  }
  if (view.colorBy === "unique") {
    return {
      dots: [0, 1, 2, 3].map((index) => {
        const [r, g, b] = getUniqueSegmentationColor(index);
        return [r, g, b];
      }),
    };
  }
  if (view.colorBy === "single") return { ring: view.display.color };
  return {
    ring: view.group.annotations[0]?.color ?? ANNOTATION_DEFAULT_COLOR,
  };
}

function annotationCountLabel(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? "annotation" : "annotations"}`;
}

function annotationRowId(annotation: ImageAnnotation) {
  return annotation.id;
}

function AnnotationRows(props: {
  annotations: ImageAnnotation[];
  selectedAnnotationId: string | null;
  actions: AnnotationRowActions;
  styleResolver: AnnotationStyleResolver;
  label: string;
}) {
  if (props.annotations.length <= VIRTUAL_ROW_THRESHOLD) {
    return (
      <ul className="minimal-annotation-list-rows">
        {props.annotations.map((annotation) => (
          <AnnotationRow
            key={annotation.id}
            annotation={annotation}
            displayColor={props.styleResolver(annotation).color}
            selected={annotation.id === props.selectedAnnotationId}
            actions={props.actions}
          />
        ))}
      </ul>
    );
  }
  return (
    <VirtualAnnotationList
      items={props.annotations}
      selectedAnnotationId={props.selectedAnnotationId}
      getId={annotationRowId}
      renderRow={(annotation) => (
        <AnnotationRow
          key={annotation.id}
          annotation={annotation}
          displayColor={props.styleResolver(annotation).color}
          selected={annotation.id === props.selectedAnnotationId}
          actions={props.actions}
        />
      )}
      label={props.label}
    />
  );
}

export function AnnotationListPanel(props: {
  fileName: string | null;
  measurementSession: ImageSession | null;
  measurementPixelType: string;
  annotations: ImageAnnotation[];
  groups: AnnotationGroupView[];
  displayActions: AnnotationDisplayActions;
  styleResolver: AnnotationStyleResolver;
  onDeleteAnnotationGroup: (
    groupKey: string,
    ids: readonly string[],
  ) => void;
  channels: MinimalChannel[];
  channelsVisible: boolean[];
  smartSegmentation: MinimalSmartSegmentationController;
  wholeSlideSegmentation: MinimalWholeSlideSegmentationController;
  wholeSlideNucleusCount: number;
  onMaterializeWholeSlideNucleus: (
    chunkId: string,
    instanceIndex: number,
    expectedOrdinal?: number,
  ) => string | null;
  wholeSlideNucleiVisible: boolean;
  selectedAnnotationId: string | null;
  exporting: boolean;
  exportError: string | null;
  importing: boolean;
  importError: string | null;
  onSelectAnnotation: (id: string | null) => void;
  onDeleteAnnotation: (id: string) => void;
  onDeleteAllAnnotations: () => void;
  onWholeSlideNucleiVisibleChange: (visible: boolean) => void;
  onSetAnnotationColor: (
    id: string,
    color: [number, number, number],
  ) => void;
  onRenameAnnotation: (id: string, name: string) => void;
  onExport: () => void;
  onImport: (file: File) => void;
}) {
  const importInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [wholeSlideSetupOpen, setWholeSlideSetupOpen] = useState(false);
  const [settingsGroupKey, setSettingsGroupKey] = useState<string | null>(null);
  const [returnToGroupKey, setReturnToGroupKey] = useState<string | null>(null);
  const [expandedClassLists, setExpandedClassLists] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [groupOpenOverrides, setGroupOpenOverrides] = useState<
    ReadonlyMap<string, boolean>
  >(() => new Map());
  const rowActionCallbacksRef = useRef({
    select: props.onSelectAnnotation,
    delete: props.onDeleteAnnotation,
    setColor: props.onSetAnnotationColor,
    rename: props.onRenameAnnotation,
  });
  rowActionCallbacksRef.current = {
    select: props.onSelectAnnotation,
    delete: props.onDeleteAnnotation,
    setColor: props.onSetAnnotationColor,
    rename: props.onRenameAnnotation,
  };
  // Row actions stay identity-stable while still invoking the latest pane
  // callbacks. This lets unchanged rows skip React work as the document grows.
  const rowActions = useMemo<AnnotationRowActions>(
    () => ({
      select: (id) => rowActionCallbacksRef.current.select(id),
      delete: (id) => rowActionCallbacksRef.current.delete(id),
      setColor: (id, color) =>
        rowActionCallbacksRef.current.setColor(id, color),
      rename: (id, name) => rowActionCallbacksRef.current.rename(id, name),
    }),
    [],
  );

  const confirmDeleteAll = () => {
    const count = totalAnnotationCount;
    if (count === 0 || props.wholeSlideSegmentation.running) return;
    const confirmed = window.confirm(
      props.wholeSlideNucleusCount > 0
        ? `Delete all ${count.toLocaleString()} annotations? The whole-slide nuclei cannot be restored with Undo.`
        : `Delete all ${count.toLocaleString()} annotations? You can restore them with Undo.`,
    );
    if (confirmed) props.onDeleteAllAnnotations();
  };

  const confirmDeleteGroup = (group: AnnotationDisplayGroup) => {
    const count = group.annotations.length;
    if (count === 0) return false;
    const confirmed = window.confirm(
      `Delete ${annotationCountLabel(count)} in “${group.label}”? You can restore them with Undo.`,
    );
    if (confirmed) {
      props.onDeleteAnnotationGroup(
        group.key,
        group.annotations.map((annotation) => annotation.id),
      );
    }
    return confirmed;
  };

  const hasWholeSlideNuclei =
    props.wholeSlideNucleusCount > 0 || props.wholeSlideSegmentation.running;
  const wholeSlidePlan = props.wholeSlideSegmentation.plan;
  const wholeSlideControlsDisabled =
    props.smartSegmentation.busy || props.smartSegmentation.globallyBusy;
  const wholeSlideRunError = props.wholeSlideSegmentation.error;
  const groupViews = props.groups;
  const ordinaryAnnotationCount = groupViews.reduce(
    (count, view) => count + view.group.annotations.length,
    0,
  );
  const totalAnnotationCount =
    ordinaryAnnotationCount + props.wholeSlideNucleusCount;
  const selectedAnnotation = props.selectedAnnotationId
    ? props.annotations.find(
        (annotation) => annotation.id === props.selectedAnnotationId,
      )
    : null;
  // The selection's group, plus its class subgroup when the group has classes,
  // open so the selected row is in the list and scrolls into view.
  const selectedOpenKeys = useMemo(() => {
    if (
      !selectedAnnotation ||
      selectedAnnotation.collectionId === WHOLE_SLIDE_NUCLEI_COLLECTION_ID
    ) {
      return null;
    }
    const groupKey = annotationGroupKey(selectedAnnotation);
    const view = groupViews.find((entry) => entry.group.key === groupKey);
    return view?.hasClasses
      ? [groupKey, classSubgroupKey(groupKey, annotationClassKey(selectedAnnotation))]
      : [groupKey];
  }, [groupViews, selectedAnnotation]);
  const selectedOpenSignature = selectedOpenKeys?.join("\u0001") ?? null;
  useEffect(() => {
    if (!selectedOpenSignature) return;
    const keys = selectedOpenSignature.split("\u0001");
    setGroupOpenOverrides((current) => {
      if (keys.every((key) => current.get(key) === true)) return current;
      const next = new Map(current);
      for (const key of keys) next.set(key, true);
      return next;
    });
  }, [selectedOpenSignature]);

  const settingsView = settingsGroupKey
    ? groupViews.find((view) => view.group.key === settingsGroupKey) ?? null
    : null;
  // A group can vanish under open settings (deleted here, undone in a mirror).
  useEffect(() => {
    if (settingsGroupKey && !settingsView) setSettingsGroupKey(null);
  }, [settingsGroupKey, settingsView]);

  const closeSettings = useCallback(() => {
    setReturnToGroupKey(settingsGroupKey);
    setSettingsGroupKey(null);
  }, [settingsGroupKey]);

  // Back from display settings lands on the same group, scrolled into view.
  useEffect(() => {
    if (!returnToGroupKey || settingsGroupKey) return;
    const head = panelRef.current?.querySelector<HTMLElement>(
      `[data-group-key="${CSS.escape(returnToGroupKey)}"]`,
    );
    head?.scrollIntoView({ block: "nearest" });
    head?.querySelector<HTMLElement>(".minimal-group-toggle")?.focus();
    setReturnToGroupKey(null);
  }, [returnToGroupKey, settingsGroupKey]);

  useEffect(() => {
    if (!props.wholeSlideSegmentation.running) return;
    setWholeSlideSetupOpen(false);
  }, [props.wholeSlideSegmentation.running]);

  const annotationSummary = [
    totalAnnotationCount > 0
      ? annotationCountLabel(totalAnnotationCount)
      : null,
    props.wholeSlideSegmentation.running ? "processing" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const runWholeSlide = () => {
    if (!wholeSlidePlan || wholeSlideControlsDisabled) return;
    if (
      props.wholeSlideNucleusCount > 0 &&
      !window.confirm(
        `Replace the current nuclei collection containing ${props.wholeSlideNucleusCount.toLocaleString()} annotations? This cannot be undone.`,
      )
    ) {
      return;
    }
    void props.wholeSlideSegmentation.run(
      props.smartSegmentation.channel,
      props.smartSegmentation.modelId,
    );
  };

  const displayGroupOpen = (group: AnnotationDisplayGroup) =>
    groupOpenOverrides.get(group.key) ?? (group.kind === 'imported' || group.annotations.length <= 8);

  const setOpen = (key: string, open: boolean) => {
    setGroupOpenOverrides((current) => {
      if (current.get(key) === open) return current;
      const next = new Map(current);
      next.set(key, open);
      return next;
    });
  };

  const renderClassSubgroups = (view: AnnotationGroupView) => {
    const { display, group } = view;
    const expanded = expandedClassLists.has(group.key);
    const shown = expanded
      ? view.classes
      : view.classes.slice(0, CLASS_SUBGROUP_LIMIT);
    const remaining = view.classes.length - shown.length;
    return (
      <div className="minimal-group-sub-rows">
        {shown.map((entry) => {
          const key = classSubgroupKey(group.key, entry.key);
          const open = groupOpenOverrides.get(key) ?? false;
          const visible = !display.hiddenClasses.has(entry.key);
          return (
            <section
              key={entry.key}
              className={`minimal-annotation-group${visible ? "" : " hidden"}`}
              aria-label={`${entry.name} class`}
            >
              <AnnotationGroup
                groupKey={key}
                label={entry.name}
                count={entry.count}
                chips={{ dots: [classColorFor(display, entry)] }}
                open={open}
                onOpenChange={(next) => setOpen(key, next)}
                visible={visible}
                visibilityHint="⌥ click to show only this class"
                onVisibleChange={(nextVisible, isolate) =>
                  isolate
                    ? props.displayActions.isolateClass(group.key, entry.key)
                    : props.displayActions.setClassVisible(
                        group.key,
                        entry.key,
                        nextVisible,
                      )
                }
                onOpenSettings={() => setSettingsGroupKey(group.key)}
              />
              {open && (
                <AnnotationRows
                  key={`${key}:${display.show}`}
                  annotations={entry.annotations}
                  selectedAnnotationId={props.selectedAnnotationId}
                  actions={rowActions}
                  styleResolver={props.styleResolver}
                  label={`${entry.name} list`}
                />
              )}
            </section>
          );
        })}
        {remaining > 0 && (
          <button
            type="button"
            className="minimal-class-more"
            onClick={() =>
              setExpandedClassLists((current) => new Set(current).add(group.key))
            }
          >
            Show {remaining.toLocaleString()} more {remaining === 1 ? "class" : "classes"}
          </button>
        )}
      </div>
    );
  };

  const wholeSlideSetup = wholeSlideSetupOpen && (
    <section
      className="minimal-whole-slide-setup"
      aria-label="Whole-image nuclei segmentation setup"
    >
      <header>
        <div>
          <strong>Segment nuclei</strong>
          <span>Across the whole image</span>
        </div>
        <button
          type="button"
          aria-label="Close whole-image segmentation setup"
          onClick={() => setWholeSlideSetupOpen(false)}
        >
          Close
        </button>
      </header>
      <div className="minimal-whole-slide-setup-fields">
        <label>
          <span>Model</span>
          <select
            value={props.smartSegmentation.modelId}
            disabled={
              wholeSlideControlsDisabled ||
              props.smartSegmentation.models.length === 0
            }
            onChange={(event) =>
              props.smartSegmentation.setModel(event.currentTarget.value)
            }
          >
            {props.smartSegmentation.models.length === 0 && (
              <option value={props.smartSegmentation.modelId}>Loading…</option>
            )}
            {props.smartSegmentation.models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name}
                {model.available ? "" : " (download on first use)"}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Channel</span>
          <select
            value={props.smartSegmentation.channel}
            disabled={wholeSlideControlsDisabled || props.channels.length === 0}
            onChange={(event) =>
              props.smartSegmentation.setChannel(
                Number(event.currentTarget.value),
              )
            }
          >
            {props.channels.map((channel) => (
              <option key={channel.index} value={channel.index}>
                {channel.index + 1} · {channel.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="minimal-whole-slide-setup-summary">
        <span>
          {wholeSlidePlan
            ? `${wholeSlidePlan.totalFields.toLocaleString()} sequential fields`
            : props.wholeSlideSegmentation.planError ??
              "Could not prepare whole-image segmentation"}
        </span>
        <span>You can stop after the current field and keep partial results.</span>
      </div>
      <button
        type="button"
        className="minimal-whole-slide-start"
        disabled={wholeSlideControlsDisabled || wholeSlidePlan === null}
        onClick={runWholeSlide}
      >
        <IconSparkles aria-hidden="true" size={15} stroke={1.7} />
        <span>
          {props.wholeSlideNucleusCount > 0
            ? "Replace and run again"
            : "Start segmentation"}
        </span>
      </button>
    </section>
  );

  if (settingsView) {
    return (
      <aside ref={panelRef} className="minimal-annotation-panel">
        <AnnotationDisplaySettings
          key={settingsView.group.key}
          view={settingsView}
          actions={props.displayActions}
          onBack={closeSettings}
          onDeleteGroup={() => {
            if (confirmDeleteGroup(settingsView.group)) setSettingsGroupKey(null);
          }}
        />
      </aside>
    );
  }

  return (
    <aside ref={panelRef} className="minimal-annotation-panel">
      <header className="minimal-annotation-list-heading">
        <div className="minimal-annotation-list-heading-copy">
          <h2 id="minimal-annotation-list-tools-title">Annotations</h2>
          <p>{props.fileName ?? "Image"}</p>
          <div className="minimal-annotation-list-meta" aria-live="polite">
            <span>
              {annotationSummary || "No annotations yet"}
            </span>
          </div>
        </div>
        <div className="minimal-annotation-list-heading-actions">
          <input
            ref={importInputRef}
            type="file"
            accept=".geojson,.json,application/geo+json,application/json"
            className="minimal-file-input"
            aria-label="Choose GeoJSON"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) props.onImport(file);
              event.currentTarget.value = "";
            }}
          />
          <button
            type="button"
            className="minimal-annotation-export"
            aria-label="Import GeoJSON"
            title="Import annotations or segmentation from GeoJSON"
            disabled={
              !props.fileName ||
              props.importing ||
              props.exporting ||
              props.wholeSlideSegmentation.running
            }
            onClick={() => importInputRef.current?.click()}
          >
            <IconFileImport aria-hidden="true" size={16} stroke={1.6} />
            <span>{props.importing ? "Loading…" : "Import"}</span>
          </button>
          <button
            type="button"
            className="minimal-annotation-export"
            aria-label="Export annotations"
            title={
              props.exporting
                ? "Saving annotations"
                : props.wholeSlideSegmentation.running
                ? "Wait for whole-slide segmentation to finish before exporting"
                : totalAnnotationCount > 0
                ? "Export annotations"
                : "Draw an annotation before exporting"
            }
            disabled={
              props.importing ||
              props.exporting ||
              props.wholeSlideSegmentation.running ||
              totalAnnotationCount === 0
            }
            onClick={props.onExport}
          >
            <IconFileExport aria-hidden="true" size={16} stroke={1.6} />
            <span>{props.exporting ? "Saving…" : "Export"}</span>
          </button>
        </div>
      </header>
      <div className="minimal-annotation-list-content">
        {props.importError && (
          <p className="minimal-annotation-export-error" role="alert">
            {props.importError}
          </p>
        )}
        {props.exportError && (
          <p className="minimal-annotation-export-error" role="alert">
            {props.exportError}
          </p>
        )}
        {wholeSlideRunError && (
          <p className="minimal-whole-slide-error" role="alert">
            Whole-image segmentation failed: {wholeSlideRunError}
          </p>
        )}
        {selectedAnnotation && props.measurementSession && (
          <AnnotationMeasurementDetails
            key={`${props.measurementSession.id}:${selectedAnnotation.id}`}
            annotation={selectedAnnotation}
            session={props.measurementSession}
            channels={props.channels}
            channelsVisible={props.channelsVisible}
            pixelType={props.measurementPixelType}
          />
        )}
        {!hasWholeSlideNuclei && !wholeSlideSetupOpen && (
          <button
            type="button"
            className="minimal-whole-slide-launch"
            disabled={wholeSlideControlsDisabled}
            onClick={() => setWholeSlideSetupOpen(true)}
          >
            <IconSparkles aria-hidden="true" size={16} stroke={1.7} />
            <span>
              <strong>Segment whole image</strong>
              <small>Create an editable nuclei collection</small>
            </span>
          </button>
        )}
        {wholeSlideSetup}
        <WholeSlideAnnotationCollection
          annotations={props.annotations}
          wholeSlideSegmentation={props.wholeSlideSegmentation}
          wholeSlideNucleusCount={props.wholeSlideNucleusCount}
          wholeSlideNucleiVisible={props.wholeSlideNucleiVisible}
          selectedAnnotationId={props.selectedAnnotationId}
          rowActions={rowActions}
          onMaterializeWholeSlideNucleus={props.onMaterializeWholeSlideNucleus}
          onWholeSlideNucleiVisibleChange={props.onWholeSlideNucleiVisibleChange}
          onRunAgain={() => setWholeSlideSetupOpen(true)}
          controlsDisabled={wholeSlideControlsDisabled}
        />
        {totalAnnotationCount === 0 &&
        !hasWholeSlideNuclei &&
        !wholeSlideSetupOpen ? (
          <p className="minimal-annotation-list-empty">
            Pick Freehand and draw on the image.
          </p>
        ) : (
          groupViews.map((view) => {
            const { display, group } = view;
            const open = displayGroupOpen(group);
            const visible = !display.hidden;
            return (
              <section
                key={group.key}
                className={`minimal-annotation-group${visible ? "" : " hidden"}`}
                aria-label={`${group.label} annotation group`}
              >
                <AnnotationGroup
                  groupKey={group.key}
                  label={group.label}
                  count={view.listed.length}
                  chips={groupChips(view)}
                  open={open}
                  onOpenChange={(next) => setOpen(group.key, next)}
                  visible={visible}
                  onVisibleChange={(nextVisible) =>
                    props.displayActions.setGroupVisible(group.key, nextVisible)
                  }
                  onOpenSettings={() => setSettingsGroupKey(group.key)}
                />
                {open &&
                  (view.hasClasses ? (
                    renderClassSubgroups(view)
                  ) : (
                    <AnnotationRows
                      key={`${group.key}:${display.show}`}
                      annotations={view.listed}
                      selectedAnnotationId={props.selectedAnnotationId}
                      actions={rowActions}
                      styleResolver={props.styleResolver}
                      label={`${group.label} list`}
                    />
                  ))}
              </section>
            );
          })
        )}
      </div>
      {totalAnnotationCount > 0 && (
        <footer className="minimal-annotation-list-footer">
          <button
            type="button"
            className="minimal-annotation-delete-all"
            title={
              props.wholeSlideSegmentation.running
                ? "Wait for whole-slide segmentation to stop before deleting annotations"
                : props.wholeSlideNucleusCount > 0
                ? "Delete all annotations — whole-slide nuclei cannot be restored with Undo"
                : "Delete all annotations — Undo can restore them"
            }
            disabled={props.wholeSlideSegmentation.running}
            onClick={confirmDeleteAll}
          >
            <IconTrash aria-hidden="true" size={15} stroke={1.6} />
            <span>Delete all</span>
          </button>
        </footer>
      )}
    </aside>
  );
}
