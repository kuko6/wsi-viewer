import { useEffect, useMemo, useRef } from "react";
import { IconPlayerStop, IconRefresh, IconTrash } from "@tabler/icons-react";
import { WHOLE_SLIDE_NUCLEI_COLLECTION_ID, type ImageAnnotation } from "../../types";
import {
  ANNOTATION_DEFAULT_COLOR,
  modelNucleusColor,
} from "../model/annotationDisplay";
import type { AnnotationGroupView } from "../useMinimalAnnotationDisplay";
import { AnnotationGroup, type AnnotationGroupChips } from "./AnnotationGroup";
import { ProgressBar } from "./ProgressBar";
import { confirmClearWholeSlideNuclei } from "../lib/confirmClearWholeSlideNuclei";
import type { MinimalWholeSlideSegmentationController } from "../useMinimalWholeSlideSegmentation";
import { wholeSlideInstancePoints, type WholeSlideSegmentationChunk } from "../model/wholeSlideSegmentationChunk";
import { AnnotationRow, type AnnotationRowActions } from "./AnnotationRow";
import { VirtualAnnotationList } from "./VirtualAnnotationList";
import {
  annotationNameMatches,
  wholeSlideNucleusName,
} from "../lib/annotationSearch";

type WholeSlideListEntry =
  | {
      kind: 'chunk';
      id: string;
      ordinal: number;
      chunk: WholeSlideSegmentationChunk;
      instanceIndex: number;
    }
  | {
      kind: 'annotation';
      id: string;
      ordinal: number;
      annotation: ImageAnnotation;
    };

function wholeSlideRowId(entry: WholeSlideListEntry) {
  return entry.id;
}

