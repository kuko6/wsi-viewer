import { useState, type CSSProperties } from 'react'

// A native range input with its value beside it. Arrow keys move by `step`,
// Page Up/Down by ten steps (browser default), and the value updates live
// while dragging. Double-click the value to type an exact number.
export function Slider(props: {
  label: string
  value: number
  min?: number
  max?: number
  step?: number
  unit?: string
  disabled?: boolean
  onChange: (value: number) => void
}) {
  const min = props.min ?? 0
  const max = props.max ?? 100
  const unit = props.unit ?? ''
  const [editing, setEditing] = useState(false)
  const clamp = (value: number) => Math.min(max, Math.max(min, value))
  const fraction = max > min ? (props.value - min) / (max - min) : 0

  const commitText = (text: string) => {
    setEditing(false)
    const parsed = Number.parseFloat(text)
    if (Number.isFinite(parsed)) props.onChange(clamp(parsed))
  }

  return (
    <span className="minimal-slider-row">
      <input
        className="minimal-slider"
        type="range"
        min={min}
        max={max}
        step={props.step ?? 1}
        value={props.value}
        disabled={props.disabled}
        aria-label={props.label}
        style={{ '--val': `${fraction * 100}%` } as CSSProperties}
        onChange={(event) => props.onChange(Number(event.currentTarget.value))}
      />
      {editing ? (
        <input
          className="minimal-slider-value-input"
          type="text"
          inputMode="decimal"
          defaultValue={String(props.value)}
          aria-label={`${props.label} value`}
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
          onBlur={(event) => commitText(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              commitText(event.currentTarget.value)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              setEditing(false)
            }
          }}
        />
      ) : (
        <output
          className={props.disabled ? 'disabled' : undefined}
          title="Double-click to type a value"
          onDoubleClick={() => {
            if (!props.disabled) setEditing(true)
          }}
        >
          {`${Math.round(props.value)}${unit}`}
        </output>
      )}
    </span>
  )
}
