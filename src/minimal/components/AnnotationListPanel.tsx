import { useRef, useState } from "react";
import { IconTrash, IconX } from "@tabler/icons-react";
import { hexToRgb, rgbToHex } from "../../lib/color";
import type { ImageAnnotation } from "../../types";

export function AnnotationListPanel(props: {
  annotations: ImageAnnotation[];
  selectedAnnotationId: string | null;
  onSelectAnnotation: (id: string | null) => void;
  onDeleteAnnotation: (id: string) => void;
  onSetAnnotationColor: (
    id: string,
    color: [number, number, number],
  ) => void;
  onRenameAnnotation: (id: string, name: string) => void;
  onClose: () => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null)
  const editingInputRef = useRef<HTMLInputElement>(null)

  const commitRename = (id: string, input: HTMLInputElement) => {
    const trimmed = input.value.trim()
    if (trimmed) props.onRenameAnnotation(id, trimmed)
    setEditingId(null)
  }

  return (
    <aside className="minimal-annotation-list">
      <header className="minimal-annotation-list-heading">
        <div>
          <h2>Annotations</h2>
          <p>
            {props.annotations.length === 0
              ? "No annotations yet"
              : `${props.annotations.length} drawn`}
          </p>
        </div>
        <button
          type="button"
          className="minimal-tool-close"
          aria-label="Close annotation list"
          onClick={props.onClose}
        >
          <IconX aria-hidden="true" size={18} stroke={1.6} />
        </button>
      </header>
      {props.annotations.length === 0 ? (
        <p className="minimal-annotation-list-empty">
          Pick Freehand and draw on the image.
        </p>
      ) : (
        <ul className="minimal-annotation-list-rows">
          {props.annotations.map((annotation) => {
            const selected = annotation.id === props.selectedAnnotationId
            const editing = editingId === annotation.id
            return (
              <li
                key={annotation.id}
                className={selected ? "selected" : ""}
              >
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
                    ref={editingInputRef}
                    className="minimal-annotation-name-input"
                    defaultValue={annotation.name}
                    aria-label={`Rename ${annotation.name}`}
                    autoFocus
                    onFocus={(event) =>
                      event.currentTarget.select()
                    }
                    onBlur={(event) =>
                      commitRename(annotation.id, event.currentTarget)
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault()
                        event.currentTarget.blur()
                      } else if (event.key === "Escape") {
                        setEditingId(null)
                        event.currentTarget.blur()
                      }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="minimal-annotation-name"
                    title={`${annotation.name} — double-click to rename`}
                    onDoubleClick={() => setEditingId(annotation.id)}
                    onClick={() => props.onSelectAnnotation(annotation.id)}
                  >
                    {annotation.name}
                  </button>
                )}
                <button
                  type="button"
                  className="minimal-annotation-delete"
                  aria-label={`Delete ${annotation.name}`}
                  title={`Delete ${annotation.name}`}
                  onClick={() => props.onDeleteAnnotation(annotation.id)}
                >
                  <IconTrash aria-hidden="true" size={15} stroke={1.6} />
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </aside>
  );
}
