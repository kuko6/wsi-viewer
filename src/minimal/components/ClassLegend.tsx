import { IconX } from '@tabler/icons-react'
import {
  classColorFor,
  type AnnotationClassSummary,
  type AnnotationGroupDisplay,
} from '../model/annotationDisplay'

// A key in the split's bottom-left corner (.minimal-stage-corner, under the
// measurements card) saying which color means which class, so a slide on a
// shared screen or in a screenshot explains itself.
// Clicking a row toggles that class, like its eye in the display settings.
export function ClassLegend(props: {
  groupLabel: string
  display: AnnotationGroupDisplay
  classes: readonly AnnotationClassSummary[]
  onToggleClass: (classKey: string, visible: boolean, isolate: boolean) => void
  onClose: () => void
}) {
  return (
    <section
      className="minimal-corner-card minimal-class-legend"
      aria-label={`Legend for ${props.groupLabel}`}
    >
      <header className="minimal-corner-card-head">
        <div className="title">
          <h2 title={props.groupLabel}>{props.groupLabel}</h2>
          <p>Colored by class</p>
        </div>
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
              >
                <i style={{ background: `rgb(${r} ${g} ${b})` }} aria-hidden="true" />
                <span className="name">{entry.name}</span>
                <span className="count">{entry.count.toLocaleString()}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
