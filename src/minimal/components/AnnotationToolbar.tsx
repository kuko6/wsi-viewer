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

export function AnnotationToolbar() {
  const [activeTool, setActiveTool] = useState<AnnotationTool>("select");

  const [shape, setShape] = useState<GeometricShape>("rectangle");

  const [shapeMenuOpen, setShapeMenuOpen] = useState(false);

  const shapeMenuRef = useRef<HTMLDivElement>(null);

  const ShapeIcon = shape === "rectangle" ? IconRectangle : IconOvalVertical;

  useEffect(() => {
    if (!shapeMenuOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (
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
        onClick={() => setActiveTool("select")}
      />
      {/* NOTE: Doesnt need to be included in the first minimal version */}
      <AnnotationToolButton
        label="Click"
        icon={IconClick}
        selected={activeTool === "click"}
        onClick={() => setActiveTool("click")}
      />
      <AnnotationToolButton
        label="Freehand"
        icon={IconSketching}
        selected={activeTool === "freehand"}
        onClick={() => setActiveTool("freehand")}
      />
      <AnnotationToolButton
        label="Polygon"
        icon={IconPolygon}
        selected={activeTool === "polygon"}
        onClick={() => setActiveTool("polygon")}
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
            setActiveTool("shape");
            setShapeMenuOpen((open) => !open);
          }}
        />
      </div>

      <div className="minimal-annotation-separator" />

      <button
        type="button"
        className="minimal-annotation-list-button"
        title="Annotation list"
      >
        <ToolIcon icon={IconList} />
      </button>
    </nav>
  );
}
