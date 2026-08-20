import type { OmeLikeMetadata } from "../../lib/imageLoaders/types";
import { physicalPixelSizeMicrons } from "../../lib/physicalUnits";

function number(value: unknown): string {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed.toLocaleString() : "—";
}

function pixelSize(value: number | null): string {
  return value === null
    ? "—"
    : `${value.toLocaleString(undefined, { maximumFractionDigits: 6 })} µm`;
}

function InfoRow(props: { label: string; value: string }) {
  return (
    <div className="minimal-info-row">
      <dt>{props.label}</dt>
      <dd>{props.value}</dd>
    </div>
  );
}

export function InfoPanel(props: {
  fileName: string | null;
  metadata: OmeLikeMetadata | null;
}) {
  const pixels = props.metadata?.Pixels;
  const sizeX = number(pixels?.SizeX);
  const sizeY = number(pixels?.SizeY);
  const physicalX = physicalPixelSizeMicrons(props.metadata, "X");
  const physicalY = physicalPixelSizeMicrons(props.metadata, "Y");
  const type = typeof pixels?.Type === "string" ? pixels.Type : "—";

  return (
    <aside className="minimal-info-panel">
      <header className="minimal-tool-heading">
        <div>
          <h2 id="minimal-info-tools-title">Info</h2>
          <p>{props.fileName ?? "Image"}</p>
        </div>
      </header>
      <dl className="minimal-info-list">
        <InfoRow label="Dimensions" value={`${sizeX} × ${sizeY}`} />
        <InfoRow
          label="Pixel size"
          value={physicalX !== physicalY
            ? `${pixelSize(physicalX)} × ${pixelSize(physicalY)}`
            : pixelSize(physicalX)}
        />
        <InfoRow label="Pixel type" value={type} />
        <InfoRow label="Channels" value={number(pixels?.SizeC)} />
        <InfoRow label="Z-slices" value={number(pixels?.SizeZ)} />
      </dl>
    </aside>
  );
}