export function WholeSlideAnnotationCollection(props: {
  view: AnnotationGroupView;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settingsOpen: boolean;
  onOpenSettings: () => void;
  chips: AnnotationGroupChips;
  annotations: ImageAnnotation[];
  wholeSlideSegmentation: MinimalWholeSlideSegmentationController;
  wholeSlideNucleusCount: number;
  wholeSlideNucleiVisible: boolean;
  selectedAnnotationId: string | null;
  rowActions: AnnotationRowActions;
  onMaterializeWholeSlideNucleus: (chunkId: string, instanceIndex: number, expectedOrdinal?: number) => string | null;
  onWholeSlideNucleiVisibleChange: (visible: boolean) => void;
  onRunAgain: () => void;
  controlsDisabled: boolean;
  // The inspector's search (annotationSearchNeedle); empty lists everything.
  searchNeedle: string;
}) {
  const wholeSlideCollectionOpen = props.open;
  const { onOpenChange: setWholeSlideCollectionOpen } = props;
  const wasWholeSlideRunningRef = useRef(false);
  useEffect(() => {
    if (wasWholeSlideRunningRef.current && !props.wholeSlideSegmentation.running) {
      setWholeSlideCollectionOpen(true);
    }
    wasWholeSlideRunningRef.current = props.wholeSlideSegmentation.running;
  }, [props.wholeSlideSegmentation.running, setWholeSlideCollectionOpen]);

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
  const wholeSlideAnnotations = useMemo(
    () =>
      props.annotations.filter(
        (annotation) =>
          annotation.collectionId === WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
      ),
    [props.annotations],
  );
  const wholeSlideEntries = useMemo<WholeSlideListEntry[]>(() => {
    const entries: WholeSlideListEntry[] = [];
    for (const chunk of props.wholeSlideSegmentation.chunks) {
      for (let instanceIndex = 0; instanceIndex < chunk.instanceCount; instanceIndex++) {
        entries.push({
          kind: 'chunk',
          id: `whole-slide-pending:${chunk.id}:${instanceIndex}`,
          ordinal: chunk.ordinals[instanceIndex],
          chunk,
          instanceIndex,
        });
      }
    }
    for (const annotation of wholeSlideAnnotations) {
      const ordinal = Number(annotation.id.slice(annotation.id.lastIndexOf(':') + 1));
      entries.push({
        kind: 'annotation',
        id: annotation.id,
        ordinal: Number.isSafeInteger(ordinal) ? ordinal : Number.MAX_SAFE_INTEGER,
        annotation,
      });
    }
    return entries.sort((left, right) => left.ordinal - right.ordinal);
  }, [props.wholeSlideSegmentation.chunks, wholeSlideAnnotations]);
  const { searchNeedle } = props;
  const searching = searchNeedle.length > 0;
  const listedEntries = useMemo(
    () =>
      searching
        ? wholeSlideEntries.filter((entry) =>
            annotationNameMatches(
              entry.kind === "annotation"
                ? entry.annotation.name
                : wholeSlideNucleusName(entry.ordinal),
              searchNeedle,
            ),
          )
        : wholeSlideEntries,
    [searchNeedle, searching, wholeSlideEntries],
  );
  const selectWholeSlideAnnotation = (id: string) => {
    if (!props.wholeSlideNucleiVisible) props.onWholeSlideNucleiVisibleChange(true);
    props.rowActions.select(id);
  };
  const renderWholeSlideRow = (entry: WholeSlideListEntry) => {
    if (entry.kind === 'annotation') {
      return (
        <AnnotationRow
          key={entry.id}
          annotation={entry.annotation}
          displayColor={modelNucleusColor(props.view.display, entry.ordinal)}
          colorEditable={false}
          selected={entry.id === props.selectedAnnotationId}
          actions={{ ...props.rowActions, select: selectWholeSlideAnnotation }}
        />
      );
    }
    const annotation: ImageAnnotation = {
      id: entry.id,
      name: wholeSlideNucleusName(entry.ordinal),
      collectionId: WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
      tool: 'polygon',
      points: wholeSlideInstancePoints(entry.chunk, entry.instanceIndex) ?? [],
      // Rows show the color the group draws this nucleus in (displayColor).
      color: ANNOTATION_DEFAULT_COLOR,
      createdAt: 0,
      quantification: { status: 'pending', visibleChannels: [] },
    };
    const materialize = () => props.onMaterializeWholeSlideNucleus(
      entry.chunk.id,
      entry.instanceIndex,
      entry.ordinal,
    );
    const actions: AnnotationRowActions = {
      select: () => {
        const id = materialize();
        if (id) selectWholeSlideAnnotation(id);
      },
      delete: () => {
        const id = materialize();
        if (id) props.rowActions.delete(id);
      },
      setColor: (_id, color) => {
        const id = materialize();
        if (id) props.rowActions.setColor(id, color);
      },
      rename: (_id, name) => {
        const id = materialize();
        if (id) props.rowActions.rename(id, name);
      },
    };
    return (
      <AnnotationRow
        key={entry.id}
        annotation={annotation}
        displayColor={modelNucleusColor(props.view.display, entry.ordinal)}
        colorEditable={false}
        selected={false}
        actions={actions}
      />
    );
  };
  // Selecting a nucleus expands the group via useMinimalAnnotationDisplay.
  useEffect(() => {
    if (props.wholeSlideSegmentation.running) setWholeSlideCollectionOpen(true);
  }, [props.wholeSlideSegmentation.running, setWholeSlideCollectionOpen]);

  if (props.wholeSlideNucleusCount === 0 && !props.wholeSlideSegmentation.running) return null;
  const running = props.wholeSlideSegmentation.running;
  if (searching && (running || listedEntries.length === 0)) return null;
  // A search shows its matches without changing the stored expansion.
  const listOpen = searching || wholeSlideCollectionOpen;
  return (
    <section
      className={`minimal-annotation-group minimal-whole-slide-collection${props.wholeSlideNucleiVisible ? "" : " hidden"}`}
      aria-label="Whole image nuclei annotation group"
    >
      <AnnotationGroup
        groupKey={WHOLE_SLIDE_NUCLEI_COLLECTION_ID}
        label={props.view.group.label}
        count={searching ? listedEntries.length : props.wholeSlideNucleusCount}
        chips={props.chips}
        settingsOpen={props.settingsOpen}
        onOpenSettings={props.onOpenSettings}
        open={listOpen}
        onOpenChange={setWholeSlideCollectionOpen}
        visible={props.wholeSlideNucleiVisible}
        onVisibleChange={props.onWholeSlideNucleiVisibleChange}
        extraActions={
          <button
            type="button"
            className="minimal-icon-button reveal"
            aria-label="Clear whole image nuclei"
            title={running
              ? "Stop the segmentation before clearing its nuclei"
              : "Clear whole image nuclei (cannot be undone)"}
            disabled={running}
            onClick={() =>
              confirmClearWholeSlideNuclei(
                props.wholeSlideSegmentation,
                props.wholeSlideNucleusCount,
              )}
          >
            <IconTrash aria-hidden="true" size={14} stroke={1.6} />
          </button>
        }
      />
      {running && (
        <div className="minimal-task" aria-live="polite">
          <div className="line">
            <strong>Segmenting whole image</strong>
            {wholeSlideTotalFields > 0 && (
              <span>
                {wholeSlideCompletedFields.toLocaleString()} of{" "}
                {wholeSlideTotalFields.toLocaleString()} fields
              </span>
            )}
          </div>
          <ProgressBar
            value={props.wholeSlideSegmentation.progress}
            label="Whole image segmentation progress"
          />
          <div className="line">
            <span>
              {props.wholeSlideNucleusCount.toLocaleString()}{" "}
              {props.wholeSlideNucleusCount === 1 ? "nucleus" : "nuclei"} found
            </span>
            <button
              type="button"
              className="minimal-button danger compact"
              title="Stop after the current field and keep the nuclei found so far"
              onClick={props.wholeSlideSegmentation.cancel}
            >
              <IconPlayerStop aria-hidden="true" size={12} stroke={1.7} />
              <span>Stop</span>
            </button>
          </div>
        </div>
      )}
      {listOpen && !running && listedEntries.length > 0 && (
        listedEntries.length > 100 ? (
          <VirtualAnnotationList
            items={listedEntries}
            selectedAnnotationId={props.selectedAnnotationId}
            getId={wholeSlideRowId}
            renderRow={renderWholeSlideRow}
            label="Whole image nuclei list"
          />
        ) : (
          <ul className="minimal-annotation-list-rows">
            {listedEntries.map(renderWholeSlideRow)}
          </ul>
        )
      )}
      {wholeSlideCollectionOpen && !running && !searching && (
        <button
          type="button"
          className="minimal-class-more"
          disabled={props.controlsDisabled}
          onClick={props.onRunAgain}
        >
          <IconRefresh aria-hidden="true" size={12} stroke={1.7} />
          <span>Run again…</span>
        </button>
      )}
    </section>
  );
}
