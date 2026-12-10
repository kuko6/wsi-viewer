import { useEffect, useRef } from 'react'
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

// A key in the split's bottom-left corner (.app-stage-corner, under the
// measurements card) saying which color means which class, so a slide on a
// shared screen or in a screenshot explains itself.
// Clicking a row toggles that class, like its eye in the display settings;
// double clicking it (or ⌥ clicking) shows only that class, or every class
// again when it already was the only one shown;
// pointing at a row (or focusing it) picks its class out on the slide,
// even a hidden class, so its cells can be found without showing them.
// The header folds the list away (it stays a one-line card) and can hide or
// show every class at once.
export function ClassLegend(props: {
  groupLabel: string
  display: AnnotationGroupDisplay
  classes: readonly AnnotationClassSummary[]
  collapsed: boolean
  onCollapsedChange: (collapsed: boolean) => void
  onToggleClass: (classKey: string, visible: boolean, isolate: boolean) => void
  // Show only this class, judged from `hiddenBefore` (see isolateClass).
  onIsolateClass: (classKey: string, hiddenBefore: ReadonlySet<string>) => void
  // The class under the pointer or keyboard focus, null when none is.
  onHoverClass: (classKey: string | null) => void
  onShowAll: () => void
  onHideAll: () => void
  onClose: () => void
}) {
  const { collapsed, onHoverClass } = props
  // The hidden classes before a row's latest single click. A double click
  // arrives as that click and then a second one (event.detail 2); the first
  // has already toggled the class, so the isolate must be judged from the
  // state before it, or double clicking the only shown class could never
  // bring the rest back. Acting on the second click, rather than waiting
  // out the double click interval, keeps a single click instant.
  const lastClickRef = useRef<{
    classKey: string
    hiddenBefore: ReadonlySet<string>
  } | null>(null)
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
      className={`app-corner-card app-class-legend${props.collapsed ? ' collapsed' : ''}`}
      aria-label={`Legend for ${props.groupLabel}`}
    >
      <header className="app-corner-card-head">
        <button
          type="button"
          className="title app-class-legend-toggle"
          aria-expanded={!props.collapsed}
          title={props.collapsed ? 'Show the classes' : 'Fold the classes away'}
          onClick={() => props.onCollapsedChange(!props.collapsed)}
        >
          <h2 title="Class legend">Class Legend</h2>
          <p>{summary}</p>
        </button>
        <button
          type="button"
          className="app-icon-button"
          aria-label={allHidden ? 'Show all classes' : 'Hide all classes'}
          title={allHidden ? 'Show all classes' : 'Hide all classes'}
          onClick={allHidden ? props.onShowAll : props.onHideAll}
        >
          {allHidden
            ? <IconEye aria-hidden="true" size={14} />
            : <IconEyeOff aria-hidden="true" size={14} />}
        </button>
        <button
          type="button"
          className="app-icon-button"
          aria-label={props.collapsed ? 'Expand legend' : 'Collapse legend'}
          aria-expanded={!props.collapsed}
          title={props.collapsed ? 'Show the classes' : 'Fold the classes away'}
          onClick={() => props.onCollapsedChange(!props.collapsed)}
        >
          {props.collapsed
            ? <IconChevronUp aria-hidden="true" size={14} />
            : <IconChevronDown aria-hidden="true" size={14} />}
        </button>
        <button
          type="button"
          className="app-icon-button"
          aria-label="Hide legend"
          title="Hide legend (Show class legend in the pane menu brings it back)"
          onClick={props.onClose}
        >
          <IconX aria-hidden="true" size={14} />
        </button>
      </header>
      {!props.collapsed && (
        <ul className="app-corner-card-body">
          {props.classes.map((entry) => {
            const hidden = props.display.hiddenClasses.has(entry.key)
            const [r, g, b] = classColorFor(props.display, entry)
            return (
              <li key={entry.key}>
                <button
                  type="button"
                  className={hidden ? 'is-hidden' : undefined}
                  aria-pressed={!hidden}
                  title={`${hidden ? 'Show' : 'Hide'} ${entry.name} (double click to show only this class)`}
                  onClick={(event) => {
                    // Keyboard activation reports detail 0: a plain toggle.
                    if (event.detail === 2 && !event.altKey) {
                      const last = lastClickRef.current
                      lastClickRef.current = null
                      if (last?.classKey === entry.key) {
                        props.onIsolateClass(entry.key, last.hiddenBefore)
                      }
                      return
                    }
                    // A third click and beyond would only flip it again.
                    if (event.detail > 2) return
                    lastClickRef.current = {
                      classKey: entry.key,
                      hiddenBefore: props.display.hiddenClasses,
                    }
                    props.onToggleClass(entry.key, hidden, event.altKey)
                  }}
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
