import { AnnotationRow, type AnnotationRowActions } from "./AnnotationRow";
import { VirtualAnnotationList } from "./VirtualAnnotationList";
import { WholeSlideAnnotationCollection } from "./WholeSlideAnnotationCollection";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  IconChevronDown,
  IconChevronRight,
  IconEye,
  IconEyeOff,
  IconFileExport,
  IconFileImport,
  IconPencil,
  IconSparkles,
  IconTrash,
} from "@tabler/icons-react";
import { AnnotationMeasurementDetails } from "./AnnotationMeasurementDetails";
import {
  importedSegmentationKind,
  type ImportedSegmentationDisplayMode,
} from "../lib/importedSegmentationAnnotations";
import {
  WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
  type ImageAnnotation,
} from "../../types";
import type { MinimalChannel } from "../useMinimalChannels";
import type { ImageSession } from "../model/imageSession";
import type { MinimalSmartSegmentationController } from "../useMinimalSmartSegmentation";
import type { MinimalWholeSlideSegmentationController } from "../useMinimalWholeSlideSegmentation";
import {
  annotationDisplayGroupKey,
  groupDisplayAnnotations,
  type AnnotationDisplayGroup,
} from "../lib/annotationGroups";

function annotationCountLabel(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? "annotation" : "annotations"}`;
}

function annotationRowId(annotation: ImageAnnotation) {
  return annotation.id;
}

function VirtualAnnotationRows(props: {
  annotations: ImageAnnotation[];
  selectedAnnotationId: string | null;
  actions: AnnotationRowActions;
  label: string;
}) {
  return (
    <VirtualAnnotationList
      items={props.annotations}
      selectedAnnotationId={props.selectedAnnotationId}
      getId={annotationRowId}
      renderRow={(annotation) => (
        <AnnotationRow
          key={annotation.id}
          annotation={annotation}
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
  const [wholeSlideSetupOpen, setWholeSlideSetupOpen] = useState(false);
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
    if (count === 0) return;
    const confirmed = window.confirm(
      `Delete ${annotationCountLabel(count)} in “${group.label}”? You can restore them with Undo.`,
    );
    if (confirmed) {
      props.onDeleteAnnotationGroup(
        group.key,
        group.annotations.map((annotation) => annotation.id),
      );
    }
  };

  const hasWholeSlideNuclei =
    props.wholeSlideNucleusCount > 0 || props.wholeSlideSegmentation.running;
  const wholeSlidePlan = props.wholeSlideSegmentation.plan;
  const wholeSlideControlsDisabled =
    props.smartSegmentation.busy || props.smartSegmentation.globallyBusy;
  const wholeSlideRunError = props.wholeSlideSegmentation.error;
  const displayGroups = useMemo(
    () => groupDisplayAnnotations(props.annotations),
    [props.annotations],
  );
  const listedAnnotationsByGroup = useMemo(() => {
    const listed = new Map<string, ImageAnnotation[]>();
    for (const group of displayGroups) {
      const mode = props.importedDisplayModes.get(group.key) ?? 'both';
      listed.set(
        group.key,
        group.kind === 'imported' && mode !== 'both'
          ? group.annotations.filter((annotation) =>
              importedSegmentationKind(annotation.collectionId) === mode,
            )
          : group.annotations,
      );
    }
    return listed;
  }, [displayGroups, props.importedDisplayModes]);
  const ordinaryAnnotationCount = displayGroups.reduce(
    (count, group) => count + group.annotations.length,
    0,
  );
  const totalAnnotationCount =
    ordinaryAnnotationCount + props.wholeSlideNucleusCount;
  const selectedDisplayGroupKey = useMemo(() => {
    if (!props.selectedAnnotationId) return null;
    const selected = props.annotations.find(
      (annotation) => annotation.id === props.selectedAnnotationId,
    );
    if (!selected) return null;
    const key = annotationDisplayGroupKey(selected);
    return key === WHOLE_SLIDE_NUCLEI_COLLECTION_ID ? null : key;
  }, [props.annotations, props.selectedAnnotationId]);
  const selectedAnnotation = props.selectedAnnotationId
    ? props.annotations.find(
        (annotation) => annotation.id === props.selectedAnnotationId,
      )
    : null;
  useEffect(() => {
    if (!selectedDisplayGroupKey) return;
    setGroupOpenOverrides((current) => {
      if (current.get(selectedDisplayGroupKey) === true) return current;
      const next = new Map(current);
      next.set(selectedDisplayGroupKey, true);
      return next;
    });
  }, [selectedDisplayGroupKey]);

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

  const toggleDisplayGroup = (group: AnnotationDisplayGroup) => {
    setGroupOpenOverrides((current) => {
      const next = new Map(current);
      const currentlyOpen =
        current.get(group.key) ?? (group.kind === 'imported' || group.annotations.length <= 8);
      next.set(group.key, !currentlyOpen);
      return next;
    });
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

  return (
    <aside className="minimal-annotation-panel">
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
          displayGroups.map((group) => {
            const open = displayGroupOpen(group);
            const visible = !props.hiddenAnnotationGroupKeys.has(group.key);
            const mode = props.importedDisplayModes.get(group.key) ?? 'both';
            const listedAnnotations = listedAnnotationsByGroup.get(group.key) ?? group.annotations;
            return (
              <section
                key={group.key}
                className={`minimal-annotation-collection minimal-annotation-display-group${visible ? "" : " hidden"}`}
                aria-label={`${group.label} annotation group`}
              >
                <div className="minimal-annotation-collection-heading">
                  <button
                    type="button"
                    className="minimal-annotation-collection-toggle"
                    aria-label={`${open ? "Collapse" : "Expand"} ${group.label}`}
                    aria-expanded={open}
                    onClick={() => toggleDisplayGroup(group)}
                  >
                    {open ? (
                      <IconChevronDown
                        aria-hidden="true"
                        size={15}
                        stroke={1.7}
                      />
                    ) : (
                      <IconChevronRight
                        aria-hidden="true"
                        size={15}
                        stroke={1.7}
                      />
                    )}
                  </button>
                  <span
                    className={`minimal-annotation-group-kind ${group.kind}`}
                    aria-hidden="true"
                  >
                    {group.kind === "smart" ? (
                      <IconSparkles size={14} stroke={1.7} />
                    ) : (
                      <IconPencil size={14} stroke={1.7} />
                    )}
                  </span>
                  <button
                    type="button"
                    className="minimal-annotation-collection-summary"
                    title={group.label}
                    onClick={() => toggleDisplayGroup(group)}
                  >
                    <strong>{group.label}</strong>
                    <span>
                      {listedAnnotations.length === group.annotations.length
                        ? annotationCountLabel(group.annotations.length)
                        : `${listedAnnotations.length.toLocaleString()} shown · ${group.annotations.length.toLocaleString()} total`}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="minimal-annotation-collection-visibility"
                    aria-label={`${visible ? "Hide" : "Show"} ${group.label}`}
                    title={`${visible ? "Hide" : "Show"} ${group.label}`}
                    aria-pressed={visible}
                    onClick={() =>
                      props.onAnnotationGroupVisibleChange(group.key, !visible)
                    }
                  >
                    {visible ? (
                      <IconEye aria-hidden="true" size={15} stroke={1.6} />
                    ) : (
                      <IconEyeOff aria-hidden="true" size={15} stroke={1.6} />
                    )}
                  </button>
                  <button
                    type="button"
                    className="minimal-annotation-delete"
                    aria-label={`Delete ${group.label}`}
                    title={`Delete ${group.label} — Undo can restore them`}
                    onClick={() => confirmDeleteGroup(group)}
                  >
                    <IconTrash aria-hidden="true" size={15} stroke={1.6} />
                  </button>
                </div>
                {open && (
                  <div className="minimal-annotation-collection-body">
                    {group.kind === 'imported' && (
                      <div className="minimal-imported-mode" role="group" aria-label={`Show ${group.label}`}>
                        {(['both', 'cell', 'nucleus'] as const).map((option) => (
                          <button
                            key={option}
                            type="button"
                            aria-pressed={mode === option}
                            onClick={() => props.onImportedDisplayModeChange(group.key, option)}
                          >
                            {option === 'both' ? 'Both' : option === 'cell' ? 'Cells' : 'Nuclei'}
                          </button>
                        ))}
                      </div>
                    )}
                    {listedAnnotations.length > 100 ? (
                      <VirtualAnnotationRows
                        key={`${group.key}:${mode}`}
                        annotations={listedAnnotations}
                        selectedAnnotationId={props.selectedAnnotationId}
                        actions={rowActions}
                        label={`${group.label} list`}
                      />
                    ) : (
                      <ul className="minimal-annotation-list-rows">
                        {listedAnnotations.map((annotation) => (
                          <AnnotationRow
                            key={annotation.id}
                            annotation={annotation}
                            selected={annotation.id === props.selectedAnnotationId}
                            actions={rowActions}
                          />
                        ))}
                      </ul>
                    )}
                  </div>
                )}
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
