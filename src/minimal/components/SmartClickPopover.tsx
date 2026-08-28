import type { CSSProperties } from 'react'
import type { MinimalChannel } from '../useMinimalChannels'
import type { MinimalSmartSegmentationController } from '../useMinimalSmartSegmentation'

export function SmartClickPopover(props: {
  channels: MinimalChannel[]
  controller: MinimalSmartSegmentationController
  style?: CSSProperties
}) {
  const { channels, controller } = props
  const anotherPaneBusy = controller.globallyBusy && !controller.busy

  return (
    <section
      id="minimal-smart-click-settings"
      className="minimal-smart-click-popover"
      style={props.style}
      role="dialog"
      aria-modal="false"
      aria-labelledby="minimal-smart-click-title"
    >
      <header>
        <strong id="minimal-smart-click-title">Smart Click</strong>
        <span>Uses the original raw channel</span>
      </header>
      <div className="minimal-smart-click-fields">
        <label>
          <span>Target</span>
          <select
            autoFocus
            value={controller.mode}
            disabled={controller.busy}
            onChange={(event) =>
              controller.setMode(
                event.currentTarget.value as 'nucleus' | 'cluster',
              )
            }
          >
            <option value="nucleus">Nucleus</option>
            <option value="cluster">Clump / organoid</option>
          </select>
        </label>
        <label>
          <span>Model</span>
          <select
            value={controller.modelId}
            disabled={controller.busy || controller.models.length === 0}
            onChange={(event) => controller.setModel(event.currentTarget.value)}
          >
            {controller.models.length === 0 && (
              <option value={controller.modelId}>Loading…</option>
            )}
            {controller.models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.name}
                {model.available ? '' : ' (download on first use)'}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Channel</span>
          <select
            value={controller.channel}
            disabled={controller.busy || channels.length === 0}
            onChange={(event) =>
              controller.setChannel(Number(event.currentTarget.value))
            }
          >
            {channels.map((channel) => (
              <option key={channel.index} value={channel.index}>
                {channel.index + 1} · {channel.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="minimal-smart-click-hint">
        Click an object, or drag a box around it. Hold Space to pan.
      </p>
      {controller.busy && !controller.wholeSlideRunning && (
        <div className="minimal-smart-click-status" aria-live="polite">
          <span>{controller.message ?? 'Finding outline…'}</span>
          <progress
            value={controller.progress ?? undefined}
            max={controller.progress === null ? undefined : 1}
          />
        </div>
      )}
      {controller.wholeSlideRunning && (
        <p className="minimal-smart-click-status" aria-live="polite">
          Whole-image segmentation is running in the Annotations list.
        </p>
      )}
      {anotherPaneBusy && (
        <p className="minimal-smart-click-status" aria-live="polite">
          Another pane is finding an outline…
        </p>
      )}
      {!controller.busy && !anotherPaneBusy && controller.error && (
        <div className="minimal-smart-click-error" role="alert">
          <span>{controller.error}</span>
          {controller.prompt && (
            <button
              type="button"
              onClick={controller.retry}
              disabled={controller.globallyBusy}
            >
              Retry
            </button>
          )}
        </div>
      )}
      {!controller.busy &&
        !anotherPaneBusy &&
        !controller.error &&
        controller.message && (
        <p className="minimal-smart-click-status" aria-live="polite">
          {controller.message}
        </p>
      )}
    </section>
  )
}
