import { useRef, useState } from 'react'
import type {
  ActiveAnnotationTool,
  AnnotationFillMode,
  ImageAnnotation,
  LoadedImage,
  SmartSegmentationMode,
} from '../../types'
import type { SmartSegmentationModel } from '../../lib/smartSegmentation'
import { hexToRgb, rgbToHex } from '../../lib/color'

const ANNOTATION_TOOLS: {
  tool: ActiveAnnotationTool
  label: string
}[] = [
  { tool: 'freehand', label: 'Freehand' },
  { tool: 'rectangle', label: 'Rectangle' },
  { tool: 'polygon', label: 'Polygon' },
  { tool: 'ellipse', label: 'Ellipse' },
  { tool: 'smart', label: 'Click' },
]

export type AnnotationControlsProps = {
  image: LoadedImage
  annotationTool: ActiveAnnotationTool | null
  smartSegmentationMode: SmartSegmentationMode
  smartSegmentationChannel: number
  smartSegmentationModels: SmartSegmentationModel[]
  smartSegmentationModelId: string
  smartSegmentationModelBusy: boolean
  smartSegmentationBusy: boolean
  smartSegmentationMessage: string | null
  smartSegmentationProgress: number | null
  smartSegmentationError: string | null
  annotations: ImageAnnotation[]
  selectedAnnotationId: string | null
  annotationFillMode: AnnotationFillMode
  canCopyAnnotationsToPanes: boolean
  onSetAnnotationTool: (tool: ActiveAnnotationTool | null) => void
  onSetSmartSegmentationMode: (mode: SmartSegmentationMode) => void
  onSetSmartSegmentationChannel: (channel: number) => void
  onSetSmartSegmentationModel: (modelId: string) => void
  onAddSmartSegmentationModel: () => void
  onRemoveSmartSegmentationModel: () => void
  onRetrySmartSegmentation: () => void
  onSelectAnnotation: (id: string | null) => void
  onSetAnnotationColor: (
    id: string,
    color: [number, number, number],
  ) => void
  onDeleteAnnotation: (id: string) => void
  onSetAnnotationFillMode: (mode: AnnotationFillMode) => void
  onCopyAnnotationsToPanes: () => void
  onImportAnnotations: (file: File) => void
  onExportAnnotations: () => void
}

