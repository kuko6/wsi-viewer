import { useEffect, useMemo, useRef, useState } from 'react'
import {
  IconChevronLeft,
  IconEye,
  IconEyeOff,
  IconFileImport,
  IconPlus,
  IconSearch,
  IconTrash,
} from '@tabler/icons-react'
import { hexToRgb, rgbToHex } from '../../lib/color'
import {
  ANNOTATION_PRESET_COLORS,
  classColorFor,
  type AnnotationGroupColorMode,
  type Rgb,
} from '../model/annotationDisplay'
import type {
  AnnotationDisplayActions,
  AnnotationGroupView,
} from '../useAnnotationDisplay'
import { CELL_CLASS_FILE_ACCEPT } from '../lib/imageFileAccept'
import { useNameTooltip } from '../useNameTooltip'
import { SegmentedControl, type SegmentedOption } from './SegmentedControl'
import { Slider } from './Slider'

// Long class lists get a search field, and very long ones are cut with an
// explicit "Show N more" row rather than silently.
const CLASS_SEARCH_THRESHOLD = 12
const CLASS_LIST_LIMIT = 64

function sameColor(left: Rgb, right: Rgb) {
  return left[0] === right[0] && left[1] === right[1] && left[2] === right[2]
}

function countLabel(count: number, singular: string, plural = `${singular}s`) {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`
}

function groupSummary(view: AnnotationGroupView): string {
  const total = view.memberCount
  if (view.group.kind === 'model') {
    return `${countLabel(total, 'nucleus', 'nuclei')} found across the whole image`
  }
  if (view.group.kind === 'smart') {
    return `${countLabel(total, 'annotation')} from Smart Click`
  }
  if (view.group.kind === 'manual') return countLabel(total, 'annotation')
  const classCount = view.classes.filter((entry) => entry.count > 0).length
  return [
    view.cellCount > 0 ? countLabel(view.cellCount, 'cell') : null,
    view.nucleusCount > 0 ? countLabel(view.nucleusCount, 'nucleus', 'nuclei') : null,
    view.hasClasses ? countLabel(classCount, 'class', 'classes') : null,
  ].filter(Boolean).join(' / ')
}

// One color row: the preset swatches plus a custom color well.
function ColorSetting(props: {
  label: string
  value: Rgb
  onPick: (color: Rgb) => void
}) {
  const { label, onPick, value } = props
  const customColor = !ANNOTATION_PRESET_COLORS.some((preset) =>
    sameColor(preset.color, value),
  )
  return (
    <div className="app-setting">
      <span>{label}</span>
      <div className="app-color-presets" role="group" aria-label={label}>
        {ANNOTATION_PRESET_COLORS.map((preset) => (
          <button
            key={preset.name}
            type="button"
            style={{ background: rgbToHex(preset.color) }}
            aria-label={preset.name}
            title={preset.name}
            aria-pressed={sameColor(preset.color, value)}
            onClick={() => onPick(preset.color)}
          />
        ))}
        <label
          className={`custom${customColor ? ' selected' : ''}`}
          title="Custom color…"
          style={customColor ? { background: rgbToHex(value) } : undefined}
        >
          {!customColor && <IconPlus aria-hidden="true" size={10} />}
          <input
            type="color"
            value={rgbToHex(value)}
            aria-label={`Custom ${label.toLowerCase()} color`}
            onChange={(event) => onPick(hexToRgb(event.currentTarget.value))}
          />
        </label>
      </div>
    </div>
  )
}

// How one annotation group looks in this split (design system
// AnnotationDisplaySettings). It replaces the annotation list in the same
// drawer, macOS System Settings style; the back link or Escape returns.
export function AnnotationDisplaySettings(props: {
  view: AnnotationGroupView
  actions: AnnotationDisplayActions
  onBack: () => void
  onDeleteGroup: () => void
  deleteDisabled?: boolean
  // Imported groups: Import classes… and its outcome, which would otherwise
  // only show in the list this view replaces.
  importing?: boolean
  importError?: string | null
  importNotice?: string | null
  onImportClasses?: (file: File) => void
}) {
  const { actions, onBack, view } = props
  const { display, group } = view
  const imported = group.kind === 'imported'
  const model = group.kind === 'model'
  const visible = !display.hidden
  const setVisible = (next: boolean) => actions.setGroupVisible(group.key, next)
  const backRef = useRef<HTMLButtonElement>(null)
  const classFileRef = useRef<HTMLInputElement>(null)
  const [classQuery, setClassQuery] = useState('')
  const [showAllClasses, setShowAllClasses] = useState(false)
  const classNameTooltip = useNameTooltip()

  useEffect(() => {
    backRef.current?.focus()
  }, [])

  // Capture before the drawer's global Escape handler, which would otherwise
  // close the whole Annotations surface instead of stepping back one level.
  // Text fields, open menus and the drawing toolbar's popovers keep their own
  // Escape behavior.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target
      if (
        target instanceof HTMLInputElement && target.type !== 'range' &&
        target.type !== 'color'
      ) {
        return
      }
      if (
        target instanceof Element &&
        target.closest('[role="menu"], .app-annotation-toolbar')
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      onBack()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [onBack])

  const colorOptions: readonly SegmentedOption<AnnotationGroupColorMode>[] = imported
    ? [
        { value: 'single', label: 'One color' },
        {
          value: 'class',
          label: 'Class',
          disabled: !view.hasClasses,
          title: view.hasClasses
            ? 'Color each cell by its classification'
            : 'This file has no classes. Import classes… adds them from a file.',
        },
        {
          value: 'unique',
          label: 'Per cell',
          title: 'Give touching cells different colors',
        },
      ]
    : model
    ? [
        { value: 'single', label: 'One color' },
        {
          value: 'unique',
          label: 'Per nucleus',
          title: 'Give neighboring nuclei different colors',
        },
      ]
    : [
        { value: 'single', label: 'One color' },
        {
          value: 'own',
          label: 'Own colors',
          title: 'Use the color each annotation got from its row',
        },
      ]

  const filteredClasses = useMemo(() => {
    const query = classQuery.trim().toLowerCase()
    return query
      ? view.classes.filter((entry) => entry.name.toLowerCase().includes(query))
      : view.classes
  }, [classQuery, view.classes])
  const shownClasses = showAllClasses
    ? filteredClasses
    : filteredClasses.slice(0, CLASS_LIST_LIMIT)
  const remainingClasses = filteredClasses.length - shownClasses.length
  const hasEditedClasses = Object.keys(display.classColors).length > 0
  const total = view.memberCount
  // Imported cells with nuclei pick One color for each; nuclei of a file
  // shown alone ("Nuclei" under Show) still use the nucleus color.
  const paired = imported && view.cellCount > 0 && view.nucleusCount > 0

  return (
    <div className="app-tool-panel app-display-settings">
      <header className="app-tool-heading">
        <button
          ref={backRef}
          type="button"
          className="app-display-back"
          title="Back to annotations (Escape)"
          onClick={onBack}
        >
          <IconChevronLeft aria-hidden="true" size={12} />
          Annotations
        </button>
        <div className="top">
          <h2 id="app-annotation-list-tools-title" title={group.label}>
            {group.label}
          </h2>
        </div>
        <p className="sub">{groupSummary(view)}</p>
      </header>
      <div className="app-display-settings-body">
        <div className="app-settings">
          {imported && view.cellCount > 0 && view.nucleusCount > 0 && (
            <div className="app-setting">
              <span>Show</span>
              <SegmentedControl
                label="Show"
                value={display.show}
                options={[
                  { value: 'cell', label: 'Cells' },
                  { value: 'nucleus', label: 'Nuclei' },
                  { value: 'both', label: 'Both' },
                ]}
                onChange={(show) => actions.updateGroup(group.key, { show })}
              />
            </div>
          )}
          <div className="app-setting">
            <span>Style</span>
            <SegmentedControl
              label="Style"
              value={display.style}
              options={[
                { value: 'outline', label: 'Outline' },
                { value: 'filled', label: 'Filled' },
              ]}
              onChange={(style) => actions.updateGroup(group.key, { style })}
            />
          </div>
          <div className="app-setting">
            <span>Opacity</span>
            <Slider
              label="Opacity"
              value={Math.round(display.opacity * 100)}
              unit="%"
              onChange={(value) =>
                actions.updateGroup(group.key, { opacity: value / 100 })}
            />
          </div>
          <div className="app-setting">
            <span>Color by</span>
            <SegmentedControl
              label="Color by"
              value={view.colorBy}
              options={colorOptions}
              onChange={(colorBy) => actions.updateGroup(group.key, { colorBy })}
            />
          </div>
          {view.colorBy === 'single' && (paired ? (
            <>
              {display.show !== 'nucleus' && (
                <ColorSetting
                  label="Cells"
                  value={display.color}
                  onPick={(color) =>
                    actions.updateGroup(group.key, { colorBy: 'single', color })}
                />
              )}
              {display.show !== 'cell' && (
                <ColorSetting
                  label="Nuclei"
                  value={display.nucleusColor}
                  onPick={(nucleusColor) =>
                    actions.updateGroup(group.key, { colorBy: 'single', nucleusColor })}
                />
              )}
            </>
          ) : (
            <ColorSetting
              label="Color"
              value={display.color}
              onPick={(color) =>
                actions.updateGroup(group.key, { colorBy: 'single', color })}
            />
          ))}
          {!imported && !model && view.colorBy === 'single' && (
            <p className="app-setting-hint">
              Shows all {countLabel(total, 'annotation')} in this color in this
              split. Own colors shows the color each one got from its row.
            </p>
          )}
        </div>
        {imported && props.onImportClasses && (
          <div className="app-settings">
            <div className="app-setting">
              <span>Classes</span>
              <input
                ref={classFileRef}
                type="file"
                accept={CELL_CLASS_FILE_ACCEPT}
                className="app-file-input"
                aria-label="Choose class file"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0]
                  event.currentTarget.value = ''
                  if (file) props.onImportClasses?.(file)
                }}
              />
              <button
                type="button"
                className="app-button compact"
                title="Set each cell's class from a CSV or JSON file that lists cell IDs and class names"
                disabled={props.importing}
                onClick={() => classFileRef.current?.click()}
              >
                <IconFileImport aria-hidden="true" size={14} />
                {props.importing ? 'Importing…' : 'Import classes…'}
              </button>
            </div>
            {props.importError && (
              <p className="app-inline-error" role="alert">{props.importError}</p>
            )}
            {props.importNotice && (
              <p className="app-inline-notice" role="status">{props.importNotice}</p>
            )}
          </div>
        )}
        {view.colorBy === 'class' && (
          <section className="app-class-section" aria-label="Classes">
            <div className="app-class-head">
              <strong>Classes</strong>
              <span>
                <button
                  type="button"
                  className="app-link"
                  disabled={display.hiddenClasses.size === 0}
                  onClick={() => actions.showAllClasses(group.key)}
                >
                  Show all
                </button>
                <button
                  type="button"
                  className="app-link"
                  disabled={display.hiddenClasses.size >= view.classes.length}
                  onClick={() => actions.hideAllClasses(group.key)}
                >
                  Hide all
                </button>
                <button
                  type="button"
                  className="app-link"
                  disabled={!hasEditedClasses}
                  onClick={() => actions.resetClassColors(group.key)}
                >
                  Reset colors
                </button>
              </span>
            </div>
            {view.classes.length > CLASS_SEARCH_THRESHOLD && (
              <label className="app-search app-class-search">
                <IconSearch aria-hidden="true" size={14} />
                <input
                  type="search"
                  placeholder="Find a class…"
                  aria-label="Find a class"
                  value={classQuery}
                  onChange={(event) => setClassQuery(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape') return
                    // First Escape clears the query, the next steps back.
                    event.preventDefault()
                    event.stopPropagation()
                    if (classQuery) setClassQuery('')
                    else onBack()
                  }}
                />
              </label>
            )}
            <ul className="app-class-list">
              {shownClasses.map((entry) => {
                const hidden = display.hiddenClasses.has(entry.key)
                const color = classColorFor(display, entry)
                const edited = entry.key in display.classColors
                return (
                  <li
                    key={entry.key}
                    className={`app-class-row${hidden ? ' is-hidden' : ''}`}
                  >
                    <label
                      className="app-class-swatch"
                      title={`Change color of ${entry.name}`}
                      // The dot is drawn from currentColor (app.css).
                      style={{ color: rgbToHex(color) }}
                    >
                      <input
                        type="color"
                        value={rgbToHex(color)}
                        aria-label={`Color of ${entry.name}`}
                        onChange={(event) =>
                          actions.setClassColor(
                            group.key,
                            entry.key,
                            hexToRgb(event.currentTarget.value),
                          )}
                      />
                    </label>
                    <span
                      className="name"
                      onMouseEnter={(event) => {
                        const name = event.currentTarget
                        classNameTooltip.show({
                          row: name.closest('li') ?? name,
                          name,
                          text: entry.name,
                        })
                      }}
                      onMouseLeave={classNameTooltip.hide}
                      onMouseDown={classNameTooltip.hide}
                      onWheel={classNameTooltip.hide}
                    >
                      {entry.name}
                      {edited && <span className="edited">edited</span>}
                    </span>
                    <span className="count">{entry.count.toLocaleString()}</span>
                    <button
                      type="button"
                      className="app-icon-button"
                      aria-label={`${hidden ? 'Show' : 'Hide'} ${entry.name}`}
                      title={`${hidden ? 'Show' : 'Hide'} (⌥ click to show only this class)`}
                      onClick={(event) =>
                        event.altKey
                          ? actions.isolateClass(group.key, entry.key)
                          : actions.setClassVisible(group.key, entry.key, hidden)}
                    >
                      {hidden ? (
                        <IconEyeOff aria-hidden="true" size={14} />
                      ) : (
                        <IconEye aria-hidden="true" size={14} />
                      )}
                    </button>
                  </li>
                )
              })}
              {remainingClasses > 0 && (
                <li>
                  <button
                    type="button"
                    className="app-class-more"
                    onClick={() => setShowAllClasses(true)}
                  >
                    Show {remainingClasses.toLocaleString()} more
                  </button>
                </li>
              )}
              {filteredClasses.length === 0 && (
                <li className="app-list-empty">No classes match</li>
              )}
            </ul>
            {classNameTooltip.element}
          </section>
        )}
      </div>
      <footer className="app-tool-footer">
        <button type="button" onClick={() => setVisible(!visible)}>
          {visible ? (
            <IconEyeOff aria-hidden="true" size={14} />
          ) : (
            <IconEye aria-hidden="true" size={14} />
          )}
          <span>{visible ? 'Hide group' : 'Show group'}</span>
        </button>
        <button
          type="button"
          className="danger"
          title={model ? 'This cannot be undone' : 'Undo can restore them'}
          disabled={props.deleteDisabled}
          onClick={props.onDeleteGroup}
        >
          <IconTrash aria-hidden="true" size={14} />
          <span>
            {model
              ? 'Clear nuclei…'
              : imported
              ? 'Remove group…'
              : `Delete all ${total.toLocaleString()}`}
          </span>
        </button>
      </footer>
    </div>
  )
}
