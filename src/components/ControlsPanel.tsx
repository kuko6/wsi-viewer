import { MAX_VIV_CHANNELS } from "../constants";
import type { LoadedImage } from "../types";
import { rgbToHex } from "../lib/color";
import { getDomainMax } from "../lib/contrast";

export function ControlsPanel(props: {
  image: LoadedImage;
  viewState: any | null;
  renderTime: number | null;
  colors: [number, number, number][];
  contrastLimits: [number, number][];
  channelsVisible: boolean[];
  activeCount: number;
  onToggleChannel: (i: number) => void;
  onSetChannelColor: (i: number, hex: string) => void;
  onSetChannelContrast: (i: number, min: number, max: number) => void;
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
    onToggleChannel,
    onSetChannelColor,
    onSetChannelContrast,
    onHide,
    onClose,
  } = props;
  const domainMax = getDomainMax(image.metadata?.Pixels?.Type ?? "uint16");

  return (
    <div className="controls">
      <button
        className="controls-toggle controls-toggle-inside"
        onClick={onHide}
        title="Hide controls"
      >
        ▶
      </button>

      {
        /*
      <div
        title={image.fileName}
        style={{
          marginBottom: 10,
          paddingBottom: 8,
          borderBottom: '1px solid #333',
          color: '#eee',
          fontSize: '0.8rem',
          fontWeight: 500,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {image.fileName}
      </div>
      */
      }

      <h3>
        Channels{" "}
        <span style={{ fontWeight: 400, color: "#888", fontSize: "0.8rem" }}>
          ({activeCount}/{MAX_VIV_CHANNELS} active)
        </span>
      </h3>

      <div className="timing">
        <div>
          Load: <span>{image.loadTime.toFixed(0)} ms</span>
        </div>
        {renderTime !== null && (
          <div>
            First render: <span>{renderTime.toFixed(0)} ms</span>
          </div>
        )}
      </div>

      {image.metadata && (
        <div style={{ marginBottom: 10, color: "#aaa", fontSize: "0.75rem" }}>
          {image.metadata.Pixels?.SizeX} x {image.metadata.Pixels?.SizeY} |{" "}
          {image.metadata.Pixels?.SizeC} channels |{" "}
          {image.metadata.Pixels?.Type}
        </div>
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
          const baseW = (image.loader[0] as any)?.shape
            ?.[(image.loader[0] as any).labels?.indexOf("x")] ??
            image.metadata?.Pixels?.SizeX;
          const lvlW = (image.loader[level] as any)?.shape
            ?.[(image.loader[level] as any).labels?.indexOf("x")] ??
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
              {viewState && (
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
                <span
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {name}
                </span>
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
          </div>
        );
      })}

      <button
        className="btn"
        style={{ width: "100%", marginTop: 8 }}
        onClick={onClose}
      >
        Close image
      </button>
    </div>
  );
}
