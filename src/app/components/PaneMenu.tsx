import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import type { PaneActions, SegmentationMode } from '../../types'
import type { DisplayTypeOption } from '../lib/displayTypeOptions'
import type { DisplayType } from '../useChannels'
import type { PaneCommandState } from '../model/paneCommands'
import { usePaneWindow } from '../paneWindow'
import {
  IconPolygon,
  IconCheck,
  IconMaximize,
  IconChevronRight,
  IconFileImport,
  IconFolderOpen,
  IconLayoutColumns,
  IconLayoutRows,
  IconLink,
  IconListDetails,
  IconPictureInPictureOff,
  IconPictureInPictureOn,
  IconSquareX,
  IconTarget,
  IconZoomCheck,
  IconX,
  type IconProps,
  IconSquareHalf,
} from '@tabler/icons-react'

type IconComponent = ComponentType<IconProps>

// The Segmentation submenu's Show choices, in the settings' order. The
// submenu names what they refer to, so the last one is just "Both".
const SEGMENTATION_SHOW_OPTIONS: readonly { value: SegmentationMode; label: string }[] = [
  { value: 'cell', label: 'Cells' },
  { value: 'nucleus', label: 'Nuclei' },
  { value: 'both', label: 'Both' },
]

// How long the submenu stays open once the pointer leaves its row or the
// submenu, so a diagonal path toward it over the rows below does not close it.
const SUBMENU_CLOSE_DELAY_MS = 300
// The submenu overlaps the menu's edge by this much, as native submenus do.
const SUBMENU_OVERLAP = 4
// The least room kept to the window's edges (PaneMenuPopup's MENU_GUTTER).
const SUBMENU_GUTTER = 8

// Keeps unchecked radio rows aligned with the checked one.
function IconBlank(props: IconProps) {
  return <span className="app-icon-blank" aria-hidden={props['aria-hidden']} />
}

