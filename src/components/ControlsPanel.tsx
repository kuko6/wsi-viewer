import { memo, useEffect, useRef, useState } from "react";
import { MAX_VIV_CHANNELS } from "../constants";
import type {
  FreehandRoiAnnotation,
  LoadedImage,
  LoadedSegmentation,
  SegmentationClass,
  SegmentationColorMode,
  SegmentationFillMode,
  SegmentationMode,
} from "../types";
import { hexToRgb, rgbToHex } from "../lib/color";
import { getDomainMax } from "../lib/contrast";
import type { ChannelHistogram } from "../lib/histogram";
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
          ({activeCount}/{MAX_VIV_CHANNELS} active)
        </span>
      </h3>
      {colors.map((color, i) => {
        const name = image.metadata?.Pixels?.Channels?.[i]?.Name ??
          `Channel ${i}`;
        const visible = channelsVisible[i] ?? false;
        const atCap = !visible && activeCount >= MAX_VIV_CHANNELS;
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
                  type="checkbox"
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

function formatMetric(value: number, maximumFractionDigits = 1): string {
  if (!Number.isFinite(value)) return "n/a";
  return value.toLocaleString(undefined, {
    maximumFractionDigits,
  });
}

function formatPixelValue(value: number): string {
  if (!Number.isFinite(value)) return "n/a";
  if (Number.isInteger(value)) return value.toLocaleString();
  const abs = Math.abs(value);
  const maximumFractionDigits = abs >= 100 ? 2 : 4;
  return value.toLocaleString(undefined, { maximumFractionDigits });
}

function roiStatusLabel(roi: FreehandRoiAnnotation): string {
  switch (roi.quantification.status) {
    case "pending":
      return "Pending";
    case "running":
      return "Running";
    case "complete":
      return "Done";
    case "error":
      return "Error";
  }
}

function AnnotationsPanel(props: {
  freehandMode: boolean;
  rois: FreehandRoiAnnotation[];
  selectedRoiId: string | null;
  canCopyRoisToPanes: boolean;
  onSetFreehandMode: (active: boolean) => void;
  onSelectRoi: (id: string | null) => void;
  onDeleteRoi: (id: string) => void;
  onCopyRoisToPanes: () => void;
  onCopyRoiHistogram: (
    id: string,
    channelIndex: number,
    onProgress?: (frac: number) => void,
    signal?: AbortSignal,
  ) => Promise<void>;
  onExpandRoiHistogram: (id: string, channelIndex: number) => void;
}) {
  const {
    freehandMode,
    rois,
    selectedRoiId,
    canCopyRoisToPanes,
    onSetFreehandMode,
    onSelectRoi,
    onDeleteRoi,
    onCopyRoisToPanes,
    onCopyRoiHistogram,
    onExpandRoiHistogram,
  } = props;
  // Brief "Copied" confirmation after pushing ROIs to the other panes.
  const [copiedToPanes, setCopiedToPanes] = useState(false);
  const copyToPanes = () => {
    onCopyRoisToPanes();
    setCopiedToPanes(true);
    window.setTimeout(() => setCopiedToPanes(false), 1500);
  };
  const selected = rois.find((roi) => roi.id === selectedRoiId) ?? null;
  const quantification = selected?.quantification ?? null;
  const [copyingRoiId, setCopyingRoiId] = useState<string | null>(null);
  const [copyProgress, setCopyProgress] = useState<number | null>(null);
  const [copiedRoiId, setCopiedRoiId] = useState<string | null>(null);
  const copyAbortRef = useRef<AbortController | null>(null);

  const copyRoiChannel = async (channelIndex: number) => {
    if (!selected || copyingRoiId) return;
    const controller = new AbortController();
    copyAbortRef.current = controller;
    const copyKey = `${selected.id}:${channelIndex}`;
    setCopyingRoiId(copyKey);
    setCopyProgress(0);
    setCopiedRoiId(null);
    try {
      await onCopyRoiHistogram(
        selected.id,
        channelIndex,
        (frac) => setCopyProgress(frac),
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setCopiedRoiId(copyKey);
      window.setTimeout(() => setCopiedRoiId(null), 1500);
    } catch (e) {
      if (!controller.signal.aborted) {
        console.warn("ROI histogram copy failed:", e);
      }
    } finally {
      copyAbortRef.current = null;
      setCopyingRoiId(null);
      setCopyProgress(null);
    }
  };

  useEffect(() => {
    return () => {
      copyAbortRef.current?.abort();
      copyAbortRef.current = null;
    };
  }, [selectedRoiId]);

  return (
    <div className="annotations-panel">
      <div className="annotations-header">
        <h3>Annotations</h3>
        <label className="annotations-toggle">
          <input
            type="checkbox"
            checked={freehandMode}
            onChange={(e) => onSetFreehandMode(e.target.checked)}
          />
          Freehand
        </label>
      </div>

      {rois.length === 0
        ? <div className="annotations-empty">No ROIs</div>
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
                    <span className={`roi-status ${roi.quantification.status}`}>
                      {roiStatusLabel(roi)}
                    </span>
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

      {rois.length > 0 && canCopyRoisToPanes && (
        <button
          type="button"
          className="btn btn-compact annotations-copy-panes"
          onClick={copyToPanes}
          title="Copy these ROIs onto every other open pane so the same regions can be quantified across treatments"
        >
          {copiedToPanes ? "Copied to other panes" : "Copy ROIs to other panes"}
        </button>
      )}

      {selected && quantification && (
        <div className="roi-details">
          <div className="roi-details-title">{selected.name}</div>
          {quantification.status === "running" && (
            <div className="annotations-empty">Quantifying...</div>
          )}
          {quantification.status === "pending" && (
            <div className="annotations-empty">Waiting to quantify</div>
          )}
          {quantification.status === "error" && (
            <div className="error">{quantification.error}</div>
          )}
          {quantification.status === "complete" && (
            <>
              <div className="roi-stats-grid">
                <span>Area</span>
                <strong>{formatMetric(quantification.geometry.area)} px²</strong>
                <span>Perimeter</span>
                <strong>
                  {formatMetric(quantification.geometry.perimeter)} px
                </strong>
                <span>Bounding box</span>
                <strong>
                  {formatMetric(quantification.geometry.bbox.minX)},{" "}
                  {formatMetric(quantification.geometry.bbox.minY)} /{" "}
                  {formatMetric(quantification.geometry.bbox.width)} ×{" "}
                  {formatMetric(quantification.geometry.bbox.height)}
                </strong>
                <span>Vertices</span>
                <strong>
                  {quantification.geometry.vertexCount.toLocaleString()}
                </strong>
                <span>Pixels</span>
                <strong>
                  {quantification.geometry.pixelCount.toLocaleString()}
                </strong>
              </div>

              {quantification.channels.length === 0
                ? <div className="annotations-empty">No visible channels</div>
                : (
                  <>
                    <div className="roi-channel-actions">
                      {quantification.channels.map((channel) => {
                        const actionKey = `${selected.id}:${channel.channelIndex}`;
                        return (
                          <div
                            key={channel.channelIndex}
                            className="roi-channel-action-row"
                          >
                            <span title={channel.channelName}>
                              {channel.channelName}
                            </span>
                            <button
                              type="button"
                              className="btn btn-compact"
                              disabled={copyingRoiId !== null}
                              onClick={() => copyRoiChannel(channel.channelIndex)}
                            >
                              {copyingRoiId === actionKey && copyProgress !== null
                                ? `${Math.round(copyProgress * 100)}%`
                                : copiedRoiId === actionKey
                                ? "Copied"
                                : "Copy"}
                            </button>
                            <button
                              type="button"
                              className="btn btn-compact"
                              onClick={() =>
                                onExpandRoiHistogram(
                                  selected.id,
                                  channel.channelIndex,
                                )}
                            >
                              Expand
                            </button>
                          </div>
                        );
                      })}
                    </div>
                    <div className="roi-channel-stats">
                      <div className="roi-channel-header">
                        <span>Channel</span>
                        <span>Min</span>
                        <span>Max</span>
                        <span>Mean</span>
                        <span>Median</span>
                      </div>
                      {quantification.channels.map((channel) => (
                        <div
                          key={channel.channelIndex}
                          className="roi-channel-row"
                        >
                          <span title={channel.channelName}>
                            {channel.channelName}
                          </span>
                          <span>{formatPixelValue(channel.min)}</span>
                          <span>{formatPixelValue(channel.max)}</span>
                          <span>{formatPixelValue(channel.mean)}</span>
                          <span>{formatPixelValue(channel.median)}</span>
                        </div>
                      ))}
                    </div>
                  </>
                )}
            </>
          )}
        </div>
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
  // dtype of the active (possibly downcast-wrapped) loader — the single source
  // of truth for the displayed cast type, so this can't drift from downcast.ts.
  castType: string;
  onExpandHistogram: (i: number) => void;
  onResetHistogram: (i: number) => void;
  freehandMode: boolean;
  rois: FreehandRoiAnnotation[];
  selectedRoiId: string | null;
  canCopyRoisToPanes: boolean;
  onCopyRoisToPanes: () => void;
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
  onSetFreehandMode: (active: boolean) => void;
  onSelectRoi: (id: string | null) => void;
  onDeleteRoi: (id: string) => void;
  onCopyRoiHistogram: (
    id: string,
    channelIndex: number,
    onProgress?: (frac: number) => void,
    signal?: AbortSignal,
  ) => Promise<void>;
  onExpandRoiHistogram: (id: string, channelIndex: number) => void;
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
    castType,
    onExpandHistogram,
    onResetHistogram,
    freehandMode,
    rois,
    selectedRoiId,
    canCopyRoisToPanes,
    onCopyRoisToPanes,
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
    onSetFreehandMode,
    onSelectRoi,
    onDeleteRoi,
    onCopyRoiHistogram,
    onExpandRoiHistogram,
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

      <AnnotationsPanel
        freehandMode={freehandMode}
        rois={rois}
        selectedRoiId={selectedRoiId}
        canCopyRoisToPanes={canCopyRoisToPanes}
        onSetFreehandMode={onSetFreehandMode}
        onSelectRoi={onSelectRoi}
        onDeleteRoi={onDeleteRoi}
        onCopyRoisToPanes={onCopyRoisToPanes}
        onCopyRoiHistogram={onCopyRoiHistogram}
        onExpandRoiHistogram={onExpandRoiHistogram}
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