export function AnnotationControls({
  image,
  annotationTool,
  smartSegmentationMode,
  smartSegmentationChannel,
  smartSegmentationModels,
  smartSegmentationModelId,
  smartSegmentationModelBusy,
  smartSegmentationBusy,
  smartSegmentationMessage,
  smartSegmentationProgress,
  smartSegmentationError,
  annotations,
  selectedAnnotationId,
  annotationFillMode,
  canCopyAnnotationsToPanes,
  onSetAnnotationTool,
  onSetSmartSegmentationMode,
  onSetSmartSegmentationChannel,
  onSetSmartSegmentationModel,
  onAddSmartSegmentationModel,
  onRemoveSmartSegmentationModel,
  onRetrySmartSegmentation,
  onSelectAnnotation,
  onSetAnnotationColor,
  onDeleteAnnotation,
  onSetAnnotationFillMode,
  onCopyAnnotationsToPanes,
  onImportAnnotations,
  onExportAnnotations,
}: AnnotationControlsProps) {
  const importInputRef = useRef<HTMLInputElement>(null)
  const [copiedToPanes, setCopiedToPanes] = useState(false)
  const copyToPanes = () => {
    onCopyAnnotationsToPanes()
    setCopiedToPanes(true)
    window.setTimeout(() => setCopiedToPanes(false), 1500)
  }

  return (
    <div className="annotations-panel">
      <div className="annotations-header">
        <h3>Annotations</h3>
      </div>

      <div
        className="annotation-tools"
        role="group"
        aria-label="Annotation tool"
      >
        {ANNOTATION_TOOLS.map(({ tool, label }) => (
          <button
            key={tool}
            type="button"
            className={`annotation-tool${
              annotationTool === tool ? ' active' : ''
            }`}
            onClick={() =>
              onSetAnnotationTool(annotationTool === tool ? null : tool)
            }
          >
            {label}
          </button>
        ))}
      </div>

      {annotationTool === 'smart' && (
        <div className="smart-segmentation-controls">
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
                onSetSmartSegmentationChannel(
                  Number(event.target.value),
                )
              }
            >
              {Array.from(
                { length: image.metadata?.Pixels?.SizeC ?? 1 },
                (_, channelIndex) => (
                  <option key={channelIndex} value={channelIndex}>
                    {image.metadata?.Pixels?.Channels?.[channelIndex]
                      ?.Name ?? `Channel ${channelIndex}`}
                  </option>
                ),
              )}
            </select>
          </label>
          <label>
            Model
            <select
              value={smartSegmentationModelId}
              disabled={
                smartSegmentationBusy || smartSegmentationModelBusy
              }
              onChange={(event) =>
                onSetSmartSegmentationModel(event.target.value)
              }
            >
              {smartSegmentationModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name} (
                  {model.modelType.replace('_', '-').toUpperCase()})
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
              disabled={
                smartSegmentationBusy || smartSegmentationModelBusy
              }
            >
              {smartSegmentationModelBusy
                ? 'Inspecting...'
                : 'Add checkpoint...'}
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
                disabled={
                  smartSegmentationBusy || smartSegmentationModelBusy
                }
              >
                Remove
              </button>
            )}
          </div>
          <div className="smart-segmentation-hint">
            Checkpoints must be SAM or micro-sam ViT-B, ViT-L, or ViT-H
            files.
          </div>
          {smartSegmentationBusy && (
            <div className="smart-segmentation-status">
              {smartSegmentationMessage ?? 'Working...'}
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

      {annotations.length === 0 ? (
        <div className="annotations-empty">No annotations</div>
      ) : (
        <div className="annotation-list">
          <div className="annotation-list-title">
            Annotations <span>{annotations.length}</span>
          </div>
          {annotations.map((annotation) => {
            const selected = annotation.id === selectedAnnotationId
            return (
              <div
                key={annotation.id}
                className={`annotation-row${
                  selected ? ' active' : ''
                }`}
              >
                <label
                  className="color-swatch"
                  style={{
                    background: `rgb(${annotation.color[0]}, ${annotation.color[1]}, ${annotation.color[2]})`,
                  }}
                >
                  <input
                    type="color"
                    value={rgbToHex(annotation.color)}
                    onChange={(event) =>
                      onSetAnnotationColor(
                        annotation.id,
                        hexToRgb(event.target.value),
                      )
                    }
                    aria-label={`Color for ${annotation.name}`}
                  />
                </label>
                <button
                  type="button"
                  className="annotation-select"
                  onClick={() => onSelectAnnotation(annotation.id)}
                  title={annotation.name}
                >
                  <span className="annotation-name">
                    {annotation.name}
                  </span>
                  {annotation.quantification.status === 'error' && (
                    <span className="annotation-status error">Error</span>
                  )}
                </button>
                <button
                  type="button"
                  className="btn-icon annotation-delete"
                  onClick={() => onDeleteAnnotation(annotation.id)}
                  title={`Delete ${annotation.name}`}
                >
                  ×
                </button>
              </div>
            )
          })}
        </div>
      )}

      {annotations.length > 0 && (
        <div
          className="segmentation-mode"
          role="radiogroup"
          aria-label="Annotation fill"
        >
          {(['outline', 'filled'] as AnnotationFillMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={annotationFillMode === mode}
              className={`segmentation-mode-btn${
                annotationFillMode === mode ? ' active' : ''
              }`}
              onClick={() => onSetAnnotationFillMode(mode)}
            >
              {mode === 'outline' ? 'Outline' : 'Filled'}
            </button>
          ))}
        </div>
      )}

      {annotations.length > 0 && canCopyAnnotationsToPanes && (
        <button
          type="button"
          className="btn btn-compact annotations-copy-panes"
          onClick={copyToPanes}
          title="Copy these annotations onto every other open pane so the same regions can be quantified across treatments"
        >
          {copiedToPanes
            ? 'Copied to other panes'
            : 'Copy annotations to other panes'}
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
          const file = event.target.files?.[0]
          if (file) onImportAnnotations(file)
          event.target.value = ''
        }}
      />

      {annotations.length > 0 && (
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
  )
}
