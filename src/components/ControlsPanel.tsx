import { memo, useEffect, useRef, useState } from "react";
import { MAX_VIV_CHANNELS } from "../constants";
import type {
  ActiveAnnotationTool,
  AnnotationFillMode,
  FreehandRoiAnnotation,
  LoadedImage,
  LoadedSegmentation,
  SegmentationClass,
  SegmentationColorMode,
  SegmentationFillMode,
  SegmentationMode,
  SmartSegmentationMode,
  SmartSegmentationMethod,
} from "../types";
import { hexToRgb, rgbToHex } from "../lib/color";
import { getDomainMax } from "../lib/contrast";
import type { ChannelHistogram } from "../lib/histogram";
import type { SmartSegmentationModel } from "../lib/smartSegmentation";
import { HistogramStrip } from "./HistogramStrip";

type ViewerViewState = {
  zoom?: number;
  target?: number[];
};

type LoaderLevelMeta = {
  labels?: string[];
  shape?: number[];
};

// performance.memory is Chromium-only and unprefixed in Electron's renderer.
// Values are in bytes — convert to whole MB so the number doesn't churn every
// tick on tiny allocations.
function useHeapSample(intervalMs = 1000) {
  const [sample, setSample] = useState<{ used: number; total: number } | null>(
    null,
  );
  useEffect(() => {
    const read = () => {
      const mem = (performance as unknown as {
        memory?: { usedJSHeapSize: number; totalJSHeapSize: number };
      }).memory;
      if (!mem) return;
      setSample({
        used: Math.round(mem.usedJSHeapSize / 1048576),
        total: Math.round(mem.totalJSHeapSize / 1048576),
      });
    };
    read();
    const id = setInterval(read, intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return sample;
}

// The channel list is the most expensive part of the controls panel
// (~6 inputs per channel × up to 18 channels). It's isolated behind React.memo
// so that view-state changes (which fire on every mousemove during pan) don't
// rebuild it. For the memo to work the callbacks passed in must be stable —
// `Pane` wraps them in `useCallback`.
const ChannelsList = memo(function ChannelsList(props: {
  image: LoadedImage;
  colors: [number, number, number][];
  contrastLimits: [number, number][];
  channelsVisible: boolean[];
  activeCount: number;
  singleChannelMode: boolean;
  domainMax: number;
  histograms: (ChannelHistogram | null)[];
  onToggleChannel: (i: number) => void;
  onSetChannelColor: (i: number, hex: string) => void;
  onSetChannelContrast: (i: number, min: number, max: number) => void;
  onExpandHistogram: (i: number) => void;
  onResetHistogram: (i: number) => void;
}) {
  const {
    image,
    colors,
    contrastLimits,
    channelsVisible,
    activeCount,
    singleChannelMode,
    domainMax,
    histograms,
    onToggleChannel,
    onSetChannelColor,
    onSetChannelContrast,
    onExpandHistogram,
    onResetHistogram,
  } = props;
  return (
    <>
      <h3>
        Channels{" "}
        <span
          style={{ fontWeight: 400, color: "#888", fontSize: "0.8rem" }}
        >
          ({activeCount}/{singleChannelMode ? 1 : MAX_VIV_CHANNELS} active)
        </span>
      </h3>
      {colors.map((color, i) => {
        const name = image.metadata?.Pixels?.Channels?.[i]?.Name ??
          `Channel ${i}`;
        const visible = channelsVisible[i] ?? false;
        const atCap = !singleChannelMode &&
          !visible &&
          activeCount >= MAX_VIV_CHANNELS;
        const [min, max] = contrastLimits[i] ?? [0, 65535];

        return (
          <div
            key={i}
            className="channel"
            style={{ opacity: atCap ? 0.45 : 1 }}
          >
            <div className="channel-header">
              <label>
                <input
                  type={singleChannelMode ? "radio" : "checkbox"}
                  name={singleChannelMode ? "grayscale-channel" : undefined}
                  checked={visible}
                  disabled={atCap}
                  onChange={() => onToggleChannel(i)}
                />
                <span title={name}>{name}</span>
              </label>
              <input
                type="color"
                value={rgbToHex(color)}
                onChange={(e) => onSetChannelColor(i, e.target.value)}
              />
            </div>
            <div className="contrast-row">
              <input
                className="contrast-input"
                type="number"
                value={min}
                step={1}
                onChange={(e) =>
                  onSetChannelContrast(i, Number(e.target.value), max)}
              />
              <input
                type="range"
                min={0}
                max={domainMax}
                step={1}
                value={Math.max(0, Math.min(domainMax, min))}
                onChange={(e) =>
                  onSetChannelContrast(i, Number(e.target.value), max)}
              />
            </div>
            <div className="contrast-row">
              <input
                className="contrast-input"
                type="number"
                value={max}
                step={1}
                onChange={(e) =>
                  onSetChannelContrast(i, min, Number(e.target.value))}
              />
              <input
                type="range"
                min={0}
                max={domainMax}
                step={1}
                value={Math.max(0, Math.min(domainMax, max))}
                onChange={(e) =>
                  onSetChannelContrast(i, min, Number(e.target.value))}
              />
            </div>
            <HistogramStrip
              histogram={histograms[i] ?? null}
              color={color}
              contrastMin={min}
              contrastMax={max}
              domainMax={domainMax}
              onExpand={() => onExpandHistogram(i)}
              onReset={() => onResetHistogram(i)}
            />
          </div>
        );
      })}
    </>
  );
});

const MAX_CLASS_ROWS = 64;

// Renders one row per unique class. Edits go through `onSet(key, color | null)`
// so the parent can either store the override or, if the user resets to the
// original color, drop the override entirely.
function SegmentationClassList(props: {
  classes: SegmentationClass[];
  overrides: Record<string, [number, number, number]>;
  disabled: boolean;
  onSet: (key: string, color: [number, number, number] | null) => void;
}) {
  const { classes, overrides, disabled, onSet } = props;
  const visible = classes.slice(0, MAX_CLASS_ROWS);
  const truncated = classes.length > MAX_CLASS_ROWS;
  return (
    <div className="segmentation-classes">
      <div className="segmentation-classes-title">
        Classes{" "}
        <span>
          {truncated
            ? `${visible.length} of ${classes.length}`
            : `${classes.length}`}
        </span>
      </div>
      {visible.map((cls) => {
        const override = overrides[cls.key];
        const current = override ?? cls.color;
        return (
          <div key={cls.key} className="segmentation-class-row">
            <label
              className="color-swatch"
              style={{
                background: `rgb(${current[0]}, ${current[1]}, ${current[2]})`,
              }}
            >
              <input
                type="color"
                value={rgbToHex(current)}
                disabled={disabled}
                onChange={(e) => onSet(cls.key, hexToRgb(e.target.value))}
                aria-label={`Color for ${cls.name}`}
              />
            </label>
            <div className="segmentation-class-meta">
              <span className="segmentation-class-name" title={cls.name}>
                {cls.name}
              </span>
              <span className="segmentation-class-count">
                {cls.count.toLocaleString()}
              </span>
            </div>
          </div>
        );
      })}
      {truncated && (
        <div className="segmentation-classes-note">
          {classes.length - MAX_CLASS_ROWS} more classes hidden (long-tail).
        </div>
      )}
    </div>
  );
}

const ANNOTATION_TOOLS: { tool: ActiveAnnotationTool; label: string }[] = [
  { tool: 'freehand', label: 'Freehand' },
  { tool: 'rectangle', label: 'Rectangle' },
  { tool: 'polygon', label: 'Polygon' },
  { tool: 'ellipse', label: 'Ellipse' },
  { tool: 'smart', label: 'Smart Segment' },
]

// The selected annotation's full quantification now lives in the floating RoiInspector
// (parallel to the cell inspector); this sidebar panel keeps the annotation
// tool selector, the annotation list, and the cross-pane copy action.
function AnnotationsPanel(props: {
  image: LoadedImage;
  annotationTool: ActiveAnnotationTool | null;
  smartSegmentationMode: SmartSegmentationMode;
  smartSegmentationMethod: SmartSegmentationMethod;
  smartSegmentationChannel: number;
  smartSegmentationModels: SmartSegmentationModel[];
  smartSegmentationModelId: string;
  smartSegmentationModelBusy: boolean;
  smartSegmentationBusy: boolean;
  smartSegmentationElapsedSeconds: number;
  smartSegmentationStartingModel: boolean;
  smartSegmentationMessage: string | null;
  smartSegmentationProgress: number | null;
  smartSegmentationError: string | null;
  rois: FreehandRoiAnnotation[];
  selectedRoiId: string | null;
  annotationFillMode: AnnotationFillMode;
  canCopyRoisToPanes: boolean;
  onSetAnnotationTool: (tool: ActiveAnnotationTool | null) => void;
  onSetSmartSegmentationMode: (mode: SmartSegmentationMode) => void;
  onSetSmartSegmentationMethod: (method: SmartSegmentationMethod) => void;
  onSetSmartSegmentationChannel: (channel: number) => void;
  onSetSmartSegmentationModel: (modelId: string) => void;
  onAddSmartSegmentationModel: () => void;
  onRemoveSmartSegmentationModel: () => void;
  onRetrySmartSegmentation: () => void;
  onSelectRoi: (id: string | null) => void;
  onDeleteRoi: (id: string) => void;
  onSetAnnotationFillMode: (mode: AnnotationFillMode) => void;
  onCopyRoisToPanes: () => void;
  onImportAnnotations: (file: File) => void;
  onExportAnnotations: () => void;
}) {
  const {
    image,
    annotationTool,
    smartSegmentationMode,
    smartSegmentationMethod,
    smartSegmentationChannel,
    smartSegmentationModels,
    smartSegmentationModelId,
    smartSegmentationModelBusy,
    smartSegmentationBusy,
    smartSegmentationElapsedSeconds,
    smartSegmentationStartingModel,
    smartSegmentationMessage,
    smartSegmentationProgress,
    smartSegmentationError,
    rois,
    selectedRoiId,
    annotationFillMode,
    canCopyRoisToPanes,
    onSetAnnotationTool,
    onSetSmartSegmentationMode,
    onSetSmartSegmentationMethod,
    onSetSmartSegmentationChannel,
    onSetSmartSegmentationModel,
    onAddSmartSegmentationModel,
    onRemoveSmartSegmentationModel,
    onRetrySmartSegmentation,
    onSelectRoi,
    onDeleteRoi,
    onSetAnnotationFillMode,
    onCopyRoisToPanes,
    onImportAnnotations,
    onExportAnnotations,
  } = props;
  const importInputRef = useRef<HTMLInputElement>(null);
  // Brief "Copied" confirmation after pushing annotations to the other panes.
  const [copiedToPanes, setCopiedToPanes] = useState(false);
  const copyToPanes = () => {
    onCopyRoisToPanes();
    setCopiedToPanes(true);
    window.setTimeout(() => setCopiedToPanes(false), 1500);
  };

  return (
    <div className="annotations-panel">
      <div className="annotations-header">
        <h3>Annotations</h3>
      </div>

      <div className="annotation-tools" role="group" aria-label="Annotation tool">
        {ANNOTATION_TOOLS.map(({ tool, label }) => (
          <button
            key={tool}
            type="button"
            className={`annotation-tool${annotationTool === tool ? ' active' : ''}`}
            onClick={() => onSetAnnotationTool(annotationTool === tool ? null : tool)}
          >
            {label}
          </button>
        ))}
      </div>

      {annotationTool === 'smart' && (
        <div className="smart-segmentation-controls">
          <label>
            Method
            <select
              value={smartSegmentationMethod}
              disabled={smartSegmentationBusy}
              onChange={(event) =>
                onSetSmartSegmentationMethod(
                  event.target.value as SmartSegmentationMethod,
                )
              }
            >
              <option value="click">Click one object</option>
              <option value="area">Draw area (all objects)</option>
            </select>
          </label>
          <label>
            Target
            <select
              value={smartSegmentationMode}
              disabled={smartSegmentationBusy}
              onChange={(event) =>
                onSetSmartSegmentationMode(
                  event.target.value as SmartSegmentationMode,
                )
              }
            >
              <option value="nucleus">Nucleus</option>
              <option value="cluster">Cluster</option>
            </select>
          </label>
          <label>
            Channel
            <select
              value={smartSegmentationChannel}
              disabled={smartSegmentationBusy}
              onChange={(event) =>
                onSetSmartSegmentationChannel(Number(event.target.value))
              }
            >
              {Array.from(
                { length: image.metadata?.Pixels?.SizeC ?? 1 },
                (_, channelIndex) => (
                  <option key={channelIndex} value={channelIndex}>
                    {image.metadata?.Pixels?.Channels?.[channelIndex]?.Name ??
                      `Channel ${channelIndex}`}
                  </option>
                ),
              )}
            </select>
          </label>
          <label>
            Model
            <select
              value={smartSegmentationModelId}
              disabled={smartSegmentationBusy || smartSegmentationModelBusy}
              onChange={(event) =>
                onSetSmartSegmentationModel(event.target.value)
              }
            >
              {smartSegmentationModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name} ({model.modelType.replace('_', '-').toUpperCase()})
                  {!model.available && model.source === 'download'
                    ? ' - downloads on first use'
                    : ''}
                  {!model.available && model.source === 'custom'
                    ? ' - missing'
                    : ''}
                </option>
              ))}
            </select>
          </label>
          <div className="smart-segmentation-model-actions">
            <button
              type="button"
              className="btn btn-compact"
              onClick={onAddSmartSegmentationModel}
              disabled={smartSegmentationBusy || smartSegmentationModelBusy}
            >
              {smartSegmentationModelBusy ? 'Inspecting...' : 'Add checkpoint...'}
            </button>
            {smartSegmentationModels.some(
              (model) =>
                model.id === smartSegmentationModelId &&
                model.source === 'custom',
            ) && (
              <button
                type="button"
                className="btn btn-compact"
                onClick={onRemoveSmartSegmentationModel}
                disabled={smartSegmentationBusy || smartSegmentationModelBusy}
              >
                Remove
              </button>
            )}
          </div>
          <div className="smart-segmentation-hint">
            {smartSegmentationMethod === 'area'
              ? 'Drag a rectangle up to 4096 x 4096 source pixels. Objects touching its edge are omitted.'
              : 'Click an object to create one editable outline.'}
          </div>
          <div className="smart-segmentation-hint">
            Checkpoints must be SAM or micro-sam ViT-B, ViT-L, or ViT-H files.
          </div>
          {smartSegmentationBusy && (
            <div
              className="smart-segmentation-status"
              role="status"
              aria-live="polite"
            >
              <span>
                {smartSegmentationMessage ?? 'Working...'}
                {smartSegmentationElapsedSeconds > 0 && (
                  <span aria-hidden="true">
                    {' '}({smartSegmentationElapsedSeconds}s)
                  </span>
                )}
              </span>
              {smartSegmentationStartingModel &&
                smartSegmentationElapsedSeconds >= 8 && (
                  <span className="smart-segmentation-sidebar-note">
                    The first run after installing or updating can be
                    considerably slower while the model initializes.
                  </span>
                )}
              {smartSegmentationProgress !== null && (
                <progress value={smartSegmentationProgress} max={1} />
              )}
            </div>
          )}
          {!smartSegmentationBusy && smartSegmentationMessage && (
            <div className="smart-segmentation-status">
              {smartSegmentationMessage}
            </div>
          )}
          {smartSegmentationError && (
            <div className="smart-segmentation-error">
              <span>{smartSegmentationError}</span>
              <button
                type="button"
                className="btn btn-compact"
                onClick={onRetrySmartSegmentation}
                disabled={smartSegmentationBusy}
              >
                Retry
              </button>
            </div>
          )}
        </div>
      )}

      {rois.length === 0
        ? <div className="annotations-empty">No annotations</div>
        : (
          <div className="roi-list">
            {rois.map((roi) => {
              const selectedRow = roi.id === selectedRoiId;
              return (
                <div
                  key={roi.id}
                  className={`roi-row${selectedRow ? " active" : ""}`}
                >
                  <button
                    type="button"
                    className="roi-select"
                    onClick={() => onSelectRoi(roi.id)}
                    title={roi.name}
                  >
                    <span
                      className="roi-swatch"
                      style={{
                        background: `rgb(${roi.color[0]}, ${roi.color[1]}, ${roi.color[2]})`,
                      }}
                    />
                    <span className="roi-name">{roi.name}</span>
                    {/* Quantification is effectively instant, so the
                        pending/running/done churn is just noise — only a failed
                        measurement is worth flagging in the list. */}
                    {roi.quantification.status === "error" && (
                      <span className="roi-status error">Error</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="btn-icon roi-delete"
                    onClick={() => onDeleteRoi(roi.id)}
                    title={`Delete ${roi.name}`}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        )}

      {rois.length > 0 && (
        <div
          className="segmentation-mode"
          role="radiogroup"
          aria-label="Annotation fill"
        >
          {(["outline", "filled"] as AnnotationFillMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={annotationFillMode === mode}
              className={`segmentation-mode-btn${
                annotationFillMode === mode ? " active" : ""
              }`}
              onClick={() => onSetAnnotationFillMode(mode)}
            >
              {mode === "outline" ? "Outline" : "Filled"}
            </button>
          ))}
        </div>
      )}

      {rois.length > 0 && canCopyRoisToPanes && (
        <button
          type="button"
          className="btn btn-compact annotations-copy-panes"
          onClick={copyToPanes}
          title="Copy these annotations onto every other open pane so the same regions can be quantified across treatments"
        >
          {copiedToPanes ? "Copied to other panes" : "Copy annotations to other panes"}
        </button>
      )}

      <button
        type="button"
        className="btn btn-compact annotations-import"
        onClick={() => importInputRef.current?.click()}
        title="Import QuPath-style annotation polygons from a GeoJSON file"
      >
        Import from GeoJSON
      </button>
      <input
        ref={importInputRef}
        className="file-input"
        type="file"
        accept=".geojson,.json"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) onImportAnnotations(file);
          event.target.value = "";
        }}
      />

      {rois.length > 0 && (
        <button
          type="button"
          className="btn btn-compact annotations-export"
          onClick={onExportAnnotations}
          title="Export every annotation in this pane as a single QuPath-style GeoJSON file"
        >
          Export as GeoJSON
        </button>
      )}
    </div>
  );
}

export function ControlsPanel(props: {
  image: LoadedImage;
  viewState: ViewerViewState | null;
  renderTime: number | null;
  colors: [number, number, number][];
  contrastLimits: [number, number][];
  channelsVisible: boolean[];
  activeCount: number;
  histograms: (ChannelHistogram | null)[];
  domainMaxOverride: number;
  downcastEnabled: boolean;
  grayscaleEnabled: boolean;
  invertEnabled: boolean;
  onToggleGrayscale: () => void;
  onToggleInvert: () => void;
  // dtype of the active (possibly downcast-wrapped) loader — the single source
  // of truth for the displayed cast type, so this can't drift from downcast.ts.
  castType: string;
  onExpandHistogram: (i: number) => void;
  onResetHistogram: (i: number) => void;
  annotationTool: ActiveAnnotationTool | null;
  rois: FreehandRoiAnnotation[];
  selectedRoiId: string | null;
  annotationFillMode: AnnotationFillMode;
  canCopyRoisToPanes: boolean;
  onSetAnnotationFillMode: (mode: AnnotationFillMode) => void;
  onCopyRoisToPanes: () => void;
  onImportAnnotations: (file: File) => void;
  onExportAnnotations: () => void;
  segmentation: LoadedSegmentation | null;
  segmentationVisible: boolean;
  segmentationMode: SegmentationMode;
  segmentationColorMode: SegmentationColorMode;
  segmentationSingleColor: [number, number, number];
  segmentationClassOverrides: Record<string, [number, number, number]>;
  segmentationClasses: SegmentationClass[];
  segmentationFillMode: SegmentationFillMode;
  segmentationOpacity: number;
  segmentationLoading: boolean;
  segmentationError: string | null;
  onToggleChannel: (i: number) => void;
  onSetChannelColor: (i: number, hex: string) => void;
  onSetChannelContrast: (i: number, min: number, max: number) => void;
  onSetAnnotationTool: (tool: ActiveAnnotationTool | null) => void;
  smartSegmentationMode: SmartSegmentationMode;
  smartSegmentationMethod: SmartSegmentationMethod;
  smartSegmentationChannel: number;
  smartSegmentationModels: SmartSegmentationModel[];
  smartSegmentationModelId: string;
  smartSegmentationModelBusy: boolean;
  smartSegmentationBusy: boolean;
  smartSegmentationElapsedSeconds: number;
  smartSegmentationStartingModel: boolean;
  smartSegmentationMessage: string | null;
  smartSegmentationProgress: number | null;
  smartSegmentationError: string | null;
  onSetSmartSegmentationMode: (mode: SmartSegmentationMode) => void;
  onSetSmartSegmentationMethod: (method: SmartSegmentationMethod) => void;
  onSetSmartSegmentationChannel: (channel: number) => void;
  onSetSmartSegmentationModel: (modelId: string) => void;
  onAddSmartSegmentationModel: () => void;
  onRemoveSmartSegmentationModel: () => void;
  onRetrySmartSegmentation: () => void;
  onSelectRoi: (id: string | null) => void;
  onDeleteRoi: (id: string) => void;
  onToggleSegmentation: () => void;
  onSetSegmentationMode: (mode: SegmentationMode) => void;
  onSetSegmentationColorMode: (mode: SegmentationColorMode) => void;
  onSetSegmentationSingleColor: (color: [number, number, number]) => void;
  onSetSegmentationClassOverride: (
    key: string,
    color: [number, number, number] | null,
  ) => void;
  onSetSegmentationFillMode: (mode: SegmentationFillMode) => void;
  onSetSegmentationOpacity: (opacity: number) => void;
  onClearSegmentation: () => void;
  onHide: () => void;
  onClose: () => void;
}) {
  const {
    image,
    viewState,
    renderTime,
    colors,
    contrastLimits,
    channelsVisible,
    activeCount,
    histograms,
    domainMaxOverride,
    downcastEnabled,
    grayscaleEnabled,
    invertEnabled,
    onToggleGrayscale,
    onToggleInvert,
    castType,
    onExpandHistogram,
    onResetHistogram,
    annotationTool,
    smartSegmentationMode,
    smartSegmentationMethod,
    smartSegmentationChannel,
    smartSegmentationModels,
    smartSegmentationModelId,
    smartSegmentationModelBusy,
    smartSegmentationBusy,
    smartSegmentationElapsedSeconds,
    smartSegmentationStartingModel,
    smartSegmentationMessage,
    smartSegmentationProgress,
    smartSegmentationError,
    rois,
    selectedRoiId,
    annotationFillMode,
    canCopyRoisToPanes,
    onSetAnnotationFillMode,
    onCopyRoisToPanes,
    onImportAnnotations,
    onExportAnnotations,
    segmentation,
    segmentationVisible,
    segmentationMode,
    segmentationColorMode,
    segmentationSingleColor,
    segmentationClassOverrides,
    segmentationClasses,
    segmentationFillMode,
    segmentationOpacity,
    segmentationLoading,
    segmentationError,
    onToggleChannel,
    onSetChannelColor,
    onSetChannelContrast,
    onSetAnnotationTool,
    onSetSmartSegmentationMode,
    onSetSmartSegmentationMethod,
    onSetSmartSegmentationChannel,
    onSetSmartSegmentationModel,
    onAddSmartSegmentationModel,
    onRemoveSmartSegmentationModel,
    onRetrySmartSegmentation,
    onSelectRoi,
    onDeleteRoi,
    onToggleSegmentation,
    onSetSegmentationMode,
    onSetSegmentationColorMode,
    onSetSegmentationSingleColor,
    onSetSegmentationClassOverride,
    onSetSegmentationFillMode,
    onSetSegmentationOpacity,
    onClearSegmentation,
    onHide,
    onClose,
  } = props;
  const sourceType = image.metadata?.Pixels?.Type ?? "uint16";
  const domainMax = domainMaxOverride ?? getDomainMax(sourceType);
  const heap = useHeapSample();

  return (
    <div className="controls">
      <button
        className="controls-close-image"
        onClick={onClose}
        title="Close image"
      >
        ×
      </button>
      <button
        className="controls-toggle controls-toggle-inside"
        onClick={onHide}
        title="Hide controls"
      >
        {">"}
      </button>

      <div className="timing">
        <div>
          Load: <span>{image.loadTime.toFixed(0)} ms</span>
        </div>
        {renderTime !== null && (
          <div>
            First render: <span>{renderTime.toFixed(0)} ms</span>
          </div>
        )}
        {heap && (
          <div>
            Heap: <span>{heap.used} MB</span> / {heap.total} MB
          </div>
        )}
      </div>

      {image.metadata && (
        <>
          <div style={{ marginBottom: 0, color: "#aaa", fontSize: "0.75rem" }}>
            {image.metadata.Pixels?.SizeX} x {image.metadata.Pixels?.SizeY} |
            {" "}
            {image.metadata.Pixels?.SizeC} channels
          </div>

          <div style={{ marginBottom: 10, color: "#aaa", fontSize: "0.75rem" }}>
            Type:{" "}
            <span style={{ color: "#eee" }}>
              {(downcastEnabled ? castType : image.metadata.Pixels?.Type)
                ?.toLowerCase()}
            </span>
            {downcastEnabled
              ? ` (downcasted from ${image.metadata.Pixels?.Type?.toLowerCase()})`
              : ""}
          </div>
        </>
      )}

      <div
        style={{
          marginBottom: 12,
          paddingBottom: 10,
          borderBottom: "1px solid #333",
          color: "#aaa",
          fontSize: "0.75rem",
          fontVariantNumeric: "tabular-nums",
        }}
      >
        {(() => {
          const levels = image.loader.length;
          const zoom = viewState?.zoom ?? 0;
          const scale = Math.pow(2, zoom);
          const level = Math.min(levels - 1, Math.max(0, Math.round(-zoom)));
          const baseLevel = image.loader[0] as LoaderLevelMeta | undefined;
          const currentLevel = image.loader[level] as LoaderLevelMeta | undefined;
          const baseW = baseLevel?.shape
            ?.[baseLevel.labels?.indexOf("x") ?? -1] ??
            image.metadata?.Pixels?.SizeX;
          const lvlW = currentLevel?.shape
            ?.[currentLevel.labels?.indexOf("x") ?? -1] ??
            baseW;
          return (
            <>
              <div>
                Zoom: <span style={{ color: "#eee" }}>{zoom.toFixed(2)}</span>
                {" "}
                ({scale >= 1
                  ? `${scale.toFixed(2)}x`
                  : `1/${(1 / scale).toFixed(1)}x`})
              </div>
              <div>
                Pyramid level:{" "}
                <span style={{ color: "#eee" }}>{level} / {levels - 1}</span>
                {" "}
                ({lvlW} px wide)
              </div>
              {viewState?.target && (
                <div>
                  Center:{" "}
                  <span style={{ color: "#eee" }}>
                    {viewState.target[0].toFixed(0)},{" "}
                    {viewState.target[1].toFixed(0)}
                  </span>
                </div>
              )}
            </>
          );
        })()}
      </div>

      <div className="display-filters">
        <button
          type="button"
          className={`btn btn-compact display-filter${
            grayscaleEnabled ? " active" : ""
          }`}
          aria-pressed={grayscaleEnabled}
          onClick={onToggleGrayscale}
          title="Render all channels as grayscale. View only — does not affect histograms or quantification."
        >
          Grayscale
        </button>
        <button
          type="button"
          className={`btn btn-compact display-filter${
            invertEnabled ? " active" : ""
          }`}
          aria-pressed={invertEnabled}
          onClick={onToggleInvert}
          title="Invert displayed intensities to switch the background from dark to light. View only — does not affect histograms or quantification."
        >
          Invert background
        </button>
      </div>

      <AnnotationsPanel
        image={image}
        annotationTool={annotationTool}
        smartSegmentationMode={smartSegmentationMode}
        smartSegmentationMethod={smartSegmentationMethod}
        smartSegmentationChannel={smartSegmentationChannel}
        smartSegmentationModels={smartSegmentationModels}
        smartSegmentationModelId={smartSegmentationModelId}
        smartSegmentationModelBusy={smartSegmentationModelBusy}
        smartSegmentationBusy={smartSegmentationBusy}
        smartSegmentationElapsedSeconds={smartSegmentationElapsedSeconds}
        smartSegmentationStartingModel={smartSegmentationStartingModel}
        smartSegmentationMessage={smartSegmentationMessage}
        smartSegmentationProgress={smartSegmentationProgress}
        smartSegmentationError={smartSegmentationError}
        rois={rois}
        selectedRoiId={selectedRoiId}
        annotationFillMode={annotationFillMode}
        canCopyRoisToPanes={canCopyRoisToPanes}
        onSetAnnotationTool={onSetAnnotationTool}
        onSetSmartSegmentationMode={onSetSmartSegmentationMode}
        onSetSmartSegmentationMethod={onSetSmartSegmentationMethod}
        onSetSmartSegmentationChannel={onSetSmartSegmentationChannel}
        onSetSmartSegmentationModel={onSetSmartSegmentationModel}
        onAddSmartSegmentationModel={onAddSmartSegmentationModel}
        onRemoveSmartSegmentationModel={onRemoveSmartSegmentationModel}
        onRetrySmartSegmentation={onRetrySmartSegmentation}
        onSelectRoi={onSelectRoi}
        onDeleteRoi={onDeleteRoi}
        onSetAnnotationFillMode={onSetAnnotationFillMode}
        onCopyRoisToPanes={onCopyRoisToPanes}
        onImportAnnotations={onImportAnnotations}
        onExportAnnotations={onExportAnnotations}
      />

      {(segmentation || segmentationLoading || segmentationError) && (
        <div className="segmentation-panel">
          <div className="segmentation-header">
            <h3>Segmentation</h3>
            {segmentation && (
              <label className="segmentation-toggle">
                <input
                  type="checkbox"
                  checked={segmentationVisible}
                  onChange={onToggleSegmentation}
                />
                Show
              </label>
            )}
          </div>
          {segmentation
            ? (
              <>
                <div
                  className="segmentation-meta"
                  title={segmentation.fileName}
                >
                  <strong>{segmentation.fileName}</strong>
                  <span>
                    {segmentation.featureCount.toLocaleString()} features
                    {segmentation.nucleusCount > 0 && (
                      <>
                        {" "}
                        | {segmentation.nucleusCount.toLocaleString()}{" "}
                        with nuclei
                      </>
                    )} | Load: {segmentation.loadTime.toFixed(0)} ms
                  </span>
                </div>
                {segmentation.nucleusCount > 0 && (
                  <div
                    className="segmentation-mode"
                    role="radiogroup"
                    aria-label="Segmentation outlines"
                  >
                    {(["cell", "nucleus", "both"] as SegmentationMode[]).map((
                      mode,
                    ) => (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={segmentationMode === mode}
                        className={`segmentation-mode-btn${
                          segmentationMode === mode ? " active" : ""
                        }`}
                        onClick={() => onSetSegmentationMode(mode)}
                        disabled={!segmentationVisible}
                      >
                        {mode === "cell"
                          ? "Cell"
                          : mode === "nucleus"
                          ? "Nuclei"
                          : "Both"}
                      </button>
                    ))}
                  </div>
                )}
                <div
                  className="segmentation-mode"
                  role="radiogroup"
                  aria-label="Segmentation color mode"
                >
                  {(["single", "class", "unique"] as SegmentationColorMode[])
                    .map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={segmentationColorMode === mode}
                        className={`segmentation-mode-btn${
                          segmentationColorMode === mode ? " active" : ""
                        }`}
                        onClick={() => onSetSegmentationColorMode(mode)}
                        disabled={!segmentationVisible}
                      >
                        {mode === "single"
                          ? "Single"
                          : mode === "class"
                          ? "Class"
                          : "Unique"}
                      </button>
                    ))}
                </div>

                {segmentationColorMode === "single" && (
                  <div className="segmentation-color-row">
                    <label
                      className="color-swatch"
                      style={{
                        background: `rgb(${segmentationSingleColor[0]}, ${
                          segmentationSingleColor[1]
                        }, ${segmentationSingleColor[2]})`,
                      }}
                    >
                      <input
                        type="color"
                        value={rgbToHex(segmentationSingleColor)}
                        disabled={!segmentationVisible}
                        onChange={(e) =>
                          onSetSegmentationSingleColor(
                            hexToRgb(e.target.value),
                          )}
                        aria-label="Single outline color"
                      />
                    </label>
                    <span>All outlines</span>
                  </div>
                )}

                {segmentationColorMode === "class" &&
                  segmentationClasses.length > 0 && (
                  <SegmentationClassList
                    classes={segmentationClasses}
                    overrides={segmentationClassOverrides}
                    disabled={!segmentationVisible}
                    onSet={onSetSegmentationClassOverride}
                  />
                )}

                <div
                  className="segmentation-mode"
                  role="radiogroup"
                  aria-label="Segmentation fill"
                >
                  {(["outline", "filled"] as SegmentationFillMode[]).map((
                    mode,
                  ) => (
                    <button
                      key={mode}
                      type="button"
                      role="radio"
                      aria-checked={segmentationFillMode === mode}
                      className={`segmentation-mode-btn${
                        segmentationFillMode === mode ? " active" : ""
                      }`}
                      onClick={() => onSetSegmentationFillMode(mode)}
                      disabled={!segmentationVisible}
                    >
                      {mode === "outline" ? "Outline" : "Filled"}
                    </button>
                  ))}
                </div>

                <div className="segmentation-opacity">
                  <label>
                    Opacity
                    <span>{Math.round(segmentationOpacity * 100)}%</span>
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={segmentationOpacity}
                    disabled={!segmentationVisible}
                    onChange={(e) =>
                      onSetSegmentationOpacity(Number(e.target.value))}
                  />
                </div>
                <div className="segmentation-actions">
                  <button
                    className="btn btn-compact"
                    onClick={onClearSegmentation}
                  >
                    Clear
                  </button>
                </div>
              </>
            )
            : null}
          {segmentationLoading && (
            <div className="loading">Loading segmentation...</div>
          )}
          {segmentationError && (
            <div className="error">{segmentationError}</div>
          )}
        </div>
      )}

      <ChannelsList
        image={image}
        colors={colors}
        contrastLimits={contrastLimits}
        channelsVisible={channelsVisible}
        activeCount={activeCount}
        singleChannelMode={grayscaleEnabled}
        domainMax={domainMax}
        histograms={histograms}
        onToggleChannel={onToggleChannel}
        onSetChannelColor={onSetChannelColor}
        onSetChannelContrast={onSetChannelContrast}
        onExpandHistogram={onExpandHistogram}
        onResetHistogram={onResetHistogram}
      />
    </div>
  );
}
