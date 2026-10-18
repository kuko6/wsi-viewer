import type { ComponentType } from 'react'
import type { MinimalPaneActions } from '../../types'
import type { DisplayTypeOption } from '../lib/displayTypeOptions'
import type { MinimalDisplayType } from '../useMinimalChannels'
import {
  IconCheck,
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

// Keeps unchecked radio rows aligned with the checked one.
function IconBlank(props: IconProps) {
  return <span className="minimal-icon-blank" aria-hidden={props['aria-hidden']} />
}

function PaneOption(props: {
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
        'minimal-pane-action',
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
      <props.icon aria-hidden="true" size={14} stroke={1.6} />
      <span className="name">{props.label}</span>
    </button>
  )
}

export function MinimalPaneOptions(props: {
  variant: 'drawer' | 'context'
  loading: boolean
  hasImage: boolean
  isAnchor: boolean
  canLink: boolean
  synchronized: boolean
  canClosePane: boolean
  // Present while a visible group is colored by class in this pane.
  classLegend?: { visible: boolean; onToggle: () => void } | null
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
      <PaneOption
        contextMenu={contextMenu}
        icon={IconFolderOpen}
        label="Open image…"
        disabled={props.loading}
        onClick={() => runAction(props.actions.openImage)}
      />
      <PaneOption
        contextMenu={contextMenu}
        icon={IconX}
        label="Close image"
        disabled={!props.hasImage}
        onClick={() => runAction(props.actions.closeImage)}
      />
      {importAnnotations && (
        <>
          <div className="minimal-menu-sep" role="separator" />
          <PaneOption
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
      <PaneOption
        contextMenu={contextMenu}
        icon={IconLayoutColumns}
        label="Split right"
        onClick={() => runAction(props.actions.splitRight)}
      />
      <PaneOption
        contextMenu={contextMenu}
        icon={IconLayoutRows}
        label="Split below"
        onClick={() => runAction(props.actions.splitBelow)}
      />
      <PaneOption
        contextMenu={contextMenu}
        icon={IconSquareHalf}
        label="Mirror pane"
        disabled={!props.hasImage}
        onClick={() => runAction(props.actions.mirror)}
      />
      <div className="minimal-menu-sep" role="separator" />
      <PaneOption
        contextMenu={contextMenu}
        icon={IconTarget}
        label={props.isAnchor ? 'View anchor' : 'Set as view anchor'}
        disabled={!props.hasImage}
        active={props.isAnchor}
        checked={props.isAnchor}
        title="Use this pane as the source for one-shot view matching"
        onClick={() => runAction(props.actions.setAnchor)}
      />
      <PaneOption
        contextMenu={contextMenu}
        icon={IconZoomCheck}
        label="Match view to anchor"
        disabled={!props.canLink}
        title="Match the anchor position and zoom while preserving each pane's rotation"
        onClick={() => runAction(props.actions.matchToAnchor)}
      />
      <PaneOption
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
      {classLegend && (
        <>
          <div className="minimal-menu-sep" role="separator" />
          <PaneOption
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
          {/*   <PaneOption */}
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
      <PaneOption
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
