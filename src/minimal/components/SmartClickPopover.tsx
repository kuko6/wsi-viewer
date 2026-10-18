import type { CSSProperties } from 'react'
import type { MinimalChannel } from '../useMinimalChannels'
import type { MinimalSmartSegmentationController } from '../useMinimalSmartSegmentation'
import { ProgressBar } from './ProgressBar'
import { SelectField } from './SelectField'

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
      className="minimal-popover minimal-smart-click-popover"
      style={props.style}
      role="dialog"
      aria-modal="false"
      aria-labelledby="minimal-smart-click-title"
    >
      <header>
        <strong id="minimal-smart-click-title">Smart Click</strong>
        <span>Click an object, or drag a box around it. Hold Space to pan.</span>
      </header>
      <div className="minimal-fields">
        <SelectField
          label="Target"
          wide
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
        </SelectField>
        <SelectField
          label="Channel"
          // Full width: channel names are long, and a closed select cuts its
          // value with no way to read the rest.
          wide
          value={controller.channel}
          disabled={controller.busy || channels.length === 0}
          onChange={(event) =>
            controller.setChannel(Number(event.currentTarget.value))
          }
        >
          {channels.map((channel) => (
            <option key={channel.index} value={channel.index}>
              {channel.index + 1} - {channel.name}
            </option>
          ))}
        </SelectField>
        <SelectField
          label="Model"
          wide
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
        </SelectField>
      </div>
      <p className="minimal-caption">Uses the original channel values.</p>
      {controller.busy && (
        <div className="minimal-smart-click-status" aria-live="polite">
          <span>{controller.message ?? 'Finding outline…'}</span>
          <ProgressBar
            value={controller.progress}
            label={controller.message ?? 'Finding outline'}
          />
        </div>
      )}
      {anotherPaneBusy && (
        <p className="minimal-smart-click-status" aria-live="polite">
          Smart segmentation is already running…
        </p>
      )}
      {!controller.busy && !anotherPaneBusy && controller.error && (
        <p className="minimal-smart-click-error" role="alert">
          {controller.error}
          {controller.prompt && (
            <>
              {' '}
              <button
                type="button"
                className="minimal-link accent"
                onClick={controller.retry}
                disabled={controller.globallyBusy}
              >
                Retry
              </button>
            </>
          )}
        </p>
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
