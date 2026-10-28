import { useEffect } from 'react'
import {
  IconChevronDown,
  IconChevronUp,
  IconEye,
  IconEyeOff,
  IconX,
} from '@tabler/icons-react'
import {
  classColorFor,
  type AnnotationClassSummary,
  type AnnotationGroupDisplay,
} from '../model/annotationDisplay'

// A key in the split's bottom-left corner (.minimal-stage-corner, under the
// measurements card) saying which color means which class, so a slide on a
// shared screen or in a screenshot explains itself.
// Clicking a row toggles that class, like its eye in the display settings;
// pointing at a row (or focusing it) picks its class out on the slide.
// The header folds the list away (it stays a one-line card) and can hide or
// show every class at once.
export function ClassLegend(props: {
  groupLabel: string
  display: AnnotationGroupDisplay
  classes: readonly AnnotationClassSummary[]
  collapsed: boolean
  onCollapsedChange: (collapsed: boolean) => void
  onToggleClass: (classKey: string, visible: boolean, isolate: boolean) => void
  // The class under the pointer or keyboard focus, null when none is.
  onHoverClass: (classKey: string | null) => void
  onShowAll: () => void
  onHideAll: () => void
  onClose: () => void
}) {
  const { collapsed, onHoverClass } = props
  // Rows that go away under the pointer (folding the list, closing the
  // legend) never fire mouseleave, so the highlight ends with them.
  useEffect(() => {
    if (collapsed) return
    return () => onHoverClass(null)
  }, [collapsed, onHoverClass])
  const hiddenCount = props.classes.filter((entry) =>
    props.display.hiddenClasses.has(entry.key),
  ).length
  const allHidden = props.classes.length > 0 && hiddenCount === props.classes.length
  const summary = hiddenCount === 0
    ? 'Colored by class'
    : `${hiddenCount.toLocaleString()} of ${props.classes.length.toLocaleString()} classes hidden`
  return (
    <section
      className={`minimal-corner-card minimal-class-legend${props.collapsed ? ' collapsed' : ''}`}
      aria-label={`Legend for ${props.groupLabel}`}
    >
      <header className="minimal-corner-card-head">
        <button
          type="button"
          className="title minimal-class-legend-toggle"
          aria-expanded={!props.collapsed}
          title={props.collapsed ? 'Show the classes' : 'Fold the classes away'}
          onClick={() => props.onCollapsedChange(!props.collapsed)}
        >
          <h2 title={props.groupLabel}>{props.groupLabel}</h2>
          <p>{summary}</p>
        </button>
        <button
          type="button"
          className="minimal-icon-button"
          aria-label={allHidden ? 'Show all classes' : 'Hide all classes'}
          title={allHidden ? 'Show all classes' : 'Hide all classes'}
          onClick={allHidden ? props.onShowAll : props.onHideAll}
        >
          {allHidden
            ? <IconEye aria-hidden="true" size={14} stroke={1.6} />
            : <IconEyeOff aria-hidden="true" size={14} stroke={1.6} />}
        </button>
        <button
          type="button"
          className="minimal-icon-button"
          aria-label={props.collapsed ? 'Expand legend' : 'Collapse legend'}
          aria-expanded={!props.collapsed}
          title={props.collapsed ? 'Show the classes' : 'Fold the classes away'}
          onClick={() => props.onCollapsedChange(!props.collapsed)}
        >
          {props.collapsed
            ? <IconChevronUp aria-hidden="true" size={14} stroke={1.6} />
            : <IconChevronDown aria-hidden="true" size={14} stroke={1.6} />}
        </button>
        <button
          type="button"
          className="minimal-icon-button"
          aria-label="Hide legend"
          title="Hide legend (Show class legend in the pane menu brings it back)"
          onClick={props.onClose}
        >
          <IconX aria-hidden="true" size={14} stroke={1.6} />
        </button>
      </header>
      {!props.collapsed && (
        <ul className="minimal-corner-card-body">
          {props.classes.map((entry) => {
            const hidden = props.display.hiddenClasses.has(entry.key)
            const [r, g, b] = classColorFor(props.display, entry)
            return (
              <li key={entry.key}>
                <button
                  type="button"
                  className={hidden ? 'is-hidden' : undefined}
                  aria-pressed={!hidden}
                  title={`${hidden ? 'Show' : 'Hide'} ${entry.name} (⌥ click to show only this class)`}
                  onClick={(event) =>
                    props.onToggleClass(entry.key, hidden, event.altKey)}
                  onMouseEnter={() => onHoverClass(entry.key)}
                  onMouseLeave={() => onHoverClass(null)}
                  onFocus={() => onHoverClass(entry.key)}
                  onBlur={() => onHoverClass(null)}
                >
                  <i style={{ background: `rgb(${r} ${g} ${b})` }} aria-hidden="true" />
                  <span className="name">{entry.name}</span>
                  <span className="count">{entry.count.toLocaleString()}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
