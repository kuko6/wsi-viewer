import type { ComponentType } from 'react'
import type { MinimalPaneActions } from '../../types'
import {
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

function PaneOption(props: {
  icon: IconComponent
  label: string
  contextMenu: boolean
  disabled?: boolean
  destructive?: boolean
  active?: boolean
  checked?: boolean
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
          ? checkable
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
      <props.icon aria-hidden="true" size={18} stroke={1.6} />
      <span>{props.label}</span>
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
  onRequestClose: () => void
  actions: MinimalPaneActions
}) {
  const contextMenu = props.variant === 'context'
  const classLegend = props.classLegend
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
        label="Open image"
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
      <div className="minimal-action-separator" role="separator" />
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
      <div className="minimal-action-separator" role="separator" />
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
          <div className="minimal-action-separator" role="separator" />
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
      <div className="minimal-action-separator" role="separator" />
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
