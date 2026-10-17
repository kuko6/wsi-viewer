import type { ChangeEvent, ReactNode } from 'react'
import { IconChevronDown } from '@tabler/icons-react'

// A labelled native select (design system TextField, select variant). The
// native element keeps the OS menu; the label sits above in caption text.
export function SelectField(props: {
  label: string
  value: string | number
  disabled?: boolean
  autoFocus?: boolean
  wide?: boolean
  hint?: string
  onChange: (event: ChangeEvent<HTMLSelectElement>) => void
  children: ReactNode
}) {
  return (
    <label className={`minimal-field${props.wide ? ' wide' : ''}`}>
      <span>{props.label}</span>
      <span className="minimal-select-wrap">
        <select
          className="minimal-select"
          value={props.value}
          disabled={props.disabled}
          autoFocus={props.autoFocus}
          onChange={props.onChange}
        >
          {props.children}
        </select>
        <IconChevronDown aria-hidden="true" size={12} stroke={1.6} />
      </span>
      {props.hint && <small>{props.hint}</small>}
    </label>
  )
}