function PaneMenuItem(props: {
  icon: IconComponent
  label: string
  contextMenu: boolean
  disabled?: boolean
  destructive?: boolean
  active?: boolean
  checked?: boolean
  radio?: boolean
  title?: string
  onClick: () => void
}) {
  const checkable = props.checked !== undefined
  return (
    <button
      type="button"
      className={[
        'app-pane-action',
        props.destructive ? 'destructive' : '',
        props.active ? 'active' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      disabled={props.disabled}
      role={
        props.contextMenu
          ? props.radio
            ? 'menuitemradio'
            : checkable
              ? 'menuitemcheckbox'
              : 'menuitem'
          : undefined
      }
      aria-checked={
        props.contextMenu && checkable ? props.checked : undefined
      }
      aria-pressed={
        !props.contextMenu && checkable ? props.checked : undefined
      }
      tabIndex={props.contextMenu ? -1 : undefined}
      title={props.title}
      onClick={props.onClick}
    >
      <props.icon aria-hidden="true" size={14} />
      <span className="name">{props.label}</span>
    </button>
  )
}

type SegmentationOption = {
  show?: SegmentationMode | null
  filled: boolean
  hidden: boolean
  onShowChange: (show: SegmentationMode) => void
  onFilledChange: (filled: boolean) => void
  onHiddenChange: (hidden: boolean) => void
}

// The context menu's Segmentation row and the submenu it opens beside the
// menu, as a native submenu works: it opens on hover, click or Right arrow,
// focuses its first item from the keyboard, and closes on Left arrow or
// Escape (back to the row), when focus moves to another row, or shortly
// after the pointer leaves it. The submenu is fixed rather than absolute so
// the menu's scrolling list does not clip it, and it stays inside the menu's
// element, so PaneMenuPopup treats clicks in it as clicks in the menu.
function SegmentationSubmenu(props: {
  segmentation: SegmentationOption
  runAction: (action: () => void) => void
}) {
  const { segmentation, runAction } = props
  // The pane's window: the main one, or the floating window it is in.
  const paneWindow = usePaneWindow()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const submenuRef = useRef<HTMLDivElement>(null)
  const closeTimerRef = useRef<number | null>(null)
  // Set when the keyboard opened the submenu: focus its first item once placed.
  const focusFirstRef = useRef(false)
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

  const cancelClose = () => {
    if (closeTimerRef.current === null) return
    window.clearTimeout(closeTimerRef.current)
    closeTimerRef.current = null
  }
  const close = (focusTrigger: boolean) => {
    cancelClose()
    // Closing with focus inside would drop it on the body, where the menu's
    // keys no longer reach; hand it back to the row instead.
    if (focusTrigger || submenuRef.current?.contains(paneWindow.document.activeElement)) {
      triggerRef.current?.focus()
    }
    setOpen(false)
  }
  const scheduleClose = () => {
    cancelClose()
    closeTimerRef.current = window.setTimeout(() => close(false), SUBMENU_CLOSE_DELAY_MS)
  }
  const openSubmenu = (focusFirst: boolean) => {
    cancelClose()
    focusFirstRef.current = focusFirst
    if (open) {
      if (focusFirst) submenuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
      return
    }
    setPosition(null)
    setOpen(true)
  }

  useEffect(() => {
    const timer = closeTimerRef
    return () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    }
  }, [])

  // Right of the menu, or left of it without room there, with the first item
  // level with the row. Runs before paint, so the submenu never shows unplaced.
  useLayoutEffect(() => {
    if (!open || position) return
    const trigger = triggerRef.current
    const submenu = submenuRef.current
    if (!trigger || !submenu) return
    const row = trigger.getBoundingClientRect()
    const menu = (trigger.closest('[role="menu"]') ?? trigger).getBoundingClientRect()
    const box = submenu.getBoundingClientRect()
    const firstItemOffset =
      (submenu.firstElementChild?.getBoundingClientRect().top ?? box.top) - box.top
    const rightSide = menu.right - SUBMENU_OVERLAP
    const left = rightSide + box.width + SUBMENU_GUTTER <= paneWindow.innerWidth
      ? rightSide
      : Math.max(SUBMENU_GUTTER, menu.left + SUBMENU_OVERLAP - box.width)
    const top = Math.max(
      SUBMENU_GUTTER,
      Math.min(row.top - firstItemOffset, paneWindow.innerHeight - box.height - SUBMENU_GUTTER),
    )
    setPosition({ left, top })
  }, [open, paneWindow, position])

  useEffect(() => {
    if (!open || !position || !focusFirstRef.current) return
    focusFirstRef.current = false
    submenuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [open, position])

  // Focus leaving both the row and the submenu (Up or Down arrow to another
  // row) closes it.
  const onBlur = (event: ReactFocusEvent) => {
    const next = event.relatedTarget
    if (
      next instanceof Node &&
      (triggerRef.current?.contains(next) || submenuRef.current?.contains(next))
    ) {
      return
    }
    if (open) close(false)
  }

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowRight') return
    event.preventDefault()
    event.stopPropagation()
    openSubmenu(true)
  }

  // Up, Down, Home and End move within the submenu; the menu's own handler
  // must not see them, or they would move through the whole menu.
  const onSubmenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close(true)
      return
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    event.stopPropagation()
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
    )
    if (items.length === 0) return
    const current = items.indexOf(paneWindow.document.activeElement as HTMLButtonElement)
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : event.key === 'ArrowDown'
            ? (current + 1) % items.length
            : (current - 1 + items.length) % items.length
    items[next]?.focus()
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`app-pane-action${open ? ' is-open' : ''}`}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? 'app-pane-segmentation-menu' : undefined}
        tabIndex={-1}
        // Only ever opens: hovering has usually opened the submenu already,
        // so a toggle here would close it under the click that reached for it.
        // A click from the keyboard (Enter, Space) has no pointer detail and
        // moves focus into the submenu.
        onClick={(event) => openSubmenu(event.detail === 0)}
        onKeyDown={onTriggerKeyDown}
        onBlur={onBlur}
        onPointerEnter={() => openSubmenu(false)}
        onPointerLeave={scheduleClose}
      >
        <IconPolygon aria-hidden="true" size={14} />
        <span className="name">Segmentation</span>
        {segmentation.hidden && <span className="detail">Hidden</span>}
        <IconChevronRight aria-hidden="true" size={14} className="chevron" />
      </button>
      {open && (
        <div
          ref={submenuRef}
          id="app-pane-segmentation-menu"
          className="app-pane-submenu"
          role="menu"
          aria-label="Segmentation"
          style={position ?? { visibility: 'hidden' }}
          onKeyDown={onSubmenuKeyDown}
          onBlur={onBlur}
          onPointerEnter={cancelClose}
          onPointerLeave={scheduleClose}
        >
          {segmentation.show !== undefined && (
            <>
              {SEGMENTATION_SHOW_OPTIONS.map((option) => (
                <PaneMenuItem
                  key={option.value}
                  contextMenu
                  icon={option.value === segmentation.show ? IconCheck : IconBlank}
                  label={option.label}
                  radio
                  active={option.value === segmentation.show}
                  checked={option.value === segmentation.show}
                  onClick={() => runAction(() => segmentation.onShowChange(option.value))}
                />
              ))}
              <div className="app-menu-sep" role="separator" />
            </>
          )}
          <PaneMenuItem
            contextMenu
            icon={segmentation.filled ? IconCheck : IconBlank}
            label="Filled"
            checked={segmentation.filled}
            onClick={() => runAction(() => segmentation.onFilledChange(!segmentation.filled))}
          />
          <PaneMenuItem
            contextMenu
            icon={segmentation.hidden ? IconCheck : IconBlank}
            label="Hide"
            checked={segmentation.hidden}
            onClick={() => runAction(() => segmentation.onHiddenChange(!segmentation.hidden))}
          />
        </div>
      )}
    </>
  )
}

