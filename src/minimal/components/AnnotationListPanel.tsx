import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  IconChevronDown,
  IconChevronRight,
  IconEye,
  IconEyeOff,
  IconFileExport,
  IconPlayerStop,
  IconPencil,
  IconRefresh,
  IconSparkles,
  IconTrash,
} from "@tabler/icons-react";
import { hexToRgb, rgbToHex } from "../../lib/color";
import {
  WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
  type ImageAnnotation,
} from "../../types";
import type { MinimalChannel } from "../useMinimalChannels";
import type { MinimalSmartSegmentationController } from "../useMinimalSmartSegmentation";
import type { MinimalWholeSlideSegmentationController } from "../useMinimalWholeSlideSegmentation";
import {
  annotationDisplayGroupKey,
  groupDisplayAnnotations,
  type AnnotationDisplayGroup,
} from "../lib/annotationGroups";

type AnnotationRowActions = {
  select: (id: string) => void;
  delete: (id: string) => void;
  setColor: (id: string, color: [number, number, number]) => void;
  rename: (id: string, name: string) => void;
};

const ANNOTATION_PREVIEW_WIDTH = 26;
const ANNOTATION_PREVIEW_HEIGHT = 18;
const ANNOTATION_PREVIEW_PADDING = 2;
const ANNOTATION_PREVIEW_MAX_POINTS = 192;

function annotationPreviewPath(points: ImageAnnotation["points"]): string {
  const validPoints = points.filter(
    ([x, y]) => Number.isFinite(x) && Number.isFinite(y),
  );
  if (validPoints.length < 3) return "";

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [x, y] of validPoints) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }

  const width = maxX - minX;
  const height = maxY - minY;
  const availableWidth =
    ANNOTATION_PREVIEW_WIDTH - ANNOTATION_PREVIEW_PADDING * 2;
  const availableHeight =
    ANNOTATION_PREVIEW_HEIGHT - ANNOTATION_PREVIEW_PADDING * 2;
  const scale = Math.min(
    width > 0 ? availableWidth / width : Number.POSITIVE_INFINITY,
    height > 0 ? availableHeight / height : Number.POSITIVE_INFINITY,
  );
  if (!Number.isFinite(scale)) return "";

  const scaledWidth = width * scale;
  const scaledHeight = height * scale;
  const offsetX = (ANNOTATION_PREVIEW_WIDTH - scaledWidth) / 2;
  const offsetY = (ANNOTATION_PREVIEW_HEIGHT - scaledHeight) / 2;
  const pointStep = Math.max(
    1,
    Math.ceil(validPoints.length / ANNOTATION_PREVIEW_MAX_POINTS),
  );
  const commands: string[] = [];
  let previousPoint = "";

  for (let index = 0; index < validPoints.length; index += pointStep) {
    const [x, y] = validPoints[index];
    const previewX = (offsetX + (x - minX) * scale).toFixed(1);
    const previewY = (offsetY + (y - minY) * scale).toFixed(1);
    const point = `${previewX} ${previewY}`;
    if (point === previousPoint) continue;
    commands.push(`${commands.length === 0 ? "M" : "L"}${point}`);
    previousPoint = point;
  }

  return commands.length >= 3 ? `${commands.join(" ")} Z` : "";
}

