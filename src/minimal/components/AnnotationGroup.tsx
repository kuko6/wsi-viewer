import { useRef } from 'react'
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import {
  IconAdjustmentsHorizontal,
  IconChevronDown,
  IconChevronRight,
  IconEye,
  IconEyeOff,
} from '@tabler/icons-react'
import type { Rgb } from '../model/annotationDisplay'
import { useMinimalNameTooltip } from '../useMinimalNameTooltip'

// How the group is colored at a glance: one ring for a single outline color,
// or up to four overlapping dots for class or per cell colors.
export type AnnotationGroupChips = { ring: Rgb } | { dots: readonly Rgb[] }

const GROUP_TOGGLE_SELECTOR = '.minimal-group-toggle'

function rgbCss([r, g, b]: Rgb) {
  return `rgb(${r} ${g} ${b})`
}

function moveFocus(from: HTMLElement, offset: number) {
  const scope = from.closest('.minimal-annotation-panel')
  if (!scope) return
  const toggles = Array.from(
    scope.querySelectorAll<HTMLButtonElement>(GROUP_TOGGLE_SELECTOR),
  )
  toggles[toggles.indexOf(from as HTMLButtonElement) + offset]?.focus()
}

// The header row of one annotation group or class subgroup (design system
// AnnotationGroup). The eye and display-settings buttons stay hidden until
// hover or keyboard focus so long lists remain calm; a hidden group keeps its
// eye visible so it is obvious how to bring it back.
export function AnnotationGroup(props: {
  groupKey: string
  label: string
  count: number
  chips: AnnotationGroupChips
  open: boolean
  onOpenChange: (open: boolean) => void
  visible: boolean
  // `isolate` is true for an ⌥ click (show only this class).
  onVisibleChange: (visible: boolean, isolate: boolean) => void
  visibilityHint?: string
  settingsOpen?: boolean
  onOpenSettings?: () => void
  // Group specific buttons shown before the eye (the whole image nuclei
  // group's Clear button).
  extraActions?: ReactNode
}) {
  const { label, onOpenChange, onOpenSettings, onVisibleChange, open, visible } = props
  const visibilityLabel = `${visible ? 'Hide' : 'Show'} ${label}`

  const headRef = useRef<HTMLDivElement>(null)
  const nameRef = useRef<HTMLSpanElement>(null)
  const actionsRef = useRef<HTMLSpanElement>(null)
  const nameTooltip = useMinimalNameTooltip()
  const showNameTooltip = () => {
    if (!headRef.current || !nameRef.current) return
    nameTooltip.show({
      row: headRef.current,
      name: nameRef.current,
      text: label,
      // The hover actions cover the end of the row (minimal.css).
      coveredBy: actionsRef.current?.firstElementChild,
    })
  }

  const onToggleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    switch (event.key) {
      case 'ArrowRight':
        if (!open) onOpenChange(true)
        break
      case 'ArrowLeft':
        if (open) onOpenChange(false)
        break
      case 'ArrowDown':
        moveFocus(event.currentTarget, 1)
        break
      case 'ArrowUp':
        moveFocus(event.currentTarget, -1)
        break
      case 'Enter':
        if (!onOpenSettings) return
        onOpenSettings()
        break
      case 'h':
      case 'H':
        onVisibleChange(!visible, false)
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    <div
      className={[
        'minimal-group-head',
        visible ? '' : 'is-hidden',
        props.settingsOpen ? 'settings-open' : '',
      ].filter(Boolean).join(' ')}
      data-group-key={props.groupKey}
      ref={headRef}
    >
      <button
        type="button"
        className="minimal-group-toggle"
        aria-expanded={open}
        // Not a title: its native tooltip would show next to the name tooltip.
        aria-description={onOpenSettings
          ? 'Enter opens display settings, H hides'
          : undefined}
        onClick={() => onOpenChange(!open)}
        onKeyDown={onToggleKeyDown}
        onMouseEnter={showNameTooltip}
        onMouseLeave={nameTooltip.hide}
        onMouseDown={nameTooltip.hide}
        onWheel={nameTooltip.hide}
      >
        {open ? (
          <IconChevronDown aria-hidden="true" size={12} stroke={1.7} />
        ) : (
          <IconChevronRight aria-hidden="true" size={12} stroke={1.7} />
        )}
        <span className="minimal-group-chips" aria-hidden="true">
          {'ring' in props.chips ? (
            <i className="ring" style={{ color: rgbCss(props.chips.ring) }} />
          ) : (
            props.chips.dots.slice(0, 4).map((color, index) => (
              <i key={index} style={{ background: rgbCss(color) }} />
            ))
          )}
        </span>
        <span className="name" ref={nameRef}>{label}</span>
        <span className="count">{props.count.toLocaleString()}</span>
      </button>
      <span className="actions" ref={actionsRef}>
        {props.extraActions}
        <button
          type="button"
          className={`minimal-icon-button${visible ? ' reveal' : ''}`}
          aria-label={visibilityLabel}
          title={props.visibilityHint
            ? `${visible ? 'Hide' : 'Show'} on the slide (${props.visibilityHint})`
            : `${visible ? 'Hide' : 'Show'} on the slide`}
          onClick={(event: MouseEvent) => onVisibleChange(!visible, event.altKey)}
        >
          {visible ? (
            <IconEye aria-hidden="true" size={14} stroke={1.6} />
          ) : (
            <IconEyeOff aria-hidden="true" size={14} stroke={1.6} />
          )}
        </button>
        {onOpenSettings && (
          <button
            type="button"
            className={`minimal-icon-button${props.settingsOpen ? ' selected' : ' reveal'}`}
            aria-label={`Display settings for ${label}`}
            title="Display settings"
            onClick={onOpenSettings}
          >
            <IconAdjustmentsHorizontal aria-hidden="true" size={14} stroke={1.6} />
          </button>
        )}
      </span>
      {nameTooltip.element}
    </div>
  )
}
