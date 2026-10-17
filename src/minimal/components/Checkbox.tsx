import type { ChangeEvent, MouseEvent } from 'react'
import { IconCheck } from '@tabler/icons-react'

// A 16px visibility checkbox (design system Checkbox). The native input stays
// in the tree, invisible over the drawn box, so Space toggles it and screen
// readers announce it; the box styles itself from the input via :has().
export function Checkbox(props: {
  checked: boolean
  disabled?: boolean
  label: string
  title?: string
  onChange: (event: ChangeEvent<HTMLInputElement>) => void
  onClick?: (event: MouseEvent<HTMLInputElement>) => void
}) {
  return (
    <span className="minimal-check" title={props.title}>
      <input
        type="checkbox"
        checked={props.checked}
        disabled={props.disabled}
        aria-label={props.label}
        onChange={props.onChange}
        onClick={props.onClick}
      />
      <IconCheck aria-hidden="true" size={10} stroke={3} />
    </span>
  )
}
