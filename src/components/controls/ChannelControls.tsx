import { memo } from 'react'
import { MAX_VIV_CHANNELS } from '../../constants'
import type { LoadedImage } from '../../types'
import type { ChannelHistogram } from '../../lib/histogram'
import { rgbToHex } from '../../lib/color'
import { HistogramStrip } from '../HistogramStrip'

export type ChannelControlsProps = {
  image: LoadedImage
  colors: [number, number, number][]
  contrastLimits: [number, number][]
  channelsVisible: boolean[]
  activeCount: number
  singleChannelMode: boolean
  domainMax: number
  histograms: (ChannelHistogram | null)[]
  onToggleChannel: (index: number) => void
  onSetChannelColor: (index: number, hex: string) => void
  onSetChannelContrast: (
    index: number,
    min: number,
    max: number,
  ) => void
  onExpandHistogram: (index: number) => void
  onResetHistogram: (index: number) => void
}

// This is the most expensive controls section. React.memo keeps view-state
// changes from rebuilding all channel inputs while the user pans.
export const ChannelControls = memo(function ChannelControls({
  image,
  colors,
  contrastLimits,
  channelsVisible,
  activeCount,
  singleChannelMode,
  domainMax,
  histograms,
  onToggleChannel,
  onSetChannelColor,
  onSetChannelContrast,
  onExpandHistogram,
  onResetHistogram,
}: ChannelControlsProps) {
  return (
    <>
      <h3>
        Channels{' '}
        <span
          style={{
            fontWeight: 400,
            color: '#888',
            fontSize: '0.8rem',
          }}
        >
          ({activeCount}/{singleChannelMode ? 1 : MAX_VIV_CHANNELS} active)
        </span>
      </h3>
      {colors.map((color, index) => {
        const name =
          image.metadata?.Pixels?.Channels?.[index]?.Name ??
          `Channel ${index}`
        const visible = channelsVisible[index] ?? false
        const atCap =
          !singleChannelMode &&
          !visible &&
          activeCount >= MAX_VIV_CHANNELS
        const [min, max] = contrastLimits[index] ?? [0, 65535]

        return (
          <div
            key={index}
            className="channel"
            style={{ opacity: atCap ? 0.45 : 1 }}
          >
            <div className="channel-header">
              <label>
                <input
                  type={singleChannelMode ? 'radio' : 'checkbox'}
                  name={
                    singleChannelMode ? 'grayscale-channel' : undefined
                  }
                  checked={visible}
                  disabled={atCap}
                  onChange={() => onToggleChannel(index)}
                />
                <span title={name}>{name}</span>
              </label>
              <input
                type="color"
                value={rgbToHex(color)}
                onChange={(event) =>
                  onSetChannelColor(index, event.target.value)
                }
              />
            </div>
            <div className="contrast-row">
              <input
                className="contrast-input"
                type="number"
                value={min}
                step={1}
                onChange={(event) =>
                  onSetChannelContrast(
                    index,
                    Number(event.target.value),
                    max,
                  )
                }
              />
              <input
                type="range"
                min={0}
                max={domainMax}
                step={1}
                value={Math.max(0, Math.min(domainMax, min))}
                onChange={(event) =>
                  onSetChannelContrast(
                    index,
                    Number(event.target.value),
                    max,
                  )
                }
              />
            </div>
            <div className="contrast-row">
              <input
                className="contrast-input"
                type="number"
                value={max}
                step={1}
                onChange={(event) =>
                  onSetChannelContrast(
                    index,
                    min,
                    Number(event.target.value),
                  )
                }
              />
              <input
                type="range"
                min={0}
                max={domainMax}
                step={1}
                value={Math.max(0, Math.min(domainMax, max))}
                onChange={(event) =>
                  onSetChannelContrast(
                    index,
                    min,
                    Number(event.target.value),
                  )
                }
              />
            </div>
            <HistogramStrip
              histogram={histograms[index] ?? null}
              color={color}
              contrastMin={min}
              contrastMax={max}
              domainMax={domainMax}
              onExpand={() => onExpandHistogram(index)}
              onReset={() => onResetHistogram(index)}
            />
          </div>
        )
      })}
    </>
  )
})
