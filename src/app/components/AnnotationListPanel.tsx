import { AnnotationRow, type AnnotationRowActions } from "./AnnotationRow";
import { VirtualAnnotationList } from "./VirtualAnnotationList";
import { WholeSlideAnnotationCollection } from "./WholeSlideAnnotationCollection";
import { confirmClearWholeSlideNuclei } from "../lib/confirmClearWholeSlideNuclei";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconFileExport,
  IconFileImport,
  IconFold,
  IconSearch,
  IconSparkles,
  IconTrash,
} from "@tabler/icons-react";
import {
  annotationNameMatches,
  annotationSearchNeedle,
  wholeSlideNucleiMatch,
} from "../lib/annotationSearch";
import { AnnotationDisplaySettings } from "./AnnotationDisplaySettings";
import { ANNOTATION_FILE_ACCEPT } from "../lib/imageFileAccept";
import { AnnotationGroup, type AnnotationGroupChips } from "./AnnotationGroup";
import { SelectField } from "./SelectField";
import { getUniqueSegmentationColor } from "../../lib/geojson";
import type { ImageAnnotation } from "../../types";
import type { Channel } from "../useChannels";
import type { SmartSegmentationController } from "../useSmartSegmentation";
import type { WholeSlideSegmentationController } from "../useWholeSlideSegmentation";
import type { AnnotationDisplayGroup } from "../lib/annotationGroups";
import {
  ANNOTATION_DEFAULT_COLOR,
  classColorFor,
  classSubgroupKey,
  type AnnotationStyleResolver,
} from "../model/annotationDisplay";
import {
  cellRowOpenKey,
  type AnnotationDisplayActions,
  type AnnotationGroupView,
} from "../useAnnotationDisplay";

// Matches the class cap in the display settings: never cut a list silently.
const CLASS_SUBGROUP_LIMIT = 64;
const VIRTUAL_ROW_THRESHOLD = 100;
// Lists longer than this get a "Find an annotation" field.
const ANNOTATION_SEARCH_THRESHOLD = 8;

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
  if (view.colorBy === "single") {
    // Imported nuclei shown on their own draw in the group's nucleus color.
    const nucleiOnly = view.display.show === "nucleus" && view.nucleusCount > 0;
    return { ring: nucleiOnly ? view.display.nucleusColor : view.display.color };
  }
  return {
    ring: view.group.annotations[0]?.color ?? ANNOTATION_DEFAULT_COLOR,
  };
}

