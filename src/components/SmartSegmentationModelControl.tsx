import { useEffect, useRef } from 'react'
import type {
  SmartSegmentationHardwareProfile,
  SmartSegmentationModel,
} from '../lib/smartSegmentation'

type SmartSegmentationModelStatus = {
  modelId: string | null
  message: string | null
  progress: number | null
  error: string | null
}

export type SmartSegmentationModelControlProps = {
  visible: boolean
  open: boolean
  hardware: SmartSegmentationHardwareProfile | null
  models: SmartSegmentationModel[]
  modelId: string
  modelBusy: boolean
  modelStatus: SmartSegmentationModelStatus
  smartSegmentationBusy: boolean
  onOpenChange: (open: boolean) => void
  onSetModel: (modelId: string) => void
  onDownloadModel: (modelId: string) => void
  onAddModel: () => void
  onRemoveSelectedModel: () => void
}

export function SmartSegmentationModelControl({
  visible,
  open,
  hardware,
  models,
  modelId,
  modelBusy,
  modelStatus,
  smartSegmentationBusy,
  onOpenChange,
  onSetModel,
  onDownloadModel,
  onAddModel,
  onRemoveSelectedModel,
}: SmartSegmentationModelControlProps) {
  const promptedForModelRef = useRef(false)
  const selectedModel =
    models.find((model) => model.id === modelId) ?? null
  const builtInModels = models.filter((model) => model.source === 'download')
  const customModels = models.filter((model) => model.source === 'custom')

  useEffect(() => {
    if (!visible && open) onOpenChange(false)
  }, [onOpenChange, open, visible])

  useEffect(() => {
    if (
      promptedForModelRef.current ||
      !visible ||
      models.length === 0 ||
      selectedModel?.available
    ) {
      return
    }
    promptedForModelRef.current = true
    onOpenChange(true)
  }, [models.length, onOpenChange, selectedModel, visible])

  if (!visible || !open) return null

  const renderModelRow = (model: SmartSegmentationModel) => {
    const selected = model.id === modelId
    const actionBusy = modelBusy && modelStatus.modelId === model.id
    const canSelect = model.available && !selected
    const canDownload = model.source === 'download' && !model.available
    const recommendation = model.recommendation
    const unavailableLabel =
      model.source === 'custom' ? 'Missing' : 'Not downloaded'

    return (
      <div
        key={model.id}
        className={`smart-model-row${selected ? ' selected' : ''}`}
      >
        <div className="smart-model-main">
          <div className="smart-model-title">
            <strong>{model.name}</strong>
            <span>{model.modelType.replace('_', '-').toUpperCase()}</span>
          </div>
          {model.description && (
            <div className="smart-model-description">
              {model.description}
            </div>
          )}
          <div
            className={`smart-model-recommendation ${
              recommendation.level
            }`}
          >
            <span>{recommendation.label}</span>
            {recommendation.detail}
          </div>
          {actionBusy && modelStatus.message && (
            <div className="smart-model-status">
              {modelStatus.message}
              {modelStatus.progress !== null && (
                <progress value={modelStatus.progress} max={1} />
              )}
            </div>
          )}
          {modelStatus.modelId === model.id && modelStatus.error && (
            <div className="smart-model-error">
              {modelStatus.error}
            </div>
          )}
        </div>
        <div className="smart-model-actions">
          <span
            className={`smart-model-availability${
              model.available ? ' ready' : ''
            }`}
          >
            {model.available ? 'Downloaded' : unavailableLabel}
          </span>
          {canDownload ? (
            <button
              type="button"
              className="btn btn-compact"
              onClick={() => onDownloadModel(model.id)}
              disabled={smartSegmentationBusy || modelBusy}
            >
              {actionBusy ? 'Downloading...' : 'Download & Select'}
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-compact"
              onClick={() => onSetModel(model.id)}
              disabled={
                !canSelect ||
                smartSegmentationBusy ||
                modelBusy
              }
            >
              {selected ? 'Selected' : model.available ? 'Select' : 'Missing'}
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div
      className="export-dialog-backdrop"
      onMouseDown={() => onOpenChange(false)}
    >
      <div
        className="export-dialog smart-model-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="smart-model-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="export-dialog-header">
          <div>
            <strong id="smart-model-dialog-title">
              Smart Segment Models
            </strong>
            <span>Choose or download a checkpoint</span>
          </div>
          <button
            type="button"
            className="smart-model-dialog-close"
            onClick={() => onOpenChange(false)}
            title="Close"
            aria-label="Close"
          >
            ×
          </button>
        </div>
        <div className="export-dialog-body smart-model-dialog-body">
          {hardware && (
            <div className="smart-model-hardware">
              {hardware.summary}
            </div>
          )}

          <div className="smart-model-section">
            <div className="smart-model-section-title">
              Built-in downloads
            </div>
            {builtInModels.map(renderModelRow)}
          </div>

          <div className="smart-model-section">
            <div className="smart-model-section-title">
              Custom checkpoints
            </div>
            {customModels.length === 0 ? (
              <div className="smart-model-empty">
                No custom checkpoints added.
              </div>
            ) : (
              customModels.map(renderModelRow)
            )}
          </div>

          <div className="smart-model-note">
            Add checkpoint accepts SAM, MobileSAM, or micro-sam ViT-T,
            ViT-B, ViT-L, and ViT-H files. Larger models need more RAM /
            unified GPU memory and may load more slowly.
          </div>
        </div>
        <div className="export-dialog-actions smart-model-dialog-actions">
          <button
            type="button"
            className="btn btn-compact"
            onClick={onAddModel}
            disabled={smartSegmentationBusy || modelBusy}
          >
            {modelBusy ? 'Working...' : 'Add checkpoint...'}
          </button>
          {selectedModel?.source === 'custom' && (
            <button
              type="button"
              className="btn btn-compact"
              onClick={onRemoveSelectedModel}
              disabled={smartSegmentationBusy || modelBusy}
            >
              Remove Selected Custom
            </button>
          )}
          <button
            type="button"
            className="btn btn-compact"
            onClick={() => onOpenChange(false)}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  )
}
