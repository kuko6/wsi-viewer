import { useRef, useState } from "react";
import { IconFileExport, IconTrash } from "@tabler/icons-react";
import { hexToRgb, rgbToHex } from "../../lib/color";
import type { ImageAnnotation } from "../../types";

export function AnnotationListPanel(props: {
  fileName: string | null;
  annotations: ImageAnnotation[];
  selectedAnnotationId: string | null;
  exporting: boolean;
  exportError: string | null;
  onSelectAnnotation: (id: string | null) => void;
  onDeleteAnnotation: (id: string) => void;
  onSetAnnotationColor: (
    id: string,
    color: [number, number, number],
  ) => void;
  onRenameAnnotation: (id: string, name: string) => void;
  onExport: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const cancelledRenameRef = useRef<string | null>(null);
  const nameButtonRefs = useRef(new Map<string, HTMLButtonElement>());

  const focusNameButton = (id: string) => {
    requestAnimationFrame(() => nameButtonRefs.current.get(id)?.focus());
  };

  const commitRename = (
    id: string,
    input: HTMLInputElement,
    restoreFocus = false,
  ) => {
    if (cancelledRenameRef.current === id) {
      cancelledRenameRef.current = null;
      return;
    }
    const trimmed = input.value.trim();
    if (trimmed) props.onRenameAnnotation(id, trimmed);
    setEditingId(null);
    // Ordinary blur includes Tab navigation. Only explicit keyboard commits
    // should return focus to the name button; otherwise we would pull focus
    // backwards after the browser has advanced to the next control.
    if (restoreFocus) focusNameButton(id);
  };

  const cancelRename = (id: string) => {
    // Escape removes the input, which can synchronously emit blur. Remember the
    // cancellation so that blur cannot accidentally commit the discarded text.
    cancelledRenameRef.current = id;
    setEditingId(null);
    focusNameButton(id);
    requestAnimationFrame(() => {
      if (cancelledRenameRef.current === id) {
        cancelledRenameRef.current = null;
      }
    });
  };

  return (
    <aside className="minimal-annotation-panel">
      <header className="minimal-annotation-list-heading">
        <div className="minimal-annotation-list-heading-copy">
          <h2 id="minimal-annotation-list-tools-title">Annotations</h2>
          <p>{props.fileName ?? "Image"}</p>
          <div className="minimal-annotation-list-meta" aria-live="polite">
            <span>
              {props.annotations.length === 0
                ? "No annotations yet"
                : `${props.annotations.length} drawn`}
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
              : props.annotations.length > 0
              ? "Export annotations"
              : "Draw an annotation before exporting"
          }
          disabled={props.exporting || props.annotations.length === 0}
          onClick={props.onExport}
        >
          <IconFileExport aria-hidden="true" size={16} stroke={1.6} />
          <span>{props.exporting ? "Saving…" : "Export"}</span>
        </button>
      </header>
      {props.exportError && (
        <p className="minimal-annotation-export-error" role="alert">
          {props.exportError}
        </p>
      )}
      {props.annotations.length === 0 ? (
        <p className="minimal-annotation-list-empty">
          Pick Freehand and draw on the image.
        </p>
      ) : (
        <ul className="minimal-annotation-list-rows">
          {props.annotations.map((annotation) => {
            const selected = annotation.id === props.selectedAnnotationId;
            const editing = editingId === annotation.id;
            return (
              <li key={annotation.id} className={selected ? "selected" : ""}>
                <label
                  className="minimal-annotation-swatch"
                  title={`Color for ${annotation.name}`}
                >
                  <input
                    type="color"
                    value={rgbToHex(annotation.color)}
                    aria-label={`Color for ${annotation.name}`}
                    onChange={(event) =>
                      props.onSetAnnotationColor(
                        annotation.id,
                        hexToRgb(event.target.value),
                      )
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
                    onBlur={(event) =>
                      commitRename(annotation.id, event.currentTarget)
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        event.stopPropagation();
                        commitRename(
                          annotation.id,
                          event.currentTarget,
                          true,
                        );
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        event.stopPropagation();
                        cancelRename(annotation.id);
                      }
                    }}
                  />
                ) : (
                  <button
                    ref={(node) => {
                      if (node) nameButtonRefs.current.set(annotation.id, node);
                      else nameButtonRefs.current.delete(annotation.id);
                    }}
                    type="button"
                    className="minimal-annotation-name"
                    title={`${annotation.name} — double-click or press F2 to rename`}
                    aria-label={`${annotation.name}; press F2 to rename`}
                    aria-pressed={selected}
                    onDoubleClick={() => setEditingId(annotation.id)}
                    onKeyDown={(event) => {
                      if (event.key !== "F2") return;
                      event.preventDefault();
                      event.stopPropagation();
                      setEditingId(annotation.id);
                    }}
                    onClick={() => props.onSelectAnnotation(annotation.id)}
                  >
                    {annotation.name}
                  </button>
                )}
                <button
                  type="button"
                  className="minimal-annotation-delete"
                  aria-label={`Delete ${annotation.name}; Undo can restore it`}
                  title={`Delete ${annotation.name} — Undo can restore it`}
                  onClick={() => props.onDeleteAnnotation(annotation.id)}
                >
                  <IconTrash aria-hidden="true" size={15} stroke={1.6} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
