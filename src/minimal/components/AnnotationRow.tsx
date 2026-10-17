import { memo, useEffect, useMemo, useRef, useState } from "react";
import { IconTrash } from "@tabler/icons-react";
import { hexToRgb, rgbToHex } from "../../lib/color";
import type { ImageAnnotation } from "../../types";
import { importedSegmentationKind } from "../lib/importedSegmentationAnnotations";

export type AnnotationRowActions = {
  select: (id: string) => void;
  delete: (id: string) => void;
  setColor: (id: string, color: [number, number, number]) => void;
  rename: (id: string, name: string) => void;
};

// The row's icon is the annotation's own outline, scaled into the icon-sm
// (14px) slot and drawn in the color it currently has on the slide.
const ANNOTATION_PREVIEW_WIDTH = 14;
const ANNOTATION_PREVIEW_HEIGHT = 14;
const ANNOTATION_PREVIEW_PADDING = 1;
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

export const AnnotationRow = memo(function AnnotationRow(props: {
  annotation: ImageAnnotation;
  // How the annotation currently draws in this split (group display
  // settings may recolor it); the color picker still edits its own color.
  displayColor?: [number, number, number];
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
  const shapeColor = `rgb(${(props.displayColor ?? annotation.color).join(" ")})`;
  const deleteLabel = importedSegmentationKind(annotation.collectionId)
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
    <li ref={rowRef} className={selected ? "selected" : ""}>
      <label
        className="minimal-annotation-swatch"
        style={{ color: shapeColor }}
        title={`Color of ${annotation.name}: click to change it`}
      >
        <svg
          aria-hidden="true"
          viewBox={`0 0 ${ANNOTATION_PREVIEW_WIDTH} ${ANNOTATION_PREVIEW_HEIGHT}`}
        >
          <path d={previewPath} />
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

