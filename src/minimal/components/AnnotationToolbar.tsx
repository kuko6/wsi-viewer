import { type ComponentType, useEffect, useRef, useState } from "react";
import {
  IconClick,
  IconList,
  IconOvalVertical,
  IconPointer2,
  IconPolygon,
  type IconProps,
  IconRectangle,
  IconSketching,
} from "@tabler/icons-react";
import type { ImageAnnotation } from "../../types";
import { AnnotationListPanel } from "./AnnotationListPanel";

type AnnotationTool =
  | "select"
  | "freehand"
  | "polygon"
  | "click"
  | "shape";

type GeometricShape = "rectangle" | "ellipse";

type IconComponent = ComponentType<IconProps>;

function ToolIcon({ icon: Icon }: { icon: IconComponent }) {
  return <Icon aria-hidden="true" size={19} stroke={1.6} />;
}

type AnnotationToolButtonProps = {
  label: string;
  icon: IconComponent;
  selected?: boolean;
  onClick?: () => void;
};

function AnnotationToolButton({
  label,
  icon,
  selected = false,
  onClick,
}: AnnotationToolButtonProps) {
  return (
    <button
      type="button"
      title={label}
      className={selected ? "selected" : ""}
      onClick={onClick}
    >
      <ToolIcon icon={icon} />
      <span>{label}</span>
    </button>
  );
}

export function AnnotationToolbar(props: {
  activeTool: AnnotationTool;
  onToolChange: (tool: AnnotationTool) => void;
  annotations: ImageAnnotation[];
  selectedAnnotationId: string | null;
  onSelectAnnotation: (id: string | null) => void;
  onDeleteAnnotation: (id: string) => void;
  onSetAnnotationColor: (
    id: string,
    color: [number, number, number],
  ) => void;
  onRenameAnnotation: (id: string, name: string) => void;
}) {
  const { activeTool, onToolChange } = props;

  const [shape, setShape] = useState<GeometricShape>("rectangle");

  const [shapeMenuOpen, setShapeMenuOpen] = useState(false);

  const [listOpen, setListOpen] = useState(false);

  const shapeMenuRef = useRef<HTMLDivElement>(null);

  const listRef = useRef<HTMLDivElement>(null);

  const ShapeIcon = shape === "rectangle" ? IconRectangle : IconOvalVertical;

  useEffect(() => {
    if (!shapeMenuOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (
        shapeMenuOpen &&
        shapeMenuRef.current &&
        !shapeMenuRef.current.contains(event.target as Node)
      ) {
        setShapeMenuOpen(false);
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [shapeMenuOpen]);

  return (
    <nav
      id="minimal-annotations-tools"
      className="minimal-annotation-toolbar"
      aria-label="Annotation tools"
    >
      <AnnotationToolButton
        label="Select"
        icon={IconPointer2}
        selected={activeTool === "select"}
        onClick={() => onToolChange("select")}
      />
      {/* NOTE: Doesnt need to be included in the first minimal version */}
      <AnnotationToolButton
        label="Click"
        icon={IconClick}
        selected={activeTool === "click"}
        onClick={() => onToolChange("click")}
      />
      <AnnotationToolButton
        label="Freehand"
        icon={IconSketching}
        selected={activeTool === "freehand"}
        onClick={() => onToolChange("freehand")}
      />
      <AnnotationToolButton
        label="Polygon"
        icon={IconPolygon}
        selected={activeTool === "polygon"}
        onClick={() => onToolChange("polygon")}
      />
      <div ref={shapeMenuRef} className="minimal-shape-picker">
        {shapeMenuOpen && (
          <div className="minimal-shape-menu">
            <button
              type="button"
              onClick={() => {
                setShape("rectangle");
                setShapeMenuOpen(false);
              }}
            >
              <ToolIcon icon={IconRectangle} />
              <span>Rectangle</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setShape("ellipse");
                setShapeMenuOpen(false);
              }}
            >
              <ToolIcon icon={IconOvalVertical} />
              <span>Ellipse</span>
            </button>
          </div>
        )}
        <AnnotationToolButton
          label="Shape"
          icon={ShapeIcon}
          selected={activeTool === "shape"}
          onClick={() => {
            onToolChange("shape");
            setShapeMenuOpen((open) => !open);
          }}
        />
      </div>

      <div className="minimal-annotation-separator" />

      <div ref={listRef} className="minimal-annotation-list-picker">
        {listOpen && (
          <AnnotationListPanel
            annotations={props.annotations}
            selectedAnnotationId={props.selectedAnnotationId}
            onSelectAnnotation={props.onSelectAnnotation}
            onDeleteAnnotation={props.onDeleteAnnotation}
            onSetAnnotationColor={props.onSetAnnotationColor}
            onRenameAnnotation={props.onRenameAnnotation}
            onClose={() => setListOpen(false)}
          />
        )}
        <button
          type="button"
          className={`minimal-annotation-list-button${
            listOpen ? " selected" : ""
          }`}
          title="Annotation list"
          aria-label="Annotation list"
          aria-expanded={listOpen}
          onClick={() => setListOpen((open) => !open)}
        >
          <ToolIcon icon={IconList} />
        </button>
      </div>
    </nav>
  );
}
