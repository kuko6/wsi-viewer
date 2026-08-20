import {
  type ComponentType,
  type Ref,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  IconArrowBackUp,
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
  disabled?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  menuOpen?: boolean;
  menuControls?: string;
  hint?: string;
  onClick?: () => void;
};

function AnnotationToolButton({
  label,
  icon,
  selected = false,
  disabled = false,
  buttonRef,
  menuOpen,
  menuControls,
  hint,
  onClick,
}: AnnotationToolButtonProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      title={hint ?? label}
      aria-label={hint ?? label}
      className={selected ? "selected" : ""}
      aria-pressed={selected}
      aria-expanded={menuOpen}
      aria-controls={menuControls}
      aria-haspopup={menuControls ? "menu" : undefined}
      disabled={disabled}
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
  canUndo: boolean;
  onUndo: () => void;
  listOpen: boolean;
  onListOpenChange: (open: boolean) => void;
}) {
  const { activeTool, onToolChange } = props;
  const [shape, setShape] = useState<GeometricShape>("rectangle");
  const [shapeMenuOpen, setShapeMenuOpen] = useState(false);
  const shapeMenuRef = useRef<HTMLDivElement>(null);
  const shapeTriggerRef = useRef<HTMLButtonElement>(null);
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
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [shapeMenuOpen]);

  return (
    <nav
      id="minimal-annotations-tools"
      className="minimal-annotation-toolbar"
      aria-label="Annotation tools"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !shapeMenuOpen) return;
        event.preventDefault();
        event.stopPropagation();
        setShapeMenuOpen(false);
        shapeTriggerRef.current?.focus();
      }}
    >
      <AnnotationToolButton
        label="Select"
        icon={IconPointer2}
        selected={activeTool === "select"}
        onClick={() => onToolChange("select")}
      />
      <AnnotationToolButton
        label="Click"
        icon={IconClick}
        selected={activeTool === "click"}
        disabled
        hint="Click annotation — planned"
        onClick={() => onToolChange("click")}
      />
      <AnnotationToolButton
        label="Freehand"
        icon={IconSketching}
        selected={activeTool === "freehand"}
        hint="Freehand annotation — hold Space to pan"
        onClick={() => onToolChange("freehand")}
      />
      <AnnotationToolButton
        label="Polygon"
        icon={IconPolygon}
        selected={activeTool === "polygon"}
        disabled
        hint="Polygon annotation — planned"
        onClick={() => onToolChange("polygon")}
      />
      <div ref={shapeMenuRef} className="minimal-shape-picker">
        {shapeMenuOpen && (
          <div
            id="minimal-annotation-shape-menu"
            className="minimal-shape-menu"
            role="menu"
            aria-label="Shape tool"
          >
            <button
              type="button"
              role="menuitemradio"
              aria-checked={shape === "rectangle"}
              onClick={() => {
                setShape("rectangle");
                setShapeMenuOpen(false);
                shapeTriggerRef.current?.focus();
              }}
            >
              <ToolIcon icon={IconRectangle} />
              <span>Rectangle</span>
            </button>

            <button
              type="button"
              role="menuitemradio"
              aria-checked={shape === "ellipse"}
              onClick={() => {
                setShape("ellipse");
                setShapeMenuOpen(false);
                shapeTriggerRef.current?.focus();
              }}
            >
              <ToolIcon icon={IconOvalVertical} />
              <span>Ellipse</span>
            </button>
          </div>
        )}
        <AnnotationToolButton
          buttonRef={shapeTriggerRef}
          label="Shape"
          icon={ShapeIcon}
          selected={activeTool === "shape"}
          disabled
          hint="Rectangle and ellipse annotations — planned"
          menuOpen={shapeMenuOpen}
          menuControls="minimal-annotation-shape-menu"
          onClick={() => {
            onToolChange("shape");
            setShapeMenuOpen((open) => !open);
          }}
        />
      </div>

      <div className="minimal-annotation-separator" aria-hidden="true" />

      <button
        type="button"
        className="minimal-annotation-undo-button"
        title={
          props.canUndo
            ? "Undo last annotation change"
            : "Nothing to undo"
        }
        aria-label="Undo last annotation change"
        disabled={!props.canUndo}
        onClick={props.onUndo}
      >
        <ToolIcon icon={IconArrowBackUp} />
        <span>Undo</span>
      </button>

      <button
        type="button"
        className={`minimal-annotation-list-button${
          props.listOpen ? " selected" : ""
        }`}
        title={props.listOpen ? "Hide annotation list" : "Show annotation list"}
        aria-label={
          props.listOpen ? "Hide annotation list" : "Show annotation list"
        }
        aria-pressed={props.listOpen}
        aria-expanded={props.listOpen}
        aria-controls="minimal-annotation-list-tools"
        onClick={() => props.onListOpenChange(!props.listOpen)}
      >
        <ToolIcon icon={IconList} />
      </button>
    </nav>
  );
}
