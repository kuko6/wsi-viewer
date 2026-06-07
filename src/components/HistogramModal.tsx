import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChannelHistogram } from "../lib/histogram";
import { histogramToCsv } from "../lib/histogram";

type Props = {
  channelIndex: number;
  channelName: string;
  histogram: ChannelHistogram | null;
  color: [number, number, number];
  contrastMin: number;
  contrastMax: number;
  domainMax: number;
  // Round drag results to integers for integer-typed images (uint8/uint16);
  // float images get fractional values.
  integerValues?: boolean;
  showContrastWindow?: boolean;
  onChangeContrast?: (min: number, max: number) => void;
  onReset?: () => void;
  // Custom Copy CSV implementation supplied by Pane — walks every tile of
  // level 0 to build the histogram, so the clipboard CSV reflects the full
  // image rather than the preview-resolution sampling. Reports progress
  // through the callback; honors the abort signal for cancel.
  onCopyCsv?: (
    onProgress: (frac: number) => void,
    signal: AbortSignal,
  ) => Promise<void>;
  onClose: () => void;
};

const PAD_LEFT = 48;
const PAD_RIGHT = 12;
const PAD_TOP = 14;
const PAD_BOTTOM = 30;
// How close (in CSS px) the cursor needs to be to a marker to grab it.
const MARKER_HIT_PX = 6;
// Free-window defaults. Once the user resizes/repositions, the state holds
// whatever they chose; these are just first-open values.
const DEFAULT_WIDTH = 580;
const DEFAULT_HEIGHT = 500;
const MIN_WIDTH = 380;
const MIN_HEIGHT = 430;

// Tick rounding helper — picks a "nice" step for the x-axis so labels land on
// round numbers regardless of domain.
function niceStep(span: number, targetTicks = 6): number {
  if (span <= 0) return 1;
  const raw = span / targetTicks;
  const exp = Math.floor(Math.log10(raw));
  const base = Math.pow(10, exp);
  const f = raw / base;
  const nice = f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10;
  return nice * base;
}

