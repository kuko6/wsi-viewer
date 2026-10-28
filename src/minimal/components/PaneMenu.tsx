import { useState, type ComponentType } from 'react'
import type { MinimalPaneActions, SegmentationMode } from '../../types'
import type { DisplayTypeOption } from '../lib/displayTypeOptions'
import type { MinimalDisplayType } from '../useMinimalChannels'
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconFileImport,
  IconFolderOpen,
  IconLayoutColumns,
  IconLayoutRows,
  IconLink,
  IconListDetails,
  IconSquareX,
  IconTarget,
  IconZoomCheck,
  IconX,
  type IconProps,
  IconSquareHalf,
} from '@tabler/icons-react'

type IconComponent = ComponentType<IconProps>

// The Segmentation section's Show choices, in the settings' order.
const SEGMENTATION_SHOW_OPTIONS: readonly { value: SegmentationMode; label: string }[] = [
  { value: 'cell', label: 'Cells' },
  { value: 'nucleus', label: 'Nuclei' },
  { value: 'both', label: 'Cells and nuclei' },
]

// Keeps unchecked radio rows aligned with the checked one.
function IconBlank(props: IconProps) {
  return <span className="minimal-icon-blank" aria-hidden={props['aria-hidden']} />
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
  // Muted text at the row's end: a roll-down row's current choice.
  detail?: string
  // Set on a row that rolls its choices down beneath it instead of acting.
  expanded?: boolean
  // One of those choices, indented under the row's label.
  nested?: boolean
  title?: string
  onClick: () => void
}) {
  const checkable = props.checked !== undefined
  return (
    <button
      type="button"
      className={[
        'minimal-pane-action',
        props.destructive ? 'destructive' : '',
        props.active ? 'active' : '',
        props.nested ? 'nested' : '',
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
      aria-expanded={props.expanded}
      tabIndex={props.contextMenu ? -1 : undefined}
      title={props.title}
      onClick={props.onClick}
    >
      <props.icon aria-hidden="true" size={14} stroke={1.6} />
      <span className="name">{props.label}</span>
      {props.detail && <span className="detail">{props.detail}</span>}
    </button>
  )
}

// A split's actions (design system PaneMenu), from one list: in the Pane
// inspector (`drawer`) and, compact, at the pointer (`context`, through
// PaneMenuPopup) on right click and from the tab bar's split menu.
export function PaneMenu(props: {
  variant: 'drawer' | 'context'
  loading: boolean
  hasImage: boolean
  isAnchor: boolean
  canLink: boolean
  synchronized: boolean
  canClosePane: boolean
  // Present while a visible group is colored by class in this pane.
  classLegend?: { visible: boolean; onToggle: () => void } | null
  // The pane's imported segmentation, as its display settings have it: which
  // outlines show and whether they are filled. `show` is null while several
  // imports differ, and absent when none has both cells and nuclei.
  segmentation?: {
    show?: SegmentationMode | null
    filled: boolean
    onShowChange: (show: SegmentationMode) => void
    onFilledChange: (filled: boolean) => void
  } | null
  // GeoJSON annotations or a segmentation for this split's image; the
  // annotation list's Import does the same.
  importAnnotations?: { disabled: boolean; onImport: () => void } | null
  // The split's view-only pixel type; only the tab bar's split menu passes it.
  displayType?: {
    value: MinimalDisplayType
    options: readonly DisplayTypeOption[]
    onChange: (value: MinimalDisplayType) => void
  } | null
  onRequestClose: () => void
  actions: MinimalPaneActions
}) {
  const contextMenu = props.variant === 'context'
  const classLegend = props.classLegend
  const segmentation = props.segmentation
  // Segmentation's Show rolls its three choices down on demand, so it takes
  // one row of the menu until it is needed.
  const [showChoicesOpen, setShowChoicesOpen] = useState(false)
  const displayType = props.displayType
  const importAnnotations = props.importAnnotations
  const runAction = (action: () => void) => {
    props.onRequestClose()
    action()
  }

  return (
    <div
      className={[
        'minimal-pane-actions',
        contextMenu ? 'context' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconFolderOpen}
        label="Open image…"
        disabled={props.loading}
        onClick={() => runAction(props.actions.openImage)}
      />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconX}
        label="Close image"
        disabled={!props.hasImage}
        onClick={() => runAction(props.actions.closeImage)}
      />
      {importAnnotations && (
        <>
          <div className="minimal-menu-sep" role="separator" />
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
      <div className="minimal-menu-sep" role="separator" />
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
        disabled={!props.hasImage}
        onClick={() => runAction(props.actions.mirror)}
      />
      <div className="minimal-menu-sep" role="separator" />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconTarget}
        label={props.isAnchor ? 'View anchor' : 'Set as view anchor'}
        disabled={!props.hasImage}
        active={props.isAnchor}
        checked={props.isAnchor}
        title="Use this pane as the source for one-shot view matching"
        onClick={() => runAction(props.actions.setAnchor)}
      />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconZoomCheck}
        label="Match view to anchor"
        disabled={!props.canLink}
        title="Match the anchor position and zoom while preserving each pane's rotation"
        onClick={() => runAction(props.actions.matchToAnchor)}
      />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconLink}
        label="Synchronize movement"
        disabled={!props.canLink}
        active={props.synchronized}
        checked={props.synchronized}
        title="Move and zoom panes together while preserving their offsets"
        onClick={
          contextMenu
            ? () => runAction(props.actions.toggleSynchronized)
            : props.actions.toggleSynchronized
        }
      />
      {(segmentation || classLegend) && (
        <div className="minimal-menu-sep" role="separator" />
      )}
      {segmentation && (
        <>
          {segmentation.show !== undefined && (
            <PaneMenuItem
              contextMenu={contextMenu}
              icon={showChoicesOpen ? IconChevronDown : IconChevronRight}
              label="Show"
              detail={SEGMENTATION_SHOW_OPTIONS.find(
                (option) => option.value === segmentation.show,
              )?.label ?? 'Mixed'}
              expanded={showChoicesOpen}
              onClick={() => setShowChoicesOpen((open) => !open)}
            />
          )}
          {segmentation.show !== undefined && showChoicesOpen &&
            SEGMENTATION_SHOW_OPTIONS.map((option) => (
              <PaneMenuItem
                key={option.value}
                contextMenu={contextMenu}
                icon={option.value === segmentation.show ? IconCheck : IconBlank}
                label={option.label}
                radio
                nested
                active={option.value === segmentation.show}
                checked={option.value === segmentation.show}
                onClick={() =>
                  runAction(() => segmentation.onShowChange(option.value))
                }
              />
            ))}
          <PaneMenuItem
            contextMenu={contextMenu}
            icon={segmentation.filled ? IconCheck : IconBlank}
            label="Filled"
            active={segmentation.filled}
            checked={segmentation.filled}
            onClick={() =>
              runAction(() => segmentation.onFilledChange(!segmentation.filled))
            }
          />
        </>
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
          {/* <div className="minimal-menu-sep" role="separator" /> */}
          {/* <div className="minimal-menu-heading" role="presentation"> */}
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
      <div className="minimal-menu-sep" role="separator" />
      <PaneMenuItem
        contextMenu={contextMenu}
        icon={IconSquareX}
        label="Close pane"
        disabled={!props.canClosePane}
        destructive
        onClick={() => runAction(props.actions.closePane)}
      />
    </div>
  )
}
