import { useEffect, useRef, type ComponentType } from 'react'
import { createPortal } from 'react-dom'
import {
  IconChevronLeft,
  IconChevronRight,
  IconColorFilter,
  IconCopy,
  IconFolderOpen,
  IconLayoutColumns,
  IconLayoutRows,
  IconLayoutSidebar,
  IconLink,
  IconSquareX,
  IconTarget,
  IconZoomCheck,
  IconX,
  type IconProps,
} from '@tabler/icons-react'
import type { MinimalChannelControls } from '../useMinimalChannels'
import { ChannelPanel } from './ChannelPanel'

export type MinimalViewerTool = 'pane' | 'channels' | null

type IconComponent = ComponentType<IconProps>

function ToolIcon({ icon: Icon }: { icon: IconComponent }) {
  return <Icon aria-hidden="true" size={19} stroke={1.6} />
}

function PaneAction(props: {
  icon: IconComponent
  label: string
  disabled?: boolean
  destructive?: boolean
  active?: boolean
  pressed?: boolean
  title?: string
  onClick: () => void
}) {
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
      aria-pressed={props.pressed}
      title={props.title}
      onClick={props.onClick}
    >
      <ToolIcon icon={props.icon} />
      <span>{props.label}</span>
    </button>
  )
}

export function MinimalViewerChrome(props: {
  active: boolean
  sessionId: string | null
  fileName: string | null
  loading: boolean
  channels: MinimalChannelControls
  openTool: MinimalViewerTool
  toolDockHidden: boolean
  isAnchor: boolean
  canLink: boolean
  synchronized: boolean
  canClosePane: boolean
  onOpenToolChange: (tool: MinimalViewerTool) => void
  onToolDockHiddenChange: (hidden: boolean) => void
  onOpenImage: () => void
  onCloseImage: () => void
  onSplitRight: () => void
  onSplitBelow: () => void
  onMirror: () => void
  onSetAnchor: () => void
  onMatchToAnchor: () => void
  onToggleSynchronized: () => void
  onClosePane: () => void
}) {
  const lastTriggerRef = useRef<HTMLButtonElement | null>(null)
  const { openTool, onOpenToolChange } = props

  useEffect(() => {
    if (!openTool) return

    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      onOpenToolChange(null)
      requestAnimationFrame(() => lastTriggerRef.current?.focus())
    }
    document.addEventListener('keydown', onDocumentKeyDown)
    return () => {
      document.removeEventListener('keydown', onDocumentKeyDown)
    }
  }, [onOpenToolChange, openTool])

  if (!props.active) return null

  const toggleTool = (
    tool: Exclude<MinimalViewerTool, null>,
    trigger: HTMLButtonElement,
  ) => {
    lastTriggerRef.current = trigger
    props.onOpenToolChange(openTool === tool ? null : tool)
  }
  const runAction = (action: () => void) => {
    props.onOpenToolChange(null)
    action()
  }
  const hasImage = props.sessionId !== null

  return createPortal(
    <div
      className={[
        'minimal-floating-chrome',
        openTool ? 'open' : '',
        props.toolDockHidden ? 'hidden' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {!props.toolDockHidden && openTool === 'pane' && (
        <section
          id="minimal-pane-tools"
          className="minimal-tool-surface minimal-pane-menu"
          role="dialog"
          aria-modal="false"
          aria-labelledby="minimal-pane-tools-title"
        >
          <header className="minimal-tool-heading">
            <div>
              <h2 id="minimal-pane-tools-title">Pane</h2>
              <p>{props.fileName ?? 'Empty pane'}</p>
            </div>
            <button
              type="button"
              className="minimal-tool-close"
              aria-label="Close pane controls"
              onClick={() => props.onOpenToolChange(null)}
            >
              <IconX aria-hidden="true" size={18} stroke={1.6} />
            </button>
          </header>
          <div className="minimal-pane-actions">
            <PaneAction
              icon={IconFolderOpen}
              label="Open image"
              disabled={props.loading}
              onClick={() => runAction(props.onOpenImage)}
            />
            <PaneAction
              icon={IconX}
              label="Close image"
              disabled={!hasImage}
              onClick={() => runAction(props.onCloseImage)}
            />
            <div className="minimal-action-separator" />
            <PaneAction
              icon={IconLayoutColumns}
              label="Split right"
              onClick={() => runAction(props.onSplitRight)}
            />
            <PaneAction
              icon={IconLayoutRows}
              label="Split below"
              onClick={() => runAction(props.onSplitBelow)}
            />
            <PaneAction
              icon={IconCopy}
              label="Mirror pane"
              disabled={!hasImage}
              onClick={() => runAction(props.onMirror)}
            />
            <div className="minimal-action-separator" />
            <PaneAction
              icon={IconTarget}
              label={
                props.isAnchor ? 'Zoom anchor' : 'Set as zoom anchor'
              }
              disabled={!hasImage}
              active={props.isAnchor}
              pressed={props.isAnchor}
              title="Use this pane as the source for one-shot zoom matching"
              onClick={() => runAction(props.onSetAnchor)}
            />
            <PaneAction
              icon={IconZoomCheck}
              label="Match zoom to anchor"
              disabled={!props.canLink}
              title="Match the anchor zoom while preserving each pane's center and rotation"
              onClick={() => runAction(props.onMatchToAnchor)}
            />
            <PaneAction
              icon={IconLink}
              label="Synchronize movement"
              disabled={!props.canLink}
              active={props.synchronized}
              pressed={props.synchronized}
              title="Move and zoom panes together while preserving their offsets"
              onClick={props.onToggleSynchronized}
            />
            <div className="minimal-action-separator" />
            <PaneAction
              icon={IconSquareX}
              label="Close pane"
              disabled={!props.canClosePane}
              destructive
              onClick={() => runAction(props.onClosePane)}
            />
          </div>
        </section>
      )}

      {!props.toolDockHidden && openTool === 'channels' && hasImage && (
        <section
          id="minimal-channel-tools"
          className="minimal-tool-surface minimal-channel-drawer"
          role="dialog"
          aria-modal="false"
          aria-labelledby="minimal-channel-tools-title"
        >
          <ChannelPanel
            controls={props.channels}
            onClose={() => props.onOpenToolChange(null)}
          />
        </section>
      )}

      {props.toolDockHidden ? (
        <button
          type="button"
          className="minimal-edge-reveal"
          aria-label="Show pane tools"
          title="Show tools"
          onClick={() => props.onToolDockHiddenChange(false)}
        >
          <IconChevronLeft aria-hidden="true" size={14} stroke={1.8} />
          {props.synchronized && (
            <span className="minimal-sync-indicator" aria-hidden="true" />
          )}
        </button>
      ) : (
        <nav
          className="minimal-edge-launcher"
          role="toolbar"
          aria-label="Active pane tools"
          aria-orientation="vertical"
        >
          <button
            type="button"
            className={openTool === 'pane' ? 'selected' : ''}
            aria-label={
              props.synchronized
                ? 'Pane controls — movement synchronized'
                : 'Pane controls'
            }
            aria-pressed={openTool === 'pane'}
            aria-expanded={openTool === 'pane'}
            aria-controls="minimal-pane-tools"
            title={
              props.synchronized ? 'Pane · movement synchronized' : 'Pane'
            }
            onClick={(event) => toggleTool('pane', event.currentTarget)}
          >
            <ToolIcon icon={IconLayoutSidebar} />
            {props.synchronized && (
              <span className="minimal-sync-indicator" aria-hidden="true" />
            )}
            <IconChevronLeft
              className="minimal-launcher-chevron"
              aria-hidden="true"
              size={11}
              stroke={1.8}
            />
          </button>
          <button
            type="button"
            className={openTool === 'channels' ? 'selected' : ''}
            disabled={!hasImage}
            aria-label="Channel controls"
            aria-pressed={openTool === 'channels'}
            aria-expanded={openTool === 'channels'}
            aria-controls="minimal-channel-tools"
            title={hasImage ? 'Channels' : 'Open an image to adjust channels'}
            onClick={(event) => toggleTool('channels', event.currentTarget)}
          >
            <ToolIcon icon={IconColorFilter} />
            <IconChevronLeft
              className="minimal-launcher-chevron"
              aria-hidden="true"
              size={11}
              stroke={1.8}
            />
          </button>
          <button
            type="button"
            className="minimal-dock-collapse"
            aria-label="Hide pane tools"
            title="Hide tools"
            onClick={() => {
              props.onOpenToolChange(null)
              props.onToolDockHiddenChange(true)
            }}
          >
            <IconChevronRight aria-hidden="true" size={13} stroke={1.7} />
          </button>
        </nav>
      )}
    </div>,
    document.body,
  )
}
