import { memo, useEffect, useRef } from "react";
import type { ChannelHistogram } from "../lib/histogram";

const STRIP_HEIGHT = 36;
const PADDING_LEFT = 2;
const PADDING_RIGHT = 2;

type Props = {
  histogram: ChannelHistogram | null;
  color: [number, number, number];
  contrastMin: number;
  contrastMax: number;
  domainMax: number;
  logScale?: boolean;
  onExpand?: () => void;
  onReset?: () => void;
};

// Tiny canvas-based histogram strip drawn under each channel's contrast
// inputs. Uses devicePixelRatio so the bars stay crisp on Retina. The
// channel's color is reused for the bars (alpha-mixed) so the strip reads
// at a glance as "histogram for this channel" without a legend.
export const HistogramStrip = memo(function HistogramStrip(props: Props) {
  const {
    histogram,
    color,
    contrastMin,
    contrastMax,
    domainMax,
    logScale = false,
    onExpand,
    onReset,
  } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const cssWidth = container.clientWidth;
    if (cssWidth <= 0) return;
    const cssHeight = STRIP_HEIGHT;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
    canvas.style.width = `${cssWidth}px`;
    canvas.style.height = `${cssHeight}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);

    // Frame
    ctx.fillStyle = "#0d0d0d";
    ctx.fillRect(0, 0, cssWidth, cssHeight);

    if (!histogram || histogram.total === 0) {
      ctx.fillStyle = "#555";
      ctx.font = "10px system-ui, sans-serif";
      ctx.textBaseline = "middle";
      ctx.fillText("(no data)", 6, cssHeight / 2);
      return;
    }

    const innerW = cssWidth - PADDING_LEFT - PADDING_RIGHT;
    const innerH = cssHeight - 2;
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

    const [r, g, b] = color;
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.85)`;
    const barW = innerW / binCount;
    for (let i = 0; i < binCount; i++) {
      const c = bins[i];
      if (c === 0) continue;
      const h = transform(c) * innerH;
      const x = PADDING_LEFT + i * barW;
      ctx.fillRect(x, cssHeight - 1 - h, Math.max(1, barW), h);
    }

    // Contrast window markers. Drawn after bars so they sit on top.
    const xForValue = (v: number) => {
      const t = Math.max(0, Math.min(1, v / domainMax));
      return PADDING_LEFT + t * innerW;
    };
    const minX = xForValue(contrastMin);
    const maxX = xForValue(contrastMax);
    // Dim the clipped regions so the user sees what's outside the window.
    ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
    if (minX > PADDING_LEFT) {
      ctx.fillRect(PADDING_LEFT, 1, minX - PADDING_LEFT, innerH);
    }
    if (maxX < PADDING_LEFT + innerW) {
      ctx.fillRect(maxX, 1, PADDING_LEFT + innerW - maxX, innerH);
    }
    ctx.strokeStyle = "#eee";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(minX) + 0.5, 1);
    ctx.lineTo(Math.round(minX) + 0.5, cssHeight - 1);
    ctx.moveTo(Math.round(maxX) + 0.5, 1);
    ctx.lineTo(Math.round(maxX) + 0.5, cssHeight - 1);
    ctx.stroke();
  }, [histogram, color, contrastMin, contrastMax, domainMax, logScale]);

  return (
    <div className="histogram-strip-wrap">
      <div className="histogram-strip" ref={containerRef}>
        <canvas ref={canvasRef} />
      </div>
      {(onExpand || onReset) && (
        <div className="histogram-strip-actions">
          {onExpand && (
            <button
              type="button"
              className="histogram-mini-btn"
              onClick={onExpand}
              title="Open full histogram view"
            >
              Expand
            </button>
          )}
          {onReset && (
            <button
              type="button"
              className="histogram-mini-btn"
              onClick={onReset}
              title="Reset contrast to the auto-estimated window"
            >
              Reset
            </button>
          )}
        </div>
      )}
    </div>
  );
});
