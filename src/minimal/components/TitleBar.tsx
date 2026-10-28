import type { ComponentType } from 'react'
import {
  IconFolderOpen,
  IconLayoutColumns,
  IconLayoutRows,
  IconLink,
  IconSquareHalf,
  type IconProps,
} from '@tabler/icons-react'
import { IS_MAC, withShortcut } from '../lib/platform'

// The window title bar (design system TitleBar): the app name and the layout
// actions people reach for most, acting on the focused split. On macOS the
// window has no native title bar (electron/main.ts), so the whole bar is a
// drag region with the traffic lights inset at its left; buttons opt out.
// Labels and shortcuts match the native menu in electron/main.ts.

function TitleBarButton(props: {
  icon: ComponentType<IconProps>
  label: string
  accelerator?: string
  disabledHint?: string
  disabled?: boolean
  pressed?: boolean
  onClick: () => void
}) {
  const title = props.disabled && props.disabledHint
    ? props.disabledHint
    : withShortcut(props.label, props.accelerator)
  return (
    <button
      type="button"
      className={`minimal-icon-button${props.pressed ? ' selected' : ''}`}
      aria-label={props.label}
      aria-pressed={props.pressed}
      title={title}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <props.icon aria-hidden="true" size={16} stroke={1.6} />
    </button>
  )
}

export function TitleBar(props: {
  hasImage: boolean
  canLink: boolean
  synchronized: boolean
  onSplitRight: () => void
  onSplitBelow: () => void
  onMirror: () => void
  onToggleSynchronized: () => void
  onOpenImage: () => void
}) {
  return (
    <header className={`minimal-titlebar${IS_MAC ? ' inset' : ''}`}>
      <div className="minimal-titlebar-main">
        {/* {IS_MAC && <span className="minimal-titlebar-title">WSI Viewer</span>} */}
        <nav className="minimal-titlebar-actions" aria-label="Layout">
          <TitleBarButton
            icon={IconLayoutColumns}
            label="Split Right"
            accelerator={'CmdOrCtrl+\\'}
            onClick={props.onSplitRight}
          />
          <TitleBarButton
            icon={IconLayoutRows}
            label="Split Below"
            accelerator={'CmdOrCtrl+Shift+\\'}
            onClick={props.onSplitBelow}
          />
          <TitleBarButton
            icon={IconSquareHalf}
            label="Mirror to New Pane"
            accelerator="CmdOrCtrl+Shift+M"
            disabled={!props.hasImage}
            disabledHint="Open an image to mirror it"
            onClick={props.onMirror}
          />
          <TitleBarButton
            icon={IconLink}
            label="Synchronize Movement"
            disabled={!props.canLink}
            disabledHint="Open images in two splits to move them together"
            pressed={props.synchronized}
            onClick={props.onToggleSynchronized}
          />
        </nav>
      </div>
      {/* Sits over the tool rail column, so the button lines up with the
          rail's buttons below it. */}
      <div className="minimal-titlebar-rail">
        <TitleBarButton
          icon={IconFolderOpen}
          label="Open Image…"
          accelerator="CmdOrCtrl+O"
          onClick={props.onOpenImage}
        />
      </div>
    </header>
  )
}