function annotationCountLabel(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? "annotation" : "annotations"}`;
}

// A list entry: an annotation's own row, or a nucleus shown under its cell.
type ListedRow = { annotation: ImageAnnotation; nested: boolean };

function listedRowId(row: ListedRow) {
  return row.annotation.id;
}

function AnnotationRows(props: {
  annotations: ImageAnnotation[];
  // Folded imported nuclei (AnnotationGroupView). A cell row draws its
  // nucleus in its icon and, expanded, shows it as a nested row below.
  nucleusOfRow: ReadonlyMap<string, ImageAnnotation>;
  rowOf: ReadonlyMap<string, string>;
  groupOpen: ReadonlyMap<string, boolean>;
  // Cell rows a search found by their nucleus: shown expanded meanwhile.
  expandedRows?: ReadonlySet<string>;
  onToggleCellRow: (cellId: string, expanded: boolean) => void;
  selectedAnnotationId: string | null;
  actions: AnnotationRowActions;
  styleResolver: AnnotationStyleResolver;
  label: string;
}) {
  const { annotations, expandedRows, groupOpen, nucleusOfRow } = props;
  const folded = nucleusOfRow.size > 0;
  const isExpanded = useCallback(
    (cellId: string) =>
      expandedRows?.has(cellId) === true ||
      groupOpen.get(cellRowOpenKey(cellId)) === true,
    [expandedRows, groupOpen],
  );
  const rows = useMemo<ListedRow[]>(() => {
    const flat: ListedRow[] = [];
    for (const annotation of annotations) {
      flat.push({ annotation, nested: false });
      const nucleus = nucleusOfRow.get(annotation.id);
      if (nucleus && isExpanded(annotation.id)) {
        flat.push({ annotation: nucleus, nested: true });
      }
    }
    return flat;
  }, [annotations, isExpanded, nucleusOfRow]);
  // A selected nucleus is highlighted on its own row when its cell is
  // expanded, otherwise on the cell's row.
  const selectedId = props.selectedAnnotationId;
  const cellRowId = selectedId === null ? undefined : props.rowOf.get(selectedId);
  const selectedRowId =
    cellRowId !== undefined && !isExpanded(cellRowId)
      ? cellRowId
      : selectedId;
  const renderRow = ({ annotation, nested }: ListedRow) => {
    const nucleus = nested ? undefined : nucleusOfRow.get(annotation.id);
    const style = props.styleResolver(annotation);
    return (
      <AnnotationRow
        key={annotation.id}
        annotation={annotation}
        displayColor={style.color}
        colorEditable={style.ownColor}
        nucleus={nucleus}
        nucleusColor={nucleus && props.styleResolver(nucleus).color}
        layout={!folded ? undefined : nested ? "nested" : "toggle"}
        expanded={nucleus ? isExpanded(annotation.id) : undefined}
        onToggleExpanded={props.onToggleCellRow}
        selected={annotation.id === selectedRowId}
        actions={props.actions}
      />
    );
  };
  if (rows.length <= VIRTUAL_ROW_THRESHOLD) {
    return (
      <ul className="app-annotation-list-rows">
        {rows.map(renderRow)}
      </ul>
    );
  }
  return (
    <VirtualAnnotationList
      items={rows}
      selectedAnnotationId={selectedRowId}
      getId={listedRowId}
      renderRow={renderRow}
      label={props.label}
    />
  );
}

export function AnnotationListPanel(props: {
  fileName: string | null;
  annotations: ImageAnnotation[];
  groups: AnnotationGroupView[];
  // The whole image nuclei group; listed separately, same display settings.
  wholeSlideGroup: AnnotationGroupView;
  // Expanded groups, kept per pane by useAnnotationDisplay so they
  // survive this list unmounting.
  groupOpen: ReadonlyMap<string, boolean>;
  onGroupOpenChange: (key: string, open: boolean) => void;
  // Collapse all closes one level per click (useAnnotationDisplay):
  // this says whether the next click closes classes and cell rows.
  onCollapseAll: () => void;
  innerGroupsOpen: boolean;
  displayActions: AnnotationDisplayActions;
  styleResolver: AnnotationStyleResolver;
  onDeleteAnnotationGroup: (
    groupKey: string,
    ids: readonly string[],
  ) => void;
  channels: Channel[];
  smartSegmentation: SmartSegmentationController;
  wholeSlideSegmentation: WholeSlideSegmentationController;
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
  importNotice: string | null;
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
  onImportCellClasses: (file: File, groupKey: string) => void;
}) {
  const importInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const [wholeSlideSetupOpen, setWholeSlideSetupOpen] = useState(false);
  const [settingsGroupKey, setSettingsGroupKey] = useState<string | null>(null);
  const [returnToGroupKey, setReturnToGroupKey] = useState<string | null>(null);
  const [expandedClassLists, setExpandedClassLists] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const groupOpenOverrides = props.groupOpen;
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
  const { onGroupOpenChange } = props;
  const toggleCellRow = useCallback(
    (cellId: string, expanded: boolean) =>
      onGroupOpenChange(cellRowOpenKey(cellId), expanded),
    [onGroupOpenChange],
  );
  const settingsView = settingsGroupKey === null
    ? null
    : settingsGroupKey === props.wholeSlideGroup.group.key
    ? (hasWholeSlideNuclei ? props.wholeSlideGroup : null)
    : groupViews.find((view) => view.group.key === settingsGroupKey) ?? null;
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
    head?.querySelector<HTMLElement>(".app-group-toggle")?.focus();
    setReturnToGroupKey(null);
  }, [returnToGroupKey, settingsGroupKey]);

  useEffect(() => {
    if (!props.wholeSlideSegmentation.running) return;
    setWholeSlideSetupOpen(false);
  }, [props.wholeSlideSegmentation.running]);

  // Counted as listed, so a cell and its folded nucleus count once, as in
  // their group's count.
  const listedAnnotationCount =
    groupViews.reduce((count, view) => count + view.listed.length, 0) +
    props.wholeSlideNucleusCount;
  const annotationSummary = [
    listedAnnotationCount > 0
      ? annotationCountLabel(listedAnnotationCount)
      : null,
    props.wholeSlideSegmentation.running ? "processing" : null,
  ]
    .filter(Boolean)
    .join(" / ");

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

  const setOpen = props.onGroupOpenChange;

  // Search by name across every group. A cell row also matches by its folded
  // nucleus's name, and is shown expanded so that nucleus is visible. While
  // searching, matching groups and classes show open without changing their
  // stored expansion.
  const [query, setQuery] = useState("");
  const searchNeedle = annotationSearchNeedle(query);
  const searching = searchNeedle.length > 0;
  const search = useMemo(() => {
    if (!searching) return null;
    const byGroup = new Map<
      string,
      {
        rows: ImageAnnotation[];
        ids: ReadonlySet<string>;
        expanded: ReadonlySet<string>;
      }
    >();
    for (const view of groupViews) {
      const rows: ImageAnnotation[] = [];
      const ids = new Set<string>();
      const expanded = new Set<string>();
      for (const annotation of view.listed) {
        let match = annotationNameMatches(annotation.name, searchNeedle);
        const nucleus = view.nucleusOfRow.get(annotation.id);
        if (nucleus && annotationNameMatches(nucleus.name, searchNeedle)) {
          expanded.add(annotation.id);
          match = true;
        }
        if (!match) continue;
        rows.push(annotation);
        ids.add(annotation.id);
      }
      byGroup.set(view.group.key, { rows, ids, expanded });
    }
    return byGroup;
  }, [groupViews, searchNeedle, searching]);
  const wholeSlideHasMatch = useMemo(
    () =>
      searching &&
      wholeSlideNucleiMatch(
        props.wholeSlideSegmentation.chunks,
        props.wholeSlideGroup.group.annotations,
        searchNeedle,
      ),
    [
      props.wholeSlideGroup.group.annotations,
      props.wholeSlideSegmentation.chunks,
      searchNeedle,
      searching,
    ],
  );
  const noMatches =
    search !== null &&
    !wholeSlideHasMatch &&
    [...search.values()].every((result) => result.rows.length === 0);

  const renderClassSubgroups = (view: AnnotationGroupView) => {
    const { display, group } = view;
    const result = search?.get(group.key);
    const expanded = expandedClassLists.has(group.key);
    // A search lists every class with a match, and only its matches.
    const shown = result
      ? view.classes
          .map((entry) => ({
            ...entry,
            annotations: entry.annotations.filter((annotation) =>
              result.ids.has(annotation.id),
            ),
          }))
          .filter((entry) => entry.annotations.length > 0)
      : expanded
      ? view.classes
      : view.classes.slice(0, CLASS_SUBGROUP_LIMIT);
    const remaining = result ? 0 : view.classes.length - shown.length;
    return (
      <div className="app-group-sub-rows">
        {shown.map((entry) => {
          const key = classSubgroupKey(group.key, entry.key);
          const open = result ? true : groupOpenOverrides.get(key) ?? false;
          const visible = !display.hiddenClasses.has(entry.key);
          return (
            <section
              key={entry.key}
              className={`app-annotation-group${visible ? "" : " hidden"}`}
              aria-label={`${entry.name} class`}
            >
              <AnnotationGroup
                groupKey={key}
                label={entry.name}
                count={result ? entry.annotations.length : entry.count}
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
                  nucleusOfRow={view.nucleusOfRow}
                  rowOf={view.rowOf}
                  groupOpen={props.groupOpen}
                  expandedRows={result?.expanded}
                  onToggleCellRow={toggleCellRow}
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
            className="app-class-more"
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
      className="app-task app-whole-slide-setup"
      aria-label="Whole image nuclei segmentation setup"
    >
      <div className="line">
        <strong>Segment nuclei across the whole image</strong>
        <button
          type="button"
          className="app-link"
          aria-label="Close whole image segmentation setup"
          onClick={() => setWholeSlideSetupOpen(false)}
        >
          Close
        </button>
      </div>
      <div className="app-fields">
        {/* Full width each: model and channel names are long, and a closed
            select cuts its value. */}
        <SelectField
          label="Model"
          wide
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
        </SelectField>
        <SelectField
          label="Channel"
          wide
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
              {channel.index + 1} - {channel.name}
            </option>
          ))}
        </SelectField>
      </div>
      <p className="app-caption">
        {wholeSlidePlan
          ? `${wholeSlidePlan.totalFields.toLocaleString()} fields, one after another. Stop keeps what was found.`
          : props.wholeSlideSegmentation.planError ??
            "Could not prepare whole image segmentation"}
      </p>
      <button
        type="button"
        className="app-button primary"
        disabled={wholeSlideControlsDisabled || wholeSlidePlan === null}
        onClick={runWholeSlide}
      >
        <IconSparkles aria-hidden="true" size={14} />
        <span>
          {props.wholeSlideNucleusCount > 0
            ? "Replace and run again"
            : "Start"}
        </span>
      </button>
    </section>
  );

  if (settingsView) {
    return (
      <aside ref={panelRef} className="app-tool-panel app-annotation-panel">
        <AnnotationDisplaySettings
          key={settingsView.group.key}
          view={settingsView}
          actions={props.displayActions}
          onBack={closeSettings}
          // Clearing the whole image nuclei cannot be undone.
          deleteDisabled={settingsView.group.kind === "model" &&
            props.wholeSlideSegmentation.running}
          importing={props.importing}
          importError={props.importError}
          importNotice={props.importNotice}
          onImportClasses={(file) =>
            props.onImportCellClasses(file, settingsView.group.key)}
          onDeleteGroup={() => {
            const deleted = settingsView.group.kind === "model"
              ? confirmClearWholeSlideNuclei(
                  props.wholeSlideSegmentation,
                  props.wholeSlideNucleusCount,
                )
              : confirmDeleteGroup(settingsView.group);
            if (deleted) setSettingsGroupKey(null);
          }}
        />
      </aside>
    );
  }

  const importDisabled =
    !props.fileName ||
    props.importing ||
    props.exporting ||
    props.wholeSlideSegmentation.running;
  const exportDisabled =
    props.importing ||
    props.exporting ||
    props.wholeSlideSegmentation.running ||
    totalAnnotationCount === 0;
  const listEmpty =
    totalAnnotationCount === 0 && !hasWholeSlideNuclei && !wholeSlideSetupOpen;

  return (
    <aside ref={panelRef} className="app-tool-panel app-annotation-panel">
      <header className="app-tool-heading stacked-actions">
        <div className="top">
          <h2 id="app-annotation-list-tools-title">Annotations</h2>
          <span className="links">
            <input
              ref={importInputRef}
              type="file"
              accept={ANNOTATION_FILE_ACCEPT}
              className="app-file-input"
              aria-label="Choose GeoJSON or class file"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) props.onImport(file);
                event.currentTarget.value = "";
              }}
            />
            <button
              type="button"
              className="app-button compact"
              title="Import annotations or a segmentation from GeoJSON, or cell classes from CSV"
              disabled={importDisabled}
              onClick={() => importInputRef.current?.click()}
            >
              <IconFileImport aria-hidden="true" size={14} />
              {props.importing ? "Importing…" : "Import…"}
            </button>
            <button
              type="button"
              className="app-button compact"
              title={
                props.exporting
                  ? "Saving annotations"
                  : props.wholeSlideSegmentation.running
                  ? "Wait for whole image segmentation to finish before exporting"
                  : totalAnnotationCount > 0
                  ? "Export annotations as GeoJSON"
                  : "Draw an annotation before exporting"
              }
              disabled={exportDisabled}
              onClick={props.onExport}
            >
              <IconFileExport aria-hidden="true" size={14} />
              {props.exporting ? "Saving…" : "Export…"}
            </button>
          </span>
        </div>
        <p className="file">{props.fileName ?? "Image"}</p>
        <p className="sub" aria-live="polite">
          {annotationSummary || "No annotations yet"}
        </p>
      </header>
      {props.importError && (
        <p className="app-inline-error" role="alert">
          {props.importError}
        </p>
      )}
      {props.importNotice && (
        <p className="app-inline-notice" role="status">
          {props.importNotice}
        </p>
      )}
      {props.exportError && (
        <p className="app-inline-error" role="alert">
          {props.exportError}
        </p>
      )}
      {wholeSlideRunError && (
        <p className="app-inline-error" role="alert">
          Whole image segmentation failed: {wholeSlideRunError}
        </p>
      )}
      {/* Outside the scrolling list, so it stays put while the list scrolls. */}
      {listedAnnotationCount > ANNOTATION_SEARCH_THRESHOLD && (
        <div className="app-annotation-search">
          <label className="app-search">
            <IconSearch aria-hidden="true" size={14} />
            <input
              type="search"
              placeholder="Find an annotation…"
              aria-label="Find an annotation"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || !query) return;
                // First Escape clears the query; the next closes the inspector.
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              }}
            />
          </label>
          <button
            type="button"
            className="app-icon-button"
            aria-label={props.innerGroupsOpen
              ? "Collapse classes and cells"
              : "Collapse all groups"}
            title={searching
              ? "Clear the search to collapse groups"
              : props.innerGroupsOpen
              ? "Collapse classes and cells (click again to collapse the groups)"
              : "Collapse all groups"}
            disabled={searching}
            onClick={props.onCollapseAll}
          >
            <IconFold aria-hidden="true" size={14} />
          </button>
        </div>
      )}
      <div className="app-tool-body app-annotation-list-content">
        {wholeSlideSetup}
        {listEmpty ? (
          <p className="app-list-empty">
            Draw with the tools below, or import a GeoJSON file.
          </p>
        ) : (
          groupViews.map((view) => {
            const { display, group } = view;
            const result = search?.get(group.key);
            if (result && result.rows.length === 0) return null;
            const open = result ? true : displayGroupOpen(group);
            const visible = !display.hidden;
            return (
              <section
                key={group.key}
                className={`app-annotation-group${visible ? "" : " hidden"}`}
                aria-label={`${group.label} annotation group`}
              >
                <AnnotationGroup
                  groupKey={group.key}
                  label={group.label}
                  count={result ? result.rows.length : view.listed.length}
                  chips={groupChips(view)}
                  open={open}
                  onOpenChange={(next) => setOpen(group.key, next)}
                  visible={visible}
                  onVisibleChange={(nextVisible) =>
                    props.displayActions.setGroupVisible(group.key, nextVisible)
                  }
                  onOpenSettings={() => setSettingsGroupKey(group.key)}
                  extraActions={(
                    <button
                      type="button"
                      className="app-icon-button reveal"
                      aria-label={`Remove ${group.label}`}
                      title="Remove group (Undo can restore it)"
                      onClick={() => confirmDeleteGroup(group)}
                    >
                      <IconTrash aria-hidden="true" size={14} />
                    </button>
                  )}
                />
                {open &&
                  (view.hasClasses ? (
                    renderClassSubgroups(view)
                  ) : (
                    <AnnotationRows
                      key={`${group.key}:${display.show}`}
                      annotations={result ? result.rows : view.listed}
                      nucleusOfRow={view.nucleusOfRow}
                      rowOf={view.rowOf}
                      groupOpen={props.groupOpen}
                      expandedRows={result?.expanded}
                      onToggleCellRow={toggleCellRow}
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
        {noMatches && (
          <p className="app-list-empty">
            No annotations match “{query.trim()}”.
          </p>
        )}
        <WholeSlideAnnotationCollection
          searchNeedle={searchNeedle}
          view={props.wholeSlideGroup}
          open={props.groupOpen.get(props.wholeSlideGroup.group.key) ?? true}
          onOpenChange={(open) => setOpen(props.wholeSlideGroup.group.key, open)}
          chips={groupChips(props.wholeSlideGroup)}
          settingsOpen={settingsGroupKey === props.wholeSlideGroup.group.key}
          onOpenSettings={() => setSettingsGroupKey(props.wholeSlideGroup.group.key)}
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
      </div>
      {(!hasWholeSlideNuclei || totalAnnotationCount > 0) && (
        <footer className="app-tool-footer">
          {!hasWholeSlideNuclei && (
            <button
              type="button"
              disabled={wholeSlideControlsDisabled || wholeSlideSetupOpen}
              title="Find every nucleus in the image as an editable group"
              onClick={() => setWholeSlideSetupOpen(true)}
            >
              <IconSparkles aria-hidden="true" size={14} />
              <span>Segment whole image…</span>
            </button>
          )}
          {totalAnnotationCount > 0 && (
            <button
              type="button"
              className="danger"
              title={
                props.wholeSlideSegmentation.running
                  ? "Wait for whole image segmentation to stop before deleting annotations"
                  : props.wholeSlideNucleusCount > 0
                  ? "Delete every annotation; the whole image nuclei cannot be restored with Undo"
                  : "Delete every annotation; Undo can restore them"
              }
              disabled={props.wholeSlideSegmentation.running}
              onClick={confirmDeleteAll}
            >
              <IconTrash aria-hidden="true" size={14} />
              <span>Delete all</span>
            </button>
          )}
        </footer>
      )}
    </aside>
  );
}
