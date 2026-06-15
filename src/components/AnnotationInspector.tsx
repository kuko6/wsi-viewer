import { useEffect, useRef, useState } from 'react'
import type { ImageAnnotation } from '../types'

function formatMetric(value: number, maximumFractionDigits = 1): string {
  if (!Number.isFinite(value)) return 'n/a'
  return value.toLocaleString(undefined, { maximumFractionDigits })
}

function formatPixelValue(value: number): string {
  if (!Number.isFinite(value)) return 'n/a'
  if (Number.isInteger(value)) return value.toLocaleString()
  const abs = Math.abs(value)
  const maximumFractionDigits = abs >= 100 ? 2 : 4
  return value.toLocaleString(undefined, { maximumFractionDigits })
}

// Floating panel with the selected annotation's quantification — geometry plus the
// per-channel stats and Copy/Expand actions. Mirrors SegmentationInspector
// (the cell/nucleus inspector) so a selected annotation reads the same way a picked
// cell does, rather than being buried in the sidebar.
export function AnnotationInspector(props: {
  annotation: ImageAnnotation
  onClose: () => void
  onRename: (id: string, name: string) => void
  onCopyAnnotationHistogram: (
    id: string,
    channelIndex: number,
    onProgress?: (frac: number) => void,
    signal?: AbortSignal,
  ) => Promise<void>
  onExpandAnnotationHistogram: (id: string, channelIndex: number) => void
}) {
  const { annotation, onClose, onRename, onCopyAnnotationHistogram, onExpandAnnotationHistogram } =
    props
  const quantification = annotation.quantification

  // Commit an inline name edit: trim, ignore no-ops, and revert empty/whitespace
  // back to the current name. The input is uncontrolled and keyed by annotation.id (see
  // below), so it re-seeds from defaultValue whenever the selected annotation changes.
  const commitName = (input: HTMLInputElement) => {
    const trimmed = input.value.trim()
    if (trimmed && trimmed !== annotation.name) {
      onRename(annotation.id, trimmed)
    } else {
      input.value = annotation.name
    }
  }
  const [copyingKey, setCopyingKey] = useState<string | null>(null)
  const [copyProgress, setCopyProgress] = useState<number | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const copyAbortRef = useRef<AbortController | null>(null)
  const copiedTimeoutRef = useRef<number | null>(null)

  const copyAnnotationChannel = async (channelIndex: number) => {
    if (copyingKey) return
    const controller = new AbortController()
    copyAbortRef.current = controller
    const key = `${annotation.id}:${channelIndex}`
    setCopyingKey(key)
    setCopyProgress(0)
    setCopiedKey(null)
    try {
      await onCopyAnnotationHistogram(
        annotation.id,
        channelIndex,
        (frac) => setCopyProgress(frac),
        controller.signal,
      )
      if (controller.signal.aborted) return
      if (copiedTimeoutRef.current !== null) {
        window.clearTimeout(copiedTimeoutRef.current)
      }
      setCopiedKey(key)
      copiedTimeoutRef.current = window.setTimeout(() => {
        copiedTimeoutRef.current = null
        setCopiedKey(null)
      }, 1500)
    } catch (e) {
      if (!controller.signal.aborted) {
        console.warn('Annotation histogram copy failed:', e)
      }
    } finally {
      copyAbortRef.current = null
      setCopyingKey(null)
      setCopyProgress(null)
    }
  }

  // Cancel an in-flight copy when the selected annotation changes or the panel closes.
  useEffect(() => {
    return () => {
      copyAbortRef.current?.abort()
      copyAbortRef.current = null
      if (copiedTimeoutRef.current !== null) {
        window.clearTimeout(copiedTimeoutRef.current)
        copiedTimeoutRef.current = null
      }
    }
  }, [annotation.id])

  return (
    <div className="seg-inspector annotation-inspector">
      <div className="seg-inspector-header">
        <span
          className="annotation-swatch"
          style={{
            background: `rgb(${annotation.color[0]}, ${annotation.color[1]}, ${annotation.color[2]})`,
          }}
        />
        <input
          key={annotation.id}
          className="annotation-inspector-name"
          defaultValue={annotation.name}
          onBlur={(e) => commitName(e.currentTarget)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur()
            } else if (e.key === 'Escape') {
              e.currentTarget.value = annotation.name
              e.currentTarget.blur()
            }
          }}
          title="Rename annotation"
          aria-label="Annotation name"
          spellCheck={false}
        />
        <button
          type="button"
          className="seg-inspector-close"
          onClick={onClose}
          title="Close"
        >
          ×
        </button>
      </div>

      {quantification.status === 'running' && (
        <div className="annotations-empty">Quantifying...</div>
      )}
      {quantification.status === 'pending' && (
        <div className="annotations-empty">Waiting to quantify</div>
      )}
      {quantification.status === 'error' && (
        <div className="error">{quantification.error}</div>
      )}
      {quantification.status === 'complete' && (
        <>
          <div
            className="annotations-empty"
            title="Display processing and contrast settings do not affect these measurements"
          >
            Measured from original source pixels
          </div>
          <div className="annotation-stats-grid">
            <span>Area</span>
            <strong>{formatMetric(quantification.geometry.area)} px²</strong>
            <span>Perimeter</span>
            <strong>{formatMetric(quantification.geometry.perimeter)} px</strong>
            <span>Bounding box</span>
            <strong>
              {formatMetric(quantification.geometry.bbox.minX)},{' '}
              {formatMetric(quantification.geometry.bbox.minY)} /{' '}
              {formatMetric(quantification.geometry.bbox.width)} ×{' '}
              {formatMetric(quantification.geometry.bbox.height)}
            </strong>
            <span>Vertices</span>
            <strong>{quantification.geometry.vertexCount.toLocaleString()}</strong>
            <span>Pixels</span>
            <strong>{quantification.geometry.pixelCount.toLocaleString()}</strong>
          </div>

          {quantification.channels.length === 0 ? (
            <div className="annotations-empty">No visible channels</div>
          ) : (
            <>
              <div className="annotation-channel-actions">
                {quantification.channels.map((channel) => {
                  const actionKey = `${annotation.id}:${channel.channelIndex}`
                  return (
                    <div
                      key={channel.channelIndex}
                      className="annotation-channel-action-row"
                    >
                      <span title={channel.channelName}>
                        {channel.channelName}
                      </span>
                      <button
                        type="button"
                        className="btn btn-compact"
                        disabled={copyingKey !== null}
                        onClick={() => copyAnnotationChannel(channel.channelIndex)}
                      >
                        {copyingKey === actionKey && copyProgress !== null
                          ? `${Math.round(copyProgress * 100)}%`
                          : copiedKey === actionKey
                          ? 'Copied'
                          : 'Copy'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-compact"
                        onClick={() =>
                          onExpandAnnotationHistogram(annotation.id, channel.channelIndex)
                        }
                      >
                        Expand
                      </button>
                    </div>
                  )
                })}
              </div>
              <div className="annotation-channel-stats">
                <div className="annotation-channel-header">
                  <span>Channel</span>
                  <span>Min</span>
                  <span>Max</span>
                  <span>Mean</span>
                  <span>Median</span>
                </div>
                {quantification.channels.map((channel) => (
                  <div key={channel.channelIndex} className="annotation-channel-row">
                    <span title={channel.channelName}>{channel.channelName}</span>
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
  )
}
