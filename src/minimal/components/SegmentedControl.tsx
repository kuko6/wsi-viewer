export type SegmentedOption<Value extends string> = {
  value: Value
  label: string
  disabled?: boolean
  title?: string
}

// A row of mutually exclusive buttons (design system SegmentedControl).
export function SegmentedControl<Value extends string>(props: {
  label: string
  value: Value
  options: readonly SegmentedOption<Value>[]
  onChange: (value: Value) => void
}) {
  return (
    <div className="minimal-segmented" role="group" aria-label={props.label}>
      {props.options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === props.value}
          disabled={option.disabled}
          title={option.title}
          onClick={() => {
            if (option.value !== props.value) props.onChange(option.value)
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
