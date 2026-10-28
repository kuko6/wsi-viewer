import { memo, useEffect, useMemo, useRef, useState } from "react";
import { IconChevronDown, IconChevronRight, IconTrash } from "@tabler/icons-react";
import { hexToRgb, rgbToHex } from "../../lib/color";
import type { ImageAnnotation } from "../../types";
import { importedSegmentationKind } from "../lib/importedSegmentationAnnotations";
import { GROUP_COLOR_HINT } from "../model/annotationDisplay";

export type AnnotationRowActions = {
  select: (id: string) => void;
  delete: (id: string) => void;
  setColor: (id: string, color: [number, number, number]) => void;
  rename: (id: string, name: string) => void;
};

// The row's icon is the annotation's own outline, scaled into the icon-sm
// (14px) slot and drawn in the color it currently has on the slide. An
// imported cell's row also draws its nucleus inside it, at the same scale.
const ANNOTATION_PREVIEW_WIDTH = 14;
const ANNOTATION_PREVIEW_HEIGHT = 14;
const ANNOTATION_PREVIEW_PADDING = 1;
const ANNOTATION_PREVIEW_MAX_POINTS = 192;

type PreviewBounds = { minX: number; minY: number; maxX: number; maxY: number };

function finitePoints(points: ImageAnnotation["points"]) {
  return points.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
}

function previewBounds(
  ...shapes: ImageAnnotation["points"][]
): PreviewBounds {
  const bounds = {
    minX: Number.POSITIVE_INFINITY,
    minY: Number.POSITIVE_INFINITY,
    maxX: Number.NEGATIVE_INFINITY,
    maxY: Number.NEGATIVE_INFINITY,
  };
  for (const points of shapes) {
    for (const [x, y] of finitePoints(points)) {
      bounds.minX = Math.min(bounds.minX, x);
      bounds.minY = Math.min(bounds.minY, y);
      bounds.maxX = Math.max(bounds.maxX, x);
      bounds.maxY = Math.max(bounds.maxY, y);
    }
  }
  return bounds;
}

// Fits `bounds` into the icon; shapes sharing bounds keep their relative
// size and position.
function annotationPreviewPath(
  points: ImageAnnotation["points"],
  bounds: PreviewBounds = previewBounds(points),
): string {
  const validPoints = finitePoints(points);
  if (validPoints.length < 3) return "";
  const { minX, minY, maxX, maxY } = bounds;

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

export const AnnotationRow = memo(function AnnotationRow(props: {
  annotation: ImageAnnotation;
  // How the annotation currently draws in this split (group display
  // settings may recolor it); the color picker still edits its own color.
  displayColor?: [number, number, number];
  // False when the group sets the color (One color, By class, Per cell):
  // the icon then only shows it, as picking one here would change nothing.
  colorEditable?: boolean;
  // An imported cell's nucleus, folded into this row (foldImportedRows).
  nucleus?: ImageAnnotation;
  nucleusColor?: [number, number, number];
  // Rows of a list with folded nuclei: "toggle" rows keep a chevron column
  // (a blank one when there is no nucleus to show), and "nested" is a
  // nucleus row shown under its cell.
  layout?: "toggle" | "nested";
  expanded?: boolean;
  onToggleExpanded?: (id: string, expanded: boolean) => void;
  selected: boolean;
  actions: AnnotationRowActions;
}) {
  const { actions, annotation, nucleus, selected } = props;
  const colorEditable = props.colorEditable ?? true;
  const [editing, setEditing] = useState(false);
  const cancelledRenameRef = useRef(false);
  const rowRef = useRef<HTMLLIElement>(null);
  const nameButtonRef = useRef<HTMLButtonElement>(null);
  const preview = useMemo(() => {
    if (!nucleus) return { shape: annotationPreviewPath(annotation.points), nucleus: "" };
    const bounds = previewBounds(annotation.points, nucleus.points);
    return {
      shape: annotationPreviewPath(annotation.points, bounds),
      nucleus: annotationPreviewPath(nucleus.points, bounds),
    };
  }, [annotation.points, nucleus]);
  const shapeColor = `rgb(${(props.displayColor ?? annotation.color).join(" ")})`;
  const nucleusColor = nucleus
    ? `rgb(${(props.nucleusColor ?? nucleus.color).join(" ")})`
    : undefined;
  const deleteLabel = nucleus
    ? `Delete ${annotation.name} and its nucleus; Undo restores both`
    : importedSegmentationKind(annotation.collectionId)
    ? `Delete ${annotation.name} and its paired region; Undo restores both`
    : `Delete ${annotation.name}; Undo can restore it`;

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
    <li
      ref={rowRef}
      className={[
        selected ? "selected" : "",
        props.layout === "toggle" ? "has-toggle" : "",
        props.layout === "nested" ? "nested" : "",
      ].filter(Boolean).join(" ")}
    >
      {props.layout === "toggle" && (nucleus ? (
        <button
          type="button"
          className="minimal-annotation-row-toggle"
          aria-expanded={props.expanded ?? false}
          aria-label={`${props.expanded ? "Hide" : "Show"} the nucleus of ${annotation.name}`}
          onClick={() =>
            props.onToggleExpanded?.(annotation.id, !props.expanded)
          }
        >
          {props.expanded ? (
            <IconChevronDown aria-hidden="true" size={12} stroke={1.7} />
          ) : (
            <IconChevronRight aria-hidden="true" size={12} stroke={1.7} />
          )}
        </button>
      ) : (
        <span aria-hidden="true" />
      ))}
      <label
        className="minimal-annotation-swatch"
        style={{ color: shapeColor }}
        title={colorEditable
          ? `Color of ${annotation.name}: click to change it`
          : GROUP_COLOR_HINT}
      >
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${ANNOTATION_PREVIEW_WIDTH} ${ANNOTATION_PREVIEW_HEIGHT}`}
        >
          <path d={preview.shape} />
          {preview.nucleus && (
            <path
              className="nucleus"
              d={preview.nucleus}
              style={{ color: nucleusColor }}
            />
          )}
        </svg>
        <input
          type="color"
          disabled={!colorEditable}
          value={rgbToHex(props.displayColor ?? annotation.color)}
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
          title={`${annotation.name}: double click or press F2 to rename`}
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
        aria-label={deleteLabel}
        title={deleteLabel}
        onClick={() => actions.delete(annotation.id)}
      >
        <IconTrash aria-hidden="true" size={14} stroke={1.6} />
      </button>
    </li>
  );
});