export function HistogramModal(props: Props) {
  const {
    channelIndex,
    channelName,
    histogram,
    color,
    contrastMin,
    contrastMax,
    domainMax,
    integerValues = true,
    showContrastWindow = true,
    onChangeContrast,
    onReset,
    onCopyCsv,
    onClose,
  } = props;
  const [logScale, setLogScale] = useState(false);
  const [copied, setCopied] = useState(false);
  // null when idle, otherwise [0, 1] progress through the full-res scan.
  const [copyProgress, setCopyProgress] = useState<number | null>(null);
  const copyAbortRef = useRef<AbortController | null>(null);
  const [hoverMarker, setHoverMarker] = useState<"min" | "max" | null>(null);
  // Free-window state. Default position is roughly centered on screen at
  // first open; after that the user's drags/resizes drive it.
  const [pos, setPos] = useState(() => ({
    x: Math.max(16, Math.floor((window.innerWidth - DEFAULT_WIDTH) / 2)),
    y: Math.max(16, Math.floor((window.innerHeight - DEFAULT_HEIGHT) / 3)),
  }));
  const [size, setSize] = useState({
    width: DEFAULT_WIDTH,
    height: DEFAULT_HEIGHT,
  });
  // Measured canvas-wrap dimensions, refreshed via ResizeObserver so the
  // canvas redraws whenever the window is resized (or its flex container
  // recomputes after a size change).
  const [canvasDims, setCanvasDims] = useState({ width: 0, height: 0 });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  // Active drag — null when idle. Held in a ref so the document-level
  // mousemove handler reads the freshest target without re-binding listeners.
  const dragRef = useRef<
    {
      marker: "min" | "max";
      plotX: number;
      plotW: number;
    } | null
  >(null);

  // Latest contrast snapshot for the drag handler — avoids stale closures
  // when the user grabs one marker (e.g. max) and we need to honor the other
  // (min) without it sliding because contrast props changed mid-drag.
  const contrastRef = useRef({ min: contrastMin, max: contrastMax });
  useEffect(() => {
    contrastRef.current = { min: contrastMin, max: contrastMax };
  }, [contrastMin, contrastMax]);

  // Window-level drag/resize state. Kept in a ref so the document
  // mousemove/up listeners read the freshest values without rebinding.
  const windowDragRef = useRef<
    | {
      kind: "move";
      startX: number;
      startY: number;
      startPosX: number;
      startPosY: number;
    }
    | {
      kind: "resize";
      startX: number;
      startY: number;
      startW: number;
      startH: number;
    }
    | null
  >(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setCanvasDims((prev) =>
        prev.width === width && prev.height === height
          ? prev
          : { width, height }
      );
    });
    ro.observe(wrap);
    return () => ro.disconnect();
  }, []);

  // Document-level mouse handlers drive the window move/resize while a drag
  // is active. Idle when windowDragRef is null, so binding once is fine.
  useEffect(() => {
    const onMove = (ev: MouseEvent) => {
      const d = windowDragRef.current;
      if (!d) return;
      const dx = ev.clientX - d.startX;
      const dy = ev.clientY - d.startY;
      if (d.kind === "move") {
        // Clamp so the user can't drag the window completely off-screen and
        // strand it — leave at least 60px of header visible.
        const maxX = window.innerWidth - 60;
        const maxY = window.innerHeight - 24;
        setPos({
          x: Math.min(maxX, Math.max(-(size.width - 60), d.startPosX + dx)),
          y: Math.min(maxY, Math.max(0, d.startPosY + dy)),
        });
      } else {
        setSize({
          width: Math.max(MIN_WIDTH, d.startW + dx),
          height: Math.max(MIN_HEIGHT, d.startH + dy),
        });
      }
    };
    const onUp = () => {
      if (windowDragRef.current) windowDragRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [size.width]);

  const onHeaderMouseDown = (e: React.MouseEvent) => {
    // Ignore clicks on interactive header children (the close button).
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    windowDragRef.current = {
      kind: "move",
      startX: e.clientX,
      startY: e.clientY,
      startPosX: pos.x,
      startPosY: pos.y,
    };
  };

  const onResizeHandleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    windowDragRef.current = {
      kind: "resize",
      startX: e.clientX,
      startY: e.clientY,
      startW: size.width,
      startH: size.height,
    };
  };

  // ESC closes the modal — matches the segmentation inspector's affordance.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const stats = useMemo(() => {
    if (!histogram || histogram.total === 0) return null;
    const bins = histogram.bins;
    const total = histogram.total;
    const width = histogram.binWidth;
    let sum = 0;
    let weighted = 0;
    let maxBin = 0;
    let maxBinIdx = 0;
    for (let i = 0; i < bins.length; i++) {
      sum += bins[i];
      weighted += bins[i] * (i + 0.5) * width;
      if (bins[i] > maxBin) {
        maxBin = bins[i];
        maxBinIdx = i;
      }
    }
    const mean = weighted / sum;
    const mode = (maxBinIdx + 0.5) * width;
    return { total, mean, mode };
  }, [histogram]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const cssW = canvasDims.width || wrap.clientWidth;
    const cssH = canvasDims.height || wrap.clientHeight;
    if (cssW <= 0 || cssH <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    ctx.fillStyle = "#0d0d0d";
    ctx.fillRect(0, 0, cssW, cssH);

    if (!histogram || histogram.total === 0) {
      ctx.fillStyle = "#888";
      ctx.font = "12px system-ui, sans-serif";
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      ctx.fillText("(no data for this channel)", cssW / 2, cssH / 2);
      return;
    }

    const plotX = PAD_LEFT;
    const plotY = PAD_TOP;
    const plotW = cssW - PAD_LEFT - PAD_RIGHT;
    const plotH = cssH - PAD_TOP - PAD_BOTTOM;

    const bins = histogram.bins;
    const binCount = histogram.binCount;
    let maxVal = 0;
    for (let i = 0; i < binCount; i++) {
      if (bins[i] > maxVal) maxVal = bins[i];
    }
    if (maxVal === 0) return;

    const transform = logScale
      ? (v: number) => Math.log10(v + 1) / Math.log10(maxVal + 1)
      : (v: number) => v / maxVal;

    // Plot frame
    ctx.strokeStyle = "#333";
    ctx.lineWidth = 1;
    ctx.strokeRect(plotX + 0.5, plotY + 0.5, plotW, plotH);

    // Y-axis ticks (5 evenly spaced). Labels are bin-count values, log or
    // linear depending on toggle.
    ctx.fillStyle = "#888";
    ctx.font = "10px system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const yTicks = 4;
    for (let t = 0; t <= yTicks; t++) {
      const frac = t / yTicks;
      const y = plotY + plotH - frac * plotH;
      ctx.strokeStyle = "#1d1d1d";
      ctx.beginPath();
      ctx.moveTo(plotX, y + 0.5);
      ctx.lineTo(plotX + plotW, y + 0.5);
      ctx.stroke();
      const labelVal = logScale
        ? Math.round(Math.pow(10, frac * Math.log10(maxVal + 1)) - 1)
        : Math.round(frac * maxVal);
      ctx.fillStyle = "#888";
      ctx.fillText(labelVal.toLocaleString(), plotX - 4, y);
    }

    // X-axis ticks. Anchor to the bin range, not the contrast window.
    const step = niceStep(domainMax);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (let v = 0; v <= domainMax + 1e-6; v += step) {
      const t = v / domainMax;
      const x = plotX + t * plotW;
      ctx.strokeStyle = "#1d1d1d";
      ctx.beginPath();
      ctx.moveTo(x + 0.5, plotY);
      ctx.lineTo(x + 0.5, plotY + plotH);
      ctx.stroke();
      ctx.fillStyle = "#888";
      const label = Number.isInteger(step) ? v.toString() : v.toFixed(2);
      ctx.fillText(label, x, plotY + plotH + 4);
    }

    // Bars
    const [r, g, bcol] = color;
    ctx.fillStyle = `rgba(${r}, ${g}, ${bcol}, 0.9)`;
    const barW = plotW / binCount;
    for (let i = 0; i < binCount; i++) {
      const v = bins[i];
      if (v === 0) continue;
      const h = transform(v) * plotH;
      const x = plotX + i * barW;
      ctx.fillRect(x, plotY + plotH - h, Math.max(1, barW), h);
    }

    if (showContrastWindow) {
      const xForValue = (val: number) => {
        const t = Math.max(0, Math.min(1, val / domainMax));
        return plotX + t * plotW;
      };
      const minX = xForValue(contrastMin);
      const maxX = xForValue(contrastMax);
      ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
      if (minX > plotX) ctx.fillRect(plotX, plotY, minX - plotX, plotH);
      if (maxX < plotX + plotW) {
        ctx.fillRect(maxX, plotY, plotX + plotW - maxX, plotH);
      }
      ctx.strokeStyle = "#f8d44b";
      // Thicken the hovered/dragged marker so the user sees which one they'll
      // grab. Drawn as two passes so the unhovered line stays a hair thinner.
      ctx.lineWidth = hoverMarker === "min" ? 2.5 : 1.5;
      ctx.beginPath();
      ctx.moveTo(Math.round(minX) + 0.5, plotY);
      ctx.lineTo(Math.round(minX) + 0.5, plotY + plotH);
      ctx.stroke();
      ctx.lineWidth = hoverMarker === "max" ? 2.5 : 1.5;
      ctx.beginPath();
      ctx.moveTo(Math.round(maxX) + 0.5, plotY);
      ctx.lineTo(Math.round(maxX) + 0.5, plotY + plotH);
      ctx.stroke();
    }
  }, [
    histogram,
    color,
    contrastMin,
    contrastMax,
    domainMax,
    logScale,
    hoverMarker,
    showContrastWindow,
    canvasDims.width,
    canvasDims.height,
  ]);

  // Translate a canvas-local px coordinate to a value in the histogram domain,
  // clamped to [0, domainMax] and (optionally) rounded to integers.
  const pxToValue = useCallback((px: number, plotX: number, plotW: number) => {
    const t = (px - plotX) / plotW;
    const clamped = Math.max(0, Math.min(1, t));
    const raw = clamped * domainMax;
    return integerValues ? Math.round(raw) : raw;
  }, [domainMax, integerValues]);

  const valueToPx = (v: number, plotX: number, plotW: number) => {
    const t = Math.max(0, Math.min(1, v / domainMax));
    return plotX + t * plotW;
  };

  // Geometry the mouse handlers need is computed from the canvas's current
  // measured width. Returns null when the canvas hasn't been measured yet.
  const getPlotGeom = () => {
    const cssW = canvasDims.width || wrapRef.current?.clientWidth || 0;
    if (cssW <= 0) return null;
    return { plotX: PAD_LEFT, plotW: cssW - PAD_LEFT - PAD_RIGHT };
  };

  const hitMarker = (
    px: number,
    plotX: number,
    plotW: number,
  ): "min" | "max" | null => {
    const minPx = valueToPx(contrastRef.current.min, plotX, plotW);
    const maxPx = valueToPx(contrastRef.current.max, plotX, plotW);
    const dMin = Math.abs(px - minPx);
    const dMax = Math.abs(px - maxPx);
    if (dMin <= MARKER_HIT_PX && dMin <= dMax) return "min";
    if (dMax <= MARKER_HIT_PX) return "max";
    return null;
  };

  const onCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!onChangeContrast || dragRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const geom = getPlotGeom();
    if (!geom) return;
    setHoverMarker(hitMarker(px, geom.plotX, geom.plotW));
  };

  const onCanvasMouseLeave = () => {
    if (!dragRef.current) setHoverMarker(null);
  };

  // Document-level listeners during a drag so the cursor can leave the
  // canvas without dropping the gesture. Cleanup runs on mouseup or
  // component unmount.
  useEffect(() => {
    const onMove = (ev: MouseEvent) => {
      const drag = dragRef.current;
      const canvas = canvasRef.current;
      if (!drag || !canvas || !onChangeContrast) return;
      const rect = canvas.getBoundingClientRect();
      const px = ev.clientX - rect.left;
      const next = pxToValue(px, drag.plotX, drag.plotW);
      const cur = contrastRef.current;
      // Markers may cross — Viv handles min > max as an inverted contrast
      // window, which is occasionally useful (dark backgrounds with bright
      // dim features etc.). Only clamp to the domain bounds.
      if (drag.marker === "min") {
        onChangeContrast(Math.max(0, Math.min(domainMax, next)), cur.max);
      } else {
        onChangeContrast(cur.min, Math.max(0, Math.min(domainMax, next)));
      }
    };
    const onUp = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      setHoverMarker(null);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [domainMax, integerValues, onChangeContrast, pxToValue]);

  const onCanvasMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!onChangeContrast) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const geom = getPlotGeom();
    if (!geom) return;
    const marker = hitMarker(px, geom.plotX, geom.plotW);
    if (!marker) return;
    e.preventDefault();
    dragRef.current = { marker, plotX: geom.plotX, plotW: geom.plotW };
    setHoverMarker(marker);
  };

  const copyCsv = async () => {
    if (copyProgress !== null) return; // already running
    // Prefer the full-res implementation supplied by Pane; fall back to the
    // preview-level histogram when one isn't wired up.
    if (onCopyCsv) {
      const controller = new AbortController();
      copyAbortRef.current = controller;
      setCopyProgress(0);
      try {
        await onCopyCsv((frac) => setCopyProgress(frac), controller.signal);
        if (controller.signal.aborted) return;
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      } catch (e) {
        if (!controller.signal.aborted) {
          console.warn("full-res copy failed:", e);
        }
      } finally {
        copyAbortRef.current = null;
        setCopyProgress(null);
      }
      return;
    }
    if (!histogram) return;
    try {
      await navigator.clipboard.writeText(histogramToCsv(histogram));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      console.warn("clipboard write failed:", e);
    }
  };

  const cancelCopy = () => {
    copyAbortRef.current?.abort();
    copyAbortRef.current = null;
    setCopyProgress(null);
  };

  // If the modal closes mid-copy, cancel so the tile loop unwinds and the
  // loader cache can be released with the next image swap.
  useEffect(() => {
    return () => {
      copyAbortRef.current?.abort();
    };
  }, []);

  return (
    <div
      className="histogram-window morphology-window histogram-dialog-window"
      style={{
        left: pos.x,
        top: pos.y,
        width: size.width,
        height: size.height,
      }}
    >
      <div
        className="histogram-window-header"
        onMouseDown={onHeaderMouseDown}
        title="Drag to move"
      >
        <div className="histogram-window-titlewrap">
          <div className="histogram-modal-title">
            <span
              className="histogram-modal-swatch"
              style={{
                background: `rgb(${color[0]}, ${color[1]}, ${color[2]})`,
              }}
            />
            <strong>Channel {channelIndex}</strong>
            <span className="histogram-modal-name" title={channelName}>
              {channelName}
            </span>
          </div>
          {stats && (
            <div className="histogram-modal-stats">
              pixels {stats.total.toLocaleString()} | mean{" "}
              {stats.mean.toFixed(1)} | mode {stats.mode.toFixed(1)}
              {showContrastWindow && (
                <>| contrast [{contrastMin}, {contrastMax}]</>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          className="histogram-modal-close"
          onClick={onClose}
          title="Close (Esc)"
        >
          ×
        </button>
      </div>
      <div className="morphology-body histogram-dialog-body">
        <div className="histogram-modal-canvas-wrap" ref={wrapRef}>
          <canvas
            ref={canvasRef}
            style={{
              cursor: onChangeContrast
                ? hoverMarker ? "ew-resize" : "default"
                : "default",
            }}
            onMouseDown={onCanvasMouseDown}
            onMouseMove={onCanvasMouseMove}
            onMouseLeave={onCanvasMouseLeave}
          />
        </div>

        <div className="histogram-modal-controls">
          <div
            className="histogram-modal-toggle"
            role="radiogroup"
            aria-label="Y axis scale"
          >
            <button
              type="button"
              role="radio"
              aria-checked={!logScale}
              className={`segmentation-mode-btn${!logScale ? " active" : ""}`}
              onClick={() => setLogScale(false)}
            >
              Linear
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={logScale}
              className={`segmentation-mode-btn${logScale ? " active" : ""}`}
              onClick={() => setLogScale(true)}
            >
              Log
            </button>
          </div>
          {onChangeContrast && (
            <div className="histogram-modal-hint">
              Drag the yellow lines to set min / max contrast.
            </div>
          )}
        </div>

        {onChangeContrast && showContrastWindow && (
          <div className="histogram-contrast-controls">
            <label className="histogram-contrast-row">
              <span>Min</span>
              <input
                className="contrast-input"
                type="number"
                min={0}
                max={domainMax}
                step={integerValues ? 1 : domainMax / 256}
                value={contrastMin}
                onChange={(event) =>
                  onChangeContrast(Number(event.target.value), contrastMax)}
              />
              <input
                type="range"
                min={0}
                max={domainMax}
                step={integerValues ? 1 : domainMax / 256}
                value={Math.max(0, Math.min(domainMax, contrastMin))}
                onChange={(event) =>
                  onChangeContrast(Number(event.target.value), contrastMax)}
              />
            </label>
            <label className="histogram-contrast-row">
              <span>Max</span>
              <input
                className="contrast-input"
                type="number"
                min={0}
                max={domainMax}
                step={integerValues ? 1 : domainMax / 256}
                value={contrastMax}
                onChange={(event) =>
                  onChangeContrast(contrastMin, Number(event.target.value))}
              />
              <input
                type="range"
                min={0}
                max={domainMax}
                step={integerValues ? 1 : domainMax / 256}
                value={Math.max(0, Math.min(domainMax, contrastMax))}
                onChange={(event) =>
                  onChangeContrast(contrastMin, Number(event.target.value))}
              />
            </label>
          </div>
        )}

        <div className="morphology-actions histogram-dialog-actions">
          {copyProgress !== null
            ? (
              <button
                type="button"
                className="btn btn-compact"
                onClick={cancelCopy}
                title="Cancel full-res histogram"
              >
                {`Cancel (${Math.round(copyProgress * 100)}%)`}
              </button>
            )
            : (
              <button
                type="button"
                className="btn btn-compact"
                onClick={copyCsv}
                disabled={!histogram && !onCopyCsv}
                title={onCopyCsv
                  ? "Compute histogram from the full-resolution image and copy CSV"
                  : "Copy preview-level histogram as CSV"}
              >
                {copied ? "Copied!" : "Copy"}
              </button>
            )}
          {onReset && (
            <button
              type="button"
              className="btn btn-compact"
              onClick={onReset}
              disabled={copyProgress !== null}
              title="Restore the auto-estimated contrast window for this channel"
            >
              Reset
            </button>
          )}
        </div>
      </div>
      <div
        className="histogram-window-resize"
        onMouseDown={onResizeHandleMouseDown}
        title="Drag to resize"
      />
    </div>
  );
}
