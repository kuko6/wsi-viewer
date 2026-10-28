import {
  type ComponentType,
  type Ref,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  IconClick,
  IconFrame,
  IconList,
  IconOvalVertical,
  IconPointer2,
  IconPolygon,
  type IconProps,
  IconRectangle,
  IconSketching,
} from "@tabler/icons-react";
import type { MinimalChannel } from "../useMinimalChannels";
import type { MinimalSmartSegmentationController } from "../useMinimalSmartSegmentation";
import { SmartClickPopover } from "./SmartClickPopover";

type AnnotationTool =
  | "select"
  | "freehand"
  | "polygon"
  | "click"
  | "rectangle"
  | "ellipse";

type GeometricShape = "rectangle" | "ellipse";

// Matches --popover-width in minimal.css; used to keep the popover on screen.
const SMART_POPOVER_WIDTH = 240;

type IconComponent = ComponentType<IconProps>;

// Slightly under icon-md in the bar so it matches its label text; icon-sm in
// the shape menu rows.
function ToolIcon({ icon: Icon, small = false }: {
  icon: IconComponent;
  small?: boolean;
}) {
  return <Icon aria-hidden="true" size={small ? 14 : 15} stroke={1.6} />;
}

type AnnotationToolButtonProps = {
  label: string;
  icon: IconComponent;
  selected?: boolean;
  disabled?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  menuOpen?: boolean;
  menuControls?: string;
  menuKind?: "menu" | "dialog";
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
  menuKind = "menu",
  hint,
  onClick,
}: AnnotationToolButtonProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      title={hint ?? label}
      aria-label={hint ?? label}
      className={`minimal-annotation-tool-button${selected ? " selected" : ""}`}
      aria-pressed={selected}
      aria-expanded={menuOpen}
      aria-controls={menuControls}
      aria-haspopup={menuControls ? menuKind : undefined}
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
  listOpen: boolean;
  onListOpenChange: (open: boolean) => void;
  onAnnotateWholeImage: () => void;
  channels: MinimalChannel[];
  smartSegmentation: MinimalSmartSegmentationController;
}) {
  const { activeTool, onToolChange } = props;
  const [shape, setShape] = useState<GeometricShape>("rectangle");
  const [shapeMenuOpen, setShapeMenuOpen] = useState(false);
  const [smartPopoverOpen, setSmartPopoverOpen] = useState(false);
  const [smartPopoverPosition, setSmartPopoverPosition] = useState({
    left: 8,
    bottom: 54,
  });
  const shapeMenuRef = useRef<HTMLDivElement>(null);
  const shapeTriggerRef = useRef<HTMLButtonElement>(null);
  const smartTriggerRef = useRef<HTMLButtonElement>(null);
  const ShapeIcon = shape === "rectangle" ? IconRectangle : IconOvalVertical;

  useEffect(() => {
    if (activeTool === "rectangle" || activeTool === "ellipse") {
      setShape(activeTool);
    }
  }, [activeTool]);

  useEffect(() => {
    if (activeTool !== "click") setSmartPopoverOpen(false);
  }, [activeTool]);

  useLayoutEffect(() => {
    if (!smartPopoverOpen) return;
    const positionPopover = () => {
      const trigger = smartTriggerRef.current;
      const bounds = trigger?.getBoundingClientRect();
      // Sits a space-8 gap above the bar itself, not above the tool button.
      const barTop =
        trigger?.closest("nav")?.getBoundingClientRect().top ?? bounds?.top;
      if (!bounds || barTop === undefined) return;
      const width = Math.min(SMART_POPOVER_WIDTH, window.innerWidth - 16);
      setSmartPopoverPosition({
        left: Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8)),
        bottom: Math.max(8, window.innerHeight - barTop + 8),
      });
    };
    positionPopover();
    window.addEventListener("resize", positionPopover);
    document.addEventListener("scroll", positionPopover, true);
    return () => {
      window.removeEventListener("resize", positionPopover);
      document.removeEventListener("scroll", positionPopover, true);
    };
  }, [smartPopoverOpen]);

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
        if (event.key !== "Escape") return;
        if (smartPopoverOpen) {
          event.preventDefault();
          event.stopPropagation();
          setSmartPopoverOpen(false);
          smartTriggerRef.current?.focus();
          return;
        }
        if (!shapeMenuOpen) return;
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
        hint="Select: drag inside to move, drag a vertex to reshape, click an edge to add a vertex, ⌥ click a vertex to delete it, ⌥ click an annotation to delete it"
        onClick={() => onToolChange("select")}
      />
      <div className="minimal-smart-click-picker">
        <AnnotationToolButton
          buttonRef={smartTriggerRef}
          label="Click"
          icon={IconClick}
          selected={activeTool === "click"}
          hint="Smart Click: click an object or drag a box around it; hold Space to pan"
          menuOpen={activeTool === "click" && smartPopoverOpen}
          menuControls="minimal-smart-click-settings"
          menuKind="dialog"
          onClick={() => {
            if (activeTool === "click") {
              setSmartPopoverOpen((open) => !open);
              return;
            }
            onToolChange("click");
            setSmartPopoverOpen(true);
          }}
        />
        {activeTool === "click" && smartPopoverOpen &&
          createPortal(
            <SmartClickPopover
              channels={props.channels}
              controller={props.smartSegmentation}
              style={smartPopoverPosition}
            />,
            document.body,
          )}
      </div>
      <AnnotationToolButton
        label="Freehand"
        icon={IconSketching}
        selected={activeTool === "freehand"}
        hint="Freehand: drag to draw; hold Space to pan"
        onClick={() => onToolChange("freehand")}
      />
      <AnnotationToolButton
        label="Polygon"
        icon={IconPolygon}
        selected={activeTool === "polygon"}
        hint="Polygon: click to place points, double click or press Enter to finish"
        onClick={() => onToolChange("polygon")}
      />
      <div ref={shapeMenuRef} className="minimal-shape-picker">
        {shapeMenuOpen && (
          <div
            id="minimal-annotation-shape-menu"
            className="minimal-menu minimal-shape-menu"
            role="menu"
            aria-label="Shape tool"
          >
            <button
              type="button"
              role="menuitemradio"
              className={`minimal-row${shape === "rectangle" ? " is-on" : ""}`}
              aria-checked={shape === "rectangle"}
              onClick={() => {
                setShape("rectangle");
                onToolChange("rectangle");
                setShapeMenuOpen(false);
                shapeTriggerRef.current?.focus();
              }}
            >
              <ToolIcon icon={IconRectangle} small />
              <span className="name">Rectangle</span>
            </button>

            <button
              type="button"
              role="menuitemradio"
              className={`minimal-row${shape === "ellipse" ? " is-on" : ""}`}
              aria-checked={shape === "ellipse"}
              onClick={() => {
                setShape("ellipse");
                onToolChange("ellipse");
                setShapeMenuOpen(false);
                shapeTriggerRef.current?.focus();
              }}
            >
              <ToolIcon icon={IconOvalVertical} small />
              <span className="name">Ellipse</span>
            </button>

            <div className="minimal-menu-sep" role="separator" />

            <button
              type="button"
              role="menuitem"
              className="minimal-row"
              onClick={() => {
                props.onAnnotateWholeImage();
                onToolChange("select");
                setShapeMenuOpen(false);
                shapeTriggerRef.current?.focus();
              }}
            >
              <ToolIcon icon={IconFrame} small />
              <span className="name">Whole image</span>
            </button>
          </div>
        )}
        <AnnotationToolButton
          buttonRef={shapeTriggerRef}
          label="Shape"
          icon={ShapeIcon}
          selected={activeTool === "rectangle" || activeTool === "ellipse"}
          hint={`${shape === "rectangle" ? "Rectangle" : "Ellipse"}: drag to draw; hold Shift for a ${shape === "rectangle" ? "square" : "circle"}`}
          menuOpen={shapeMenuOpen}
          menuControls="minimal-annotation-shape-menu"
          onClick={() => {
            onToolChange(shape);
            setShapeMenuOpen((open) => !open);
          }}
        />
      </div>

      <div className="minimal-annotation-separator" aria-hidden="true" />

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
