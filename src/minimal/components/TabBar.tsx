import type { DragEvent } from 'react'
import { IconDots, IconPlus, IconTarget, IconX } from '@tabler/icons-react'
import { withShortcut } from '../lib/platform'

// The bar above one split (design system TabBar). A split shows one image
// today, so it holds at most one tab; the tab is the split's drag handle
// (the slide itself never is, that would steal Viv's pan gesture). The
// accent marker on the focused split's tab is the only "which split is
// active" signal: splits have no borders.
export function TabBar(props: {
  fileName: string | null
  loading: boolean
  focused: boolean
  // Shown only while there is something to match against.
  anchor: boolean
  dragging: boolean
  menuOpen: boolean
  onTabDragStart: (event: DragEvent) => void
  onTabDragEnd: () => void
  onCloseImage: () => void
  onOpenImage: () => void
  onOpenMenu: (anchor: HTMLElement) => void
}) {
  const hasTab = props.fileName !== null || props.loading
  const name = props.fileName ?? 'Opening image…'
  return (
    <div
      className={`minimal-tabbar${props.focused ? ' is-focused' : ''}`}
      role="tablist"
      aria-label="Images in this split"
    >
      {hasTab && (
        <div
          className={[
            'minimal-tab',
            'is-active',
            props.dragging ? 'is-dragging' : '',
          ].filter(Boolean).join(' ')}
          role="tab"
          aria-selected="true"
          title={`${name}\nDrag to move this split`}
          draggable
          onDragStart={props.onTabDragStart}
          onDragEnd={props.onTabDragEnd}
        >
          {props.anchor && (
            <IconTarget
              className="minimal-tab-anchor"
              aria-label="View anchor"
              size={12}
              stroke={1.6}
            />
          )}
          <span className="name" aria-live="polite">{name}</span>
          {props.fileName !== null && (
            <button
              type="button"
              className="minimal-icon-button minimal-tab-close"
              aria-label={`Close ${props.fileName}`}
              title={withShortcut('Close Image', 'CmdOrCtrl+W')}
              onClick={props.onCloseImage}
            >
              <IconX aria-hidden="true" size={12} stroke={1.6} />
            </button>
          )}
        </div>
      )}
      <button
        type="button"
        className="minimal-icon-button minimal-tabbar-add"
        aria-label="Open image in this split"
        title={hasTab
          ? 'Open an image in this split (replaces this one)'
          : withShortcut('Open Image…', 'CmdOrCtrl+O')}
        disabled={props.loading}
        onClick={props.onOpenImage}
      >
        <IconPlus aria-hidden="true" size={14} stroke={1.6} />
      </button>
      <button
        type="button"
        className={`minimal-icon-button minimal-tabbar-more${props.menuOpen ? ' selected' : ''}`}
        aria-label="Split menu"
        aria-haspopup="menu"
        aria-expanded={props.menuOpen}
        title="Split menu"
        onClick={(event) => props.onOpenMenu(event.currentTarget)}
      >
        <IconDots aria-hidden="true" size={14} stroke={1.6} />
      </button>
    </div>
  )
}
