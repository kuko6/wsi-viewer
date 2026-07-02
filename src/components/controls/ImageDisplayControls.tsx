import { useEffect, useState } from 'react'
import type { LoadedImage } from '../../types'

type ViewerViewState = {
  zoom?: number
  target?: number[]
  rotationOrbit?: number
}

type LoaderLevelMeta = {
  labels?: string[]
  shape?: number[]
}

export type ImageDisplayControlsProps = {
  image: LoadedImage
  viewState: ViewerViewState | null
  renderTime: number | null
  downcastEnabled: boolean
  grayscaleEnabled: boolean
  invertEnabled: boolean
  // dtype of the active (possibly downcast-wrapped) loader is the source of
  // truth for the displayed cast type.
  castType: string
  onToggleGrayscale: () => void
  onToggleInvert: () => void
  onRotateLeft: () => void
  onRotateRight: () => void
}

// performance.memory is Chromium-only and unprefixed in Electron's renderer.
// Whole MB values avoid rerendering for insignificant allocation changes.
function useHeapSample(intervalMs = 1000) {
  const [sample, setSample] = useState<{
    used: number
    total: number
  } | null>(null)

  useEffect(() => {
    const read = () => {
      const memory = (
        performance as unknown as {
          memory?: {
            usedJSHeapSize: number
            totalJSHeapSize: number
          }
        }
      ).memory
      if (!memory) return
      setSample({
        used: Math.round(memory.usedJSHeapSize / 1048576),
        total: Math.round(memory.totalJSHeapSize / 1048576),
      })
    }
    read()
    const id = window.setInterval(read, intervalMs)
    return () => window.clearInterval(id)
  }, [intervalMs])

  return sample
}

export function ImageDisplayControls({
  image,
  viewState,
  renderTime,
  downcastEnabled,
  grayscaleEnabled,
  invertEnabled,
  castType,
  onToggleGrayscale,
  onToggleInvert,
  onRotateLeft,
  onRotateRight,
}: ImageDisplayControlsProps) {
  const heap = useHeapSample()
  const levels = image.loader.length
  const zoom = viewState?.zoom ?? 0
  const scale = Math.pow(2, zoom)
  const rotation = ((viewState?.rotationOrbit ?? 0) % 360 + 360) % 360
  const level = Math.min(levels - 1, Math.max(0, Math.round(-zoom)))
  const baseLevel = image.loader[0] as LoaderLevelMeta | undefined
  const currentLevel = image.loader[level] as LoaderLevelMeta | undefined
  const baseWidth =
    baseLevel?.shape?.[baseLevel.labels?.indexOf('x') ?? -1] ??
    image.metadata?.Pixels?.SizeX
  const levelWidth =
    currentLevel?.shape?.[currentLevel.labels?.indexOf('x') ?? -1] ??
    baseWidth

  return (
    <>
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
          <div
            style={{
              marginBottom: 0,
              color: '#aaa',
              fontSize: '0.75rem',
            }}
          >
            {image.metadata.Pixels?.SizeX} x {image.metadata.Pixels?.SizeY} |{' '}
            {image.metadata.Pixels?.SizeC} channels
          </div>
          <div
            style={{
              marginBottom: 10,
              color: '#aaa',
              fontSize: '0.75rem',
            }}
          >
            Type:{' '}
            <span style={{ color: '#eee' }}>
              {(downcastEnabled
                ? castType
                : image.metadata.Pixels?.Type
              )?.toLowerCase()}
            </span>
            {downcastEnabled
              ? ` (downcasted from ${image.metadata.Pixels?.Type?.toLowerCase()})`
              : ''}
          </div>
        </>
      )}

      <div
        style={{
          marginBottom: 12,
          paddingBottom: 10,
          borderBottom: '1px solid #333',
          color: '#aaa',
          fontSize: '0.75rem',
          fontVariantNumeric: 'tabular-nums',
        }}
      >
        <div>
          Zoom: <span style={{ color: '#eee' }}>{zoom.toFixed(2)}</span>{' '}
          (
          {scale >= 1
            ? `${scale.toFixed(2)}x`
            : `1/${(1 / scale).toFixed(1)}x`}
          )
        </div>
        <div>
          Pyramid level:{' '}
          <span style={{ color: '#eee' }}>
            {level} / {levels - 1}
          </span>{' '}
          ({levelWidth} px wide)
        </div>
        {viewState?.target && (
          <div>
            Center:{' '}
            <span style={{ color: '#eee' }}>
              {viewState.target[0].toFixed(0)},{' '}
              {viewState.target[1].toFixed(0)}
            </span>
          </div>
        )}
      </div>

      <div className="display-filters">
        <button
          type="button"
          className={`btn btn-compact display-filter${
            grayscaleEnabled ? ' active' : ''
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
            invertEnabled ? ' active' : ''
          }`}
          aria-pressed={invertEnabled}
          onClick={onToggleInvert}
          title="Invert displayed intensities to switch the background from dark to light. View only — does not affect histograms or quantification."
        >
          Invert background
        </button>
      </div>
      <div className="display-rotation">
        <div className="display-rotation-label">
          Rotation: <span>{rotation}°</span>
        </div>
        <div className="display-rotation-actions">
          <button
            type="button"
            className="btn btn-compact"
            onClick={onRotateLeft}
            title="Rotate the image and overlays 90 degrees counterclockwise"
          >
            Rotate left
          </button>
          <button
            type="button"
            className="btn btn-compact"
            onClick={onRotateRight}
            title="Rotate the image and overlays 90 degrees clockwise"
          >
            Rotate right
          </button>
        </div>
      </div>
    </>
  )
}
