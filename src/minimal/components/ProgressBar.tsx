// A 6px progress bar (design system wsi-progress). `value` is 0 to 1; null
// draws the indeterminate variant for work with no measurable progress, such
// as one Smart Click inference.
export function ProgressBar(props: { value: number | null; label: string }) {
  const value = props.value === null
    ? null
    : Math.max(0, Math.min(1, props.value))
  return (
    <div
      className={`minimal-progress${value === null ? ' indeterminate' : ''}`}
      role="progressbar"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === null ? undefined : Math.round(value * 100)}
    >
      <span style={value === null ? undefined : { width: `${value * 100}%` }} />
    </div>
  )
}
