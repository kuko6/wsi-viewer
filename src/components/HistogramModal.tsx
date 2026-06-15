import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { ChannelHistogram } from '../lib/histogram'
import { histogramToCsv } from '../lib/histogram'
import { FloatingWindow } from './FloatingWindow'
import {
  HistogramPlot,
  HistogramScaleToggle,
  type HistogramMarker,
  type HistogramShade,
} from './HistogramPlot'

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
}

// Free-window defaults. Once the user resizes/repositions, the state holds
// whatever they chose; these are just first-open values.
const DEFAULT_WIDTH = 580
const DEFAULT_HEIGHT = 500
const MIN_WIDTH = 380
const MIN_HEIGHT = 430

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
  } = props
  const [logScale, setLogScale] = useState(false)
  const [copied, setCopied] = useState(false)
  // null when idle, otherwise [0, 1] progress through the full-res scan.
  const [copyProgress, setCopyProgress] = useState<number | null>(null)
  const copyAbortRef = useRef<AbortController | null>(null)
  const copiedTimeoutRef = useRef<number | null>(null)

  const showCopiedFeedback = () => {
    if (copiedTimeoutRef.current !== null) {
      window.clearTimeout(copiedTimeoutRef.current)
    }
    setCopied(true)
    copiedTimeoutRef.current = window.setTimeout(() => {
      copiedTimeoutRef.current = null
      setCopied(false)
    }, 1500)
  }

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
  }, [histogram])

  const markers = useMemo<HistogramMarker[]>(
    () =>
      showContrastWindow
        ? [
            { id: 'min', value: contrastMin },
            { id: 'max', value: contrastMax },
          ]
        : [],
    [contrastMax, contrastMin, showContrastWindow],
  )
  const shades = useMemo<HistogramShade[]>(
    () =>
      showContrastWindow
        ? [
            {
              start: 0,
              end: contrastMin,
              color: 'rgba(0, 0, 0, 0.55)',
            },
            {
              start: contrastMax,
              end: domainMax,
              color: 'rgba(0, 0, 0, 0.55)',
            },
          ]
        : [],
    [contrastMax, contrastMin, domainMax, showContrastWindow],
  )
  const changeMarker = useCallback(
    (markerId: string, value: number) => {
      if (!onChangeContrast) return
      // Viv intentionally supports crossed min/max values as an inverted
      // contrast window, so each marker only clamps to the image domain.
      const next = Math.max(0, Math.min(domainMax, value))
      if (markerId === 'min') {
        onChangeContrast(next, contrastMax)
      } else {
        onChangeContrast(contrastMin, next)
      }
    },
    [contrastMax, contrastMin, domainMax, onChangeContrast],
  )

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
        showCopiedFeedback();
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
      showCopiedFeedback();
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
      if (copiedTimeoutRef.current !== null) {
        window.clearTimeout(copiedTimeoutRef.current)
        copiedTimeoutRef.current = null
      }
    };
  }, []);

  return (
    <FloatingWindow
      className="morphology-window histogram-dialog-window"
      defaultWidth={DEFAULT_WIDTH}
      defaultHeight={DEFAULT_HEIGHT}
      minWidth={MIN_WIDTH}
      minHeight={MIN_HEIGHT}
      onClose={onClose}
      header={(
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
      )}
    >
      <div className="morphology-body histogram-dialog-body">
        <HistogramPlot
          className="histogram-modal-canvas-wrap"
          histogram={histogram}
          color={color}
          domainMax={domainMax}
          integerValues={integerValues}
          logScale={logScale}
          markers={markers}
          shades={shades}
          emptyMessage="(no data for this channel)"
          showFrameWhenEmpty={false}
          ariaLabel="Channel histogram. Drag the yellow lines to set the contrast window."
          onMarkerChange={onChangeContrast ? changeMarker : undefined}
        />

        <div className="histogram-modal-controls">
          <HistogramScaleToggle
            logScale={logScale}
            onChange={setLogScale}
          />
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
    </FloatingWindow>
  )
}