// A split's actions (design system PaneMenu), from one list: in the Pane
// inspector (`drawer`) and, compact, at the pointer (`context`, through
// PaneMenuPopup) on right click and from the tab bar's split menu.
export function PaneMenu(props: {
  variant: 'drawer' | 'context'
  commands: PaneCommandState
  // Present while a visible group is colored by class in this pane.
  classLegend?: { visible: boolean; onToggle: () => void } | null
  // The pane's imported segmentation, as its display settings have it: which
  // outlines show, whether they are filled, and whether they are hidden.
  // `show` is null while several imports differ, and absent when none has
  // both cells and nuclei. Only the context variant shows it, as a submenu.
  segmentation?: SegmentationOption | null
  // GeoJSON annotations or a segmentation for this split's image; the
  // annotation list's Import does the same.
  importAnnotations?: { disabled: boolean; onImport: () => void } | null
  // The split's view-only pixel type; only the tab bar's split menu passes it.
  displayType?: {
    value: DisplayType
    options: readonly DisplayTypeOption[]
    onChange: (value: DisplayType) => void
  } | null
  onRequestClose: () => void
  actions: PaneActions
}) {
  const contextMenu = props.variant === 'context'
  const { commands } = props
  const classLegend = props.classLegend
  const segmentation = contextMenu ? props.segmentation : null
  const displayType = props.displayType
  const importAnnotations = props.importAnnotations
  const runAction = (action: () => void) => {
    props.onRequestClose()
    action()
  }

  return (
    <div
      className={[
        'app-pane-actions',
        contextMenu ? 'context' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconFolderOpen}
        label="Open image…"
        // A floating window holds one image (see Pane's dropFiles).
        disabled={commands.loading || commands.floating}
        onClick={() => runAction(props.actions.openImage)}
      />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconX}
        label="Close image"
        disabled={!commands.hasImage}
        onClick={() => runAction(props.actions.closeImage)}
      />
      {importAnnotations && (
        <>
          <div className="app-menu-sep" role="separator" />
          <PaneMenuItem
            contextMenu={contextMenu}
            icon={IconFileImport}
            label="Import segmentation…"
            disabled={importAnnotations.disabled}
            title="Import a segmentation or annotations from a GeoJSON file"
            onClick={() => runAction(importAnnotations.onImport)}
          />
        </>
      )}
      <div className="app-menu-sep" role="separator" />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconLayoutColumns}
        label="Split right"
        onClick={() => runAction(props.actions.splitRight)}
      />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconLayoutRows}
        label="Split below"
        onClick={() => runAction(props.actions.splitBelow)}
      />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconSquareHalf}
        label="Mirror pane"
        disabled={!commands.hasImage}
        onClick={() => runAction(props.actions.mirror)}
      />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconMaximize}
        label="Maximize pane"
        disabled={!commands.maximized && !commands.canMaximize}
        // A toggle like Synchronize movement: on, it reads in accent and is
        // checked; the inspector stays open so the change shows beside it.
        active={commands.maximized}
        checked={commands.maximized}
        title={
          commands.maximized
            ? 'Show every split again'
            : commands.canMaximize
              ? 'Fill the window with this split; the others stay as they are'
              : 'Split the window to maximize one pane'
        }
        onClick={
          contextMenu
            ? () => runAction(props.actions.toggleMaximized)
            : props.actions.toggleMaximized
        }
      />
      <PaneMenuItem
        contextMenu={contextMenu}
        // On floats the image out; Off, shown while it floats, brings it back.
        icon={commands.floating ? IconPictureInPictureOff : IconPictureInPictureOn}
        label="Float in new window"
        disabled={!commands.floating && !commands.canFloat}
        active={commands.floating}
        checked={commands.floating}
        title={
          commands.floating
            ? 'Put this image back into the main window'
            : commands.canFloat
              ? 'Move this image into a window of its own'
              : 'Open an image to float it in a new window'
        }
        onClick={() => runAction(props.actions.toggleFloating)}
      />
      <div className="app-menu-sep" role="separator" />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconTarget}
        label={commands.isAnchor ? 'View anchor' : 'Set as view anchor'}
        disabled={!commands.hasImage}
        active={commands.isAnchor}
        checked={commands.isAnchor}
        title="Use this pane as the source for one-shot view matching"
        onClick={() => runAction(props.actions.setAnchor)}
      />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconZoomCheck}
        label="Match view to anchor"
        disabled={!commands.canLink}
        title="Match the anchor position and zoom while preserving each pane's rotation"
        onClick={() => runAction(props.actions.matchToAnchor)}
      />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconLink}
        label="Synchronize movement"
        disabled={!commands.canLink}
        active={commands.synchronized}
        checked={commands.synchronized}
        title="Move and zoom panes together while preserving their offsets"
        onClick={
          contextMenu
            ? () => runAction(props.actions.toggleSynchronized)
            : props.actions.toggleSynchronized
        }
      />
      {(segmentation || classLegend) && (
        <div className="app-menu-sep" role="separator" />
      )}
      {segmentation && (
        <SegmentationSubmenu segmentation={segmentation} runAction={runAction} />
      )}
      {classLegend && (
        <>
          <PaneMenuItem
            contextMenu={contextMenu}
            icon={IconListDetails}
            label="Show class legend"
            active={classLegend.visible}
            checked={classLegend.visible}
            title="Show which color means which class in this pane"
            onClick={
              contextMenu
                ? () => runAction(classLegend.onToggle)
                : classLegend.onToggle
            }
          />
        </>
      )}
      {displayType && (
        <>
          {/* NOTE: keep commented for now, up to reconsideration */}
          {/* <div className="app-menu-sep" role="separator" /> */}
          {/* <div className="app-menu-heading" role="presentation"> */}
          {/*   Display as */}
          {/* </div> */}
          {/* {displayType.options.map((option) => ( */}
          {/*   <PaneMenuItem */}
          {/*     key={option.value} */}
          {/*     contextMenu={contextMenu} */}
          {/*     icon={option.value === displayType.value ? IconCheck : IconBlank} */}
          {/*     label={option.label} */}
          {/*     radio */}
          {/*     active={option.value === displayType.value} */}
          {/*     checked={option.value === displayType.value} */}
          {/*     title="View only: measurements and segmentation keep the source values" */}
          {/*     onClick={() => */}
          {/*       runAction(() => displayType.onChange(option.value)) */}
          {/*     } */}
          {/*   /> */}
          {/* ))} */}
        </>
      )}
      <div className="app-menu-sep" role="separator" />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconSquareX}
        label="Close pane"
        disabled={!commands.canClosePane}
        destructive
        onClick={() => runAction(props.actions.closePane)}
      />
    </div>
  )
}
