import { useEffect, useMemo, useRef, useState } from "react";
import { IconChevronDown, IconChevronRight, IconEye, IconEyeOff, IconPlayerStop, IconRefresh, IconTrash } from "@tabler/icons-react";
import { WHOLE_SLIDE_NUCLEI_COLLECTION_ID, type ImageAnnotation } from "../../types";
import type { MinimalWholeSlideSegmentationController } from "../useMinimalWholeSlideSegmentation";
import { wholeSlideInstancePoints, type WholeSlideSegmentationChunk } from "../model/wholeSlideSegmentationChunk";
import { AnnotationRow, type AnnotationRowActions } from "./AnnotationRow";
import { VirtualAnnotationList } from "./VirtualAnnotationList";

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

function annotationCountLabel(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? "annotation" : "annotations"}`;
}

export function WholeSlideAnnotationCollection(props: {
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
}) {
  const [wholeSlideCollectionOpen, setWholeSlideCollectionOpen] =
    useState(true);
  const wasWholeSlideRunningRef = useRef(false);
  useEffect(() => {
    if (wasWholeSlideRunningRef.current && !props.wholeSlideSegmentation.running) {
      setWholeSlideCollectionOpen(true);
    }
    wasWholeSlideRunningRef.current = props.wholeSlideSegmentation.running;
  }, [props.wholeSlideSegmentation.running]);
  const confirmClearWholeSlideNuclei = () => {
    const count = props.wholeSlideNucleusCount;
    if (count === 0 || props.wholeSlideSegmentation.running) return;
    const confirmed = window.confirm(
      `Clear the whole-slide segmentation containing ${count.toLocaleString()} nuclei? This cannot be undone.`,
    );
    if (confirmed) props.wholeSlideSegmentation.clear();
  };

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
          selected={entry.id === props.selectedAnnotationId}
          actions={{ ...props.rowActions, select: selectWholeSlideAnnotation }}
        />
      );
    }
    const annotation: ImageAnnotation = {
      id: entry.id,
      name: `Nucleus ${entry.ordinal + 1}`,
      collectionId: WHOLE_SLIDE_NUCLEI_COLLECTION_ID,
      tool: 'polygon',
      points: wholeSlideInstancePoints(entry.chunk, entry.instanceIndex) ?? [],
      color: [142, 226, 250],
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
        selected={false}
        actions={actions}
      />
    );
  };
  const selectedWholeSlideAnnotation = wholeSlideAnnotations.some(
    (annotation) => annotation.id === props.selectedAnnotationId,
  );
  useEffect(() => {
    if (selectedWholeSlideAnnotation) setWholeSlideCollectionOpen(true);
  }, [selectedWholeSlideAnnotation]);

  useEffect(() => {
    if (props.wholeSlideSegmentation.running) setWholeSlideCollectionOpen(true);
  }, [props.wholeSlideSegmentation.running]);

  if (props.wholeSlideNucleusCount === 0 && !props.wholeSlideSegmentation.running) return null;
  return (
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
        ) : null}
        {!props.wholeSlideSegmentation.running && wholeSlideEntries.length > 0 && (
          wholeSlideEntries.length > 100 ? (
            <VirtualAnnotationList
              items={wholeSlideEntries}
              selectedAnnotationId={props.selectedAnnotationId}
              getId={wholeSlideRowId}
              renderRow={renderWholeSlideRow}
              label="Whole-image nuclei list"
            />
          ) : (
            <ul className="minimal-annotation-list-rows collection-members">
              {wholeSlideEntries.map(renderWholeSlideRow)}
            </ul>
          )
        )}
        {!props.wholeSlideSegmentation.running && (
          <div className="minimal-annotation-collection-actions">
            <button
              type="button"
              disabled={props.controlsDisabled}
              onClick={() => {
                setWholeSlideCollectionOpen(true);
                props.onRunAgain();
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
  );
}