const AnnotationRow = memo(function AnnotationRow(props: {
  annotation: ImageAnnotation;
  selected: boolean;
  actions: AnnotationRowActions;
}) {
  const { actions, annotation, selected } = props;
  const [editing, setEditing] = useState(false);
  const cancelledRenameRef = useRef(false);
  const rowRef = useRef<HTMLLIElement>(null);
  const nameButtonRef = useRef<HTMLButtonElement>(null);
  const previewPath = useMemo(
    () => annotationPreviewPath(annotation.points),
    [annotation.points],
  );
  const previewColor = `rgb(${annotation.color.join(" ")})`;

  useEffect(() => {
    if (selected) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const focusNameButton = () => {
    requestAnimationFrame(() => nameButtonRef.current?.focus());
  };

  const commitRename = (
    input: HTMLInputElement,
    restoreFocus = false,
  ) => {
    if (cancelledRenameRef.current) {
      cancelledRenameRef.current = false;
      return;
    }
    const trimmed = input.value.trim();
    if (trimmed) actions.rename(annotation.id, trimmed);
    setEditing(false);
    if (restoreFocus) focusNameButton();
  };

  const cancelRename = () => {
    // Removing the input may synchronously emit blur. Mark the cancellation so
    // that blur cannot commit the text the user explicitly discarded.
    cancelledRenameRef.current = true;
    setEditing(false);
    focusNameButton();
    requestAnimationFrame(() => {
      cancelledRenameRef.current = false;
    });
  };

  return (
    <li ref={rowRef} className={selected ? "selected" : ""}>
      <label
        className="minimal-annotation-swatch"
        title={`Shape and color for ${annotation.name} — click to change color`}
      >
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${ANNOTATION_PREVIEW_WIDTH} ${ANNOTATION_PREVIEW_HEIGHT}`}
        >
          <path d={previewPath} stroke={previewColor} />
        </svg>
        <input
          type="color"
          value={rgbToHex(annotation.color)}
          aria-label={`Color for ${annotation.name}`}
          onChange={(event) =>
            actions.setColor(annotation.id, hexToRgb(event.target.value))
          }
        />
      </label>
      {editing ? (
        <input
          className="minimal-annotation-name-input"
          defaultValue={annotation.name}
          aria-label={`Rename ${annotation.name}`}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onBlur={(event) => commitRename(event.currentTarget)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              commitRename(event.currentTarget, true);
            } else if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              cancelRename();
            }
          }}
        />
      ) : (
        <button
          ref={nameButtonRef}
          type="button"
          className="minimal-annotation-name"
          title={`${annotation.name} — double-click or press F2 to rename`}
          aria-label={`${annotation.name}; press F2 to rename`}
          aria-pressed={selected}
          onDoubleClick={() => setEditing(true)}
          onKeyDown={(event) => {
            if (event.key !== "F2") return;
            event.preventDefault();
            event.stopPropagation();
            setEditing(true);
          }}
          onClick={() => actions.select(annotation.id)}
        >
          {annotation.name}
        </button>
      )}
      <button
        type="button"
        className="minimal-annotation-delete"
        aria-label={`Delete ${annotation.name}; Undo can restore it`}
        title={`Delete ${annotation.name} — Undo can restore it`}
        onClick={() => actions.delete(annotation.id)}
      >
        <IconTrash aria-hidden="true" size={15} stroke={1.6} />
      </button>
    </li>
  );
});

function annotationCountLabel(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? "annotation" : "annotations"}`;
}

export function AnnotationListPanel(props: {
  fileName: string | null;
  annotations: ImageAnnotation[];
  hiddenAnnotationGroupKeys: ReadonlySet<string>;
  onAnnotationGroupVisibleChange: (
    groupKey: string,
    visible: boolean,
  ) => void;
  onDeleteAnnotationGroup: (
    groupKey: string,
    ids: readonly string[],
  ) => void;
  channels: MinimalChannel[];
  smartSegmentation: MinimalSmartSegmentationController;
  wholeSlideSegmentation: MinimalWholeSlideSegmentationController;
  wholeSlideNucleusCount: number;
  wholeSlideNucleiVisible: boolean;
  selectedAnnotationId: string | null;
  exporting: boolean;
  exportError: string | null;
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
}) {
  const [wholeSlideCollectionOpen, setWholeSlideCollectionOpen] =
    useState(false);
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

  const confirmClearWholeSlideNuclei = () => {
    const count = props.wholeSlideNucleusCount;
    if (count === 0 || props.wholeSlideSegmentation.running) return;
    const confirmed = window.confirm(
      `Clear the whole-slide segmentation containing ${count.toLocaleString()} nuclei? This cannot be undone.`,
    );
    if (confirmed) props.wholeSlideSegmentation.clear();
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
  const wholeSlideTotalFields = wholeSlidePlan?.totalFields ?? 0;
  const wholeSlideCompletedFields = Math.min(
    wholeSlideTotalFields,
    Math.max(
      0,
      Math.round(
        (props.wholeSlideSegmentation.progress ?? 0) * wholeSlideTotalFields,
      ),
    ),
  );
  const wholeSlideControlsDisabled =
    props.smartSegmentation.busy || props.smartSegmentation.globallyBusy;
  const wholeSlideRunError = props.wholeSlideSegmentation.error;
  const wholeSlideAnnotations = useMemo(
    () =>
      props.annotations.filter(
        (annotation) =>
          annotation.collectionId === WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
      ),
    [props.annotations],
  );
  const displayGroups = useMemo(
    () => groupDisplayAnnotations(props.annotations),
    [props.annotations],
  );
  const ordinaryAnnotationCount = displayGroups.reduce(
    (count, group) => count + group.annotations.length,
    0,
  );
  const totalAnnotationCount =
    ordinaryAnnotationCount + props.wholeSlideNucleusCount;
  const selectedWholeSlideAnnotation = wholeSlideAnnotations.some(
    (annotation) => annotation.id === props.selectedAnnotationId,
  );
  const selectedDisplayGroupKey = useMemo(() => {
    if (!props.selectedAnnotationId) return null;
    const selected = props.annotations.find(
      (annotation) => annotation.id === props.selectedAnnotationId,
    );
    if (!selected) return null;
    const key = annotationDisplayGroupKey(selected);
    return key === WHOLE_SLIDE_NUCLEI_COLLECTION_ID ? null : key;
  }, [props.annotations, props.selectedAnnotationId]);

  useEffect(() => {
    if (selectedWholeSlideAnnotation) setWholeSlideCollectionOpen(true);
  }, [selectedWholeSlideAnnotation]);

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
    setWholeSlideCollectionOpen(true);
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
    groupOpenOverrides.get(group.key) ?? group.annotations.length <= 8;

  const toggleDisplayGroup = (group: AnnotationDisplayGroup) => {
    setGroupOpenOverrides((current) => {
      const next = new Map(current);
      const currentlyOpen =
        current.get(group.key) ?? group.annotations.length <= 8;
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
            props.exporting ||
            props.wholeSlideSegmentation.running ||
            totalAnnotationCount === 0
          }
          onClick={props.onExport}
        >
          <IconFileExport aria-hidden="true" size={16} stroke={1.6} />
          <span>{props.exporting ? "Saving…" : "Export"}</span>
        </button>
      </header>
      <div className="minimal-annotation-list-content">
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
        {hasWholeSlideNuclei && (
          <section
            className={`minimal-annotation-collection minimal-whole-slide-collection${props.wholeSlideNucleiVisible ? "" : " hidden"}`}
            aria-label="Whole-image nuclei annotation collection"
          >
          <div className="minimal-annotation-collection-heading">
            <button
              type="button"
              className="minimal-annotation-collection-toggle"
              aria-label={`${wholeSlideCollectionOpen ? "Collapse" : "Expand"} whole-image nuclei`}
              aria-expanded={wholeSlideCollectionOpen}
              onClick={() =>
                setWholeSlideCollectionOpen((current) => !current)
              }
            >
              {wholeSlideCollectionOpen ? (
                <IconChevronDown aria-hidden="true" size={15} stroke={1.7} />
              ) : (
                <IconChevronRight aria-hidden="true" size={15} stroke={1.7} />
              )}
            </button>
            <span
              className="minimal-whole-slide-annotation-swatch"
              aria-hidden="true"
            />
            <button
              type="button"
              className="minimal-annotation-collection-summary"
              onClick={() =>
                setWholeSlideCollectionOpen((current) => !current)
              }
            >
              <strong>Whole-image nuclei</strong>
              <span>
                {props.wholeSlideSegmentation.running
                  ? `${annotationCountLabel(props.wholeSlideNucleusCount)} · processing…`
                  : annotationCountLabel(props.wholeSlideNucleusCount)}
              </span>
            </button>
            <button
              type="button"
              className="minimal-annotation-collection-visibility"
              aria-label={`${props.wholeSlideNucleiVisible ? "Hide" : "Show"} whole-image nuclei`}
              title={`${props.wholeSlideNucleiVisible ? "Hide" : "Show"} whole-image nuclei`}
              aria-pressed={props.wholeSlideNucleiVisible}
              onClick={() =>
                props.onWholeSlideNucleiVisibleChange(
                  !props.wholeSlideNucleiVisible,
                )
              }
            >
              {props.wholeSlideNucleiVisible ? (
                <IconEye aria-hidden="true" size={15} stroke={1.6} />
              ) : (
                <IconEyeOff aria-hidden="true" size={15} stroke={1.6} />
              )}
            </button>
            <button
              type="button"
              className="minimal-annotation-delete"
              aria-label="Delete whole-image nuclei collection"
              title="Delete whole-image nuclei collection"
              disabled={props.wholeSlideSegmentation.running}
              onClick={confirmClearWholeSlideNuclei}
            >
              <IconTrash aria-hidden="true" size={15} stroke={1.6} />
            </button>
          </div>
          {wholeSlideCollectionOpen && (
            <div className="minimal-annotation-collection-body">
              {props.wholeSlideSegmentation.running ? (
                <div
                  className="minimal-whole-slide-progress"
                  aria-live="polite"
                >
                  <div className="minimal-whole-slide-progress-count">
                    {wholeSlideTotalFields > 0 ? (
                      <>
                        <strong>
                          {wholeSlideCompletedFields.toLocaleString()} of{" "}
                          {wholeSlideTotalFields.toLocaleString()} tiles processed
                        </strong>
                      </>
                    ) : (
                      <strong>Segmenting the whole image…</strong>
                    )}
                  </div>
                  <progress
                    value={props.wholeSlideSegmentation.progress ?? undefined}
                    max={
                      props.wholeSlideSegmentation.progress === null
                        ? undefined
                        : 1
                    }
                  />
                  <button
                    type="button"
                    onClick={props.wholeSlideSegmentation.cancel}
                  >
                    <IconPlayerStop
                      aria-hidden="true"
                      size={14}
                      stroke={1.7}
                    />
                    <span>Stop after current field</span>
                  </button>
                </div>
              ) : (
                <p>Select any nucleus on the image to edit it.</p>
              )}
              {wholeSlideAnnotations.length > 0 && (
                <ul className="minimal-annotation-list-rows collection-members">
                  {wholeSlideAnnotations.map((annotation) => (
                    <AnnotationRow
                      key={annotation.id}
                      annotation={annotation}
                      selected={annotation.id === props.selectedAnnotationId}
                      actions={rowActions}
                    />
                  ))}
                </ul>
              )}
              {!props.wholeSlideSegmentation.running && (
                <div className="minimal-annotation-collection-actions">
                  <button
                    type="button"
                    disabled={wholeSlideControlsDisabled}
                    onClick={() => {
                      setWholeSlideCollectionOpen(true);
                      setWholeSlideSetupOpen(true);
                    }}
                  >
                    <IconRefresh aria-hidden="true" size={14} stroke={1.7} />
                    <span>Run again…</span>
                  </button>
                </div>
              )}
            </div>
          )}
          </section>
        )}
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
                    <span>{annotationCountLabel(group.annotations.length)}</span>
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
                    <ul className="minimal-annotation-list-rows">
                      {group.annotations.map((annotation) => (
                        <AnnotationRow
                          key={annotation.id}
                          annotation={annotation}
                          selected={
                            annotation.id === props.selectedAnnotationId
                          }
                          actions={rowActions}
                        />
                      ))}
                    </ul>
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
