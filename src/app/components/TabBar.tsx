import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
} from 'react'
import {
  IconDots,
  IconMaximize,
  IconPlus,
  IconTarget,
  IconX,
} from '@tabler/icons-react'
import { MAXIMIZE_PANE_ACCELERATOR, withShortcut } from '../lib/platform'
import { draggedTabId, isTabDrag } from '../usePaneDragAndDrop'

export type TabBarTab = {
  paneId: string
  name: string
  loading: boolean
  // The image could not be opened; the pane shows why.
  failed: boolean
  // No image and nothing happening: an empty split's own pane.
  empty: boolean
}

// Where a dragged tab would land: before the tab whose middle is right of
// the pointer, or at the end.
function insertionIndex(event: DragEvent<HTMLElement>): number {
  const tabs = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'),
  )
  const index = tabs.findIndex((tab) => {
    const bounds = tab.getBoundingClientRect()
    return event.clientX < bounds.left + bounds.width / 2
  })
  return index < 0 ? tabs.length : index
}

// The `…` button that opens a split's menu: at the end of its tab bar, or in
// a floating window's title bar, which has no tabs.
export function SplitMenuButton(props: {
  className?: string
  iconSize: number
  open: boolean
  onOpen: (anchor: HTMLElement) => void
}) {
  return (
    <button
      type="button"
      className={['app-icon-button', props.className, props.open ? 'selected' : '']
        .filter(Boolean)
        .join(' ')}
      aria-label="Split menu"
      aria-haspopup="menu"
      aria-expanded={props.open}
      title="Split menu"
      onClick={(event) => props.onOpen(event.currentTarget)}
    >
      <IconDots aria-hidden="true" size={props.iconSize} />
    </button>
  )
}

// How long the pointer rests on a tab before its full name shows.
const NAME_TOOLTIP_DELAY_MS = 350

// The bar above one split (design system TabBar): one tab per image in the
// split, the front one active. A tab is its image's drag handle (the slide
// itself never is, that would steal Viv's pan gesture): dropped on a tab bar
// it moves there, on a split it joins it or makes a new split. The accent
// marker on the focused split's front tab is the only "which split is
// active" signal: splits have no borders. The bar overlays the slide and is
// translucent until it is used (see .app-tabbar in app.css).
export function TabBar(props: {
  tabs: readonly TabBarTab[]
  // The strip's scroll position, kept by the layout under each tab's pane id.
  scrollMemory: Map<string, number>
  activeTabId: string
  focused: boolean
  // Shown on the front tab only while there is something to match against.
  anchor: boolean
  draggingTabId: string | null
  menuOpen: boolean
  onSelectTab: (paneId: string) => void
  onCloseTab: (paneId: string) => void
  onTabDragStart: (event: DragEvent, paneId: string) => void
  onTabDragEnd: () => void
  // A tab dropped on this bar, to go before the tab at `index`.
  onTabDrop: (sourceId: string, index: number) => void
  // A tab drag is over the bar: the split's own drop preview steps aside.
  onTabsDragOver: () => void
  onOpenImage: () => void
  onOpenMenu: (anchor: HTMLElement) => void
  // The split fills the split area; a tab's double click toggles that, as
  // in code editors, while there are other splits to cover.
  maximized: boolean
  canMaximize: boolean
  onToggleMaximized: () => void
}) {
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  // The hovered tab's full name, placed under it after a short rest. Shown
  // for every tab, not only cut-off ones, so it is predictable.
  const [nameTooltip, setNameTooltip] = useState<{
    paneId: string
    name: string
    left: number
    maxWidth: number
  } | null>(null)
  const tooltipTimerRef = useRef<number | null>(null)
  // The tab the pending timer or the shown tooltip belongs to.
  const tooltipTabRef = useRef<string | null>(null)
  const hideNameTooltip = () => {
    if (tooltipTimerRef.current !== null) {
      window.clearTimeout(tooltipTimerRef.current)
      tooltipTimerRef.current = null
    }
    tooltipTabRef.current = null
    setNameTooltip(null)
  }
  // Runs on enter and on every move: a click hides the tooltip, and
  // switching tabs swaps which pane's bar is under a pointer that has not
  // left, so a later move must start it again without a new mouseenter.
  const scheduleNameTooltip = (tab: HTMLElement, paneId: string, name: string) => {
    if (tooltipTabRef.current === paneId) return
    hideNameTooltip()
    tooltipTabRef.current = paneId
    tooltipTimerRef.current = window.setTimeout(() => {
      tooltipTimerRef.current = null
      const bar = barRef.current
      if (!bar || !tab.isConnected) return
      const barBounds = bar.getBoundingClientRect()
      const left = Math.max(0, tab.getBoundingClientRect().left - barBounds.left)
      setNameTooltip({ paneId, name, left, maxWidth: barBounds.width - left })
    }, NAME_TOOLTIP_DELAY_MS)
  }
  useEffect(
    () => () => {
      if (tooltipTimerRef.current !== null) {
        window.clearTimeout(tooltipTimerRef.current)
      }
    },
    [],
  )
  // An empty split shows no tab until something is opened in it.
  const tabs =
    props.tabs.length > 1 ? props.tabs : props.tabs.filter((tab) => !tab.empty)

  // This pane's tabs were not rendered until it came to the front, so the
  // list starts at zero. Restore the split's position before the paint, so
  // that switching tabs does not move the strip under the pointer.
  const hasTabs = tabs.length > 0
  const { activeTabId, scrollMemory } = props
  useLayoutEffect(() => {
    if (hasTabs && listRef.current) {
      listRef.current.scrollLeft = scrollMemory.get(activeTabId) ?? 0
    }
  }, [activeTabId, hasTabs, scrollMemory])

  // Keep the front tab in view when it changes or tabs come and go. Only the
  // list scrolls (scrollIntoView could also shift the clipped pane).
  useEffect(() => {
    const list = listRef.current
    const tab = list?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!list || !tab) return
    const left = tab.offsetLeft - list.offsetLeft
    const right = left + tab.offsetWidth
    if (left < list.scrollLeft) list.scrollLeft = left
    else if (right > list.scrollLeft + list.clientWidth) {
      list.scrollLeft = right - list.clientWidth
    }
  }, [props.activeTabId, tabs.length])
  return (
    <div
      ref={barRef}
      className={[
        'app-tabbar',
        props.focused ? 'is-focused' : '',
        // Kept opaque while it is in use without the pointer over it.
        props.menuOpen || props.draggingTabId !== null || dropIndex !== null
          ? 'is-revealed'
          : '',
      ].filter(Boolean).join(' ')}
    >
      <div
        ref={listRef}
        className="app-tabs"
        role="tablist"
        aria-label="Images in this split"
        onScroll={(event) => {
          for (const tab of props.tabs) {
            props.scrollMemory.set(tab.paneId, event.currentTarget.scrollLeft)
          }
        }}
        // A mouse wheel scrolls vertically; turn that into sideways scrolling
        // (trackpads already send horizontal deltas).
        onWheel={(event) => {
          hideNameTooltip()
          if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
          event.currentTarget.scrollLeft += event.deltaY
        }}
        onDragOver={(event) => {
          if (!isTabDrag(event)) return
          event.preventDefault()
          event.stopPropagation()
          event.dataTransfer.dropEffect = 'move'
          props.onTabsDragOver()
          const index = insertionIndex(event)
          setDropIndex((current) => (current === index ? current : index))
        }}
        onDragLeave={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          ) {
            return
          }
          setDropIndex(null)
        }}
        onDrop={(event) => {
          const sourceId = draggedTabId(event)
          if (!sourceId) return
          event.preventDefault()
          event.stopPropagation()
          const index = insertionIndex(event)
          setDropIndex(null)
          props.onTabDrop(sourceId, index)
        }}
      >
        {tabs.map((tab, index) => {
          const active = tab.paneId === props.activeTabId
          return (
            <div
              key={tab.paneId}
              className={[
                'app-tab',
                active ? 'is-active' : '',
                tab.failed ? 'is-failed' : '',
                props.draggingTabId === tab.paneId ? 'is-dragging' : '',
                dropIndex === index ? 'drop-before' : '',
                dropIndex === tabs.length && index === tabs.length - 1
                  ? 'drop-after'
                  : '',
              ].filter(Boolean).join(' ')}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              draggable
              onMouseEnter={(event) =>
                scheduleNameTooltip(event.currentTarget, tab.paneId, tab.name)
              }
              onMouseMove={(event) =>
                scheduleNameTooltip(event.currentTarget, tab.paneId, tab.name)
              }
              onMouseLeave={hideNameTooltip}
              onMouseDown={hideNameTooltip}
              onClick={() => props.onSelectTab(tab.paneId)}
              onDoubleClick={(event) => {
                // Not from the close button: closing twice is no toggle.
                if ((event.target as Element).closest('button')) return
                if (props.maximized || props.canMaximize) {
                  props.onToggleMaximized()
                }
              }}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget) return
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                props.onSelectTab(tab.paneId)
              }}
              // Middle click closes, as in browsers and editors.
              onAuxClick={(event) => {
                if (event.button !== 1) return
                event.preventDefault()
                props.onCloseTab(tab.paneId)
              }}
              onDragStart={(event) => {
                hideNameTooltip()
                props.onTabDragStart(event, tab.paneId)
              }}
              onDragEnd={props.onTabDragEnd}
            >
              {active && props.anchor && (
                <IconTarget
                  className="app-tab-anchor"
                  aria-label="View anchor"
                  size={12}
                 
                />
              )}
              <span className="name" aria-live={active ? 'polite' : undefined}>
                {tab.name}
              </span>
              <button
                type="button"
                className="app-icon-button app-tab-close"
                aria-label={`Close ${tab.name}`}
                title={active
                  ? withShortcut('Close Image', 'CmdOrCtrl+W')
                  : 'Close Image'}
                onClick={(event) => {
                  // The tab's own click would bring it to the front first.
                  event.stopPropagation()
                  props.onCloseTab(tab.paneId)
                }}
              >
                <IconX aria-hidden="true" size={12} />
              </button>
            </div>
          )
        })}
      </div>
      {nameTooltip && (
        <div
          className="app-tab-tooltip"
          role="tooltip"
          style={{ left: nameTooltip.left, maxWidth: nameTooltip.maxWidth }}
        >
          {nameTooltip.name}
        </div>
      )}
      <button
        type="button"
        className="app-icon-button app-tabbar-add"
        aria-label="Open images in this split"
        title={withShortcut('Open images in new tabs…', 'CmdOrCtrl+O')}
        onClick={props.onOpenImage}
      >
        <IconPlus aria-hidden="true" size={14} />
      </button>
      {props.maximized && (
        <button
          type="button"
          // Highlighted like a pressed toggle: the split is maximized.
          className="app-icon-button app-tabbar-restore selected"
          aria-label="Restore Pane"
          aria-pressed="true"
          title={withShortcut('Restore Pane', MAXIMIZE_PANE_ACCELERATOR)}
          onClick={props.onToggleMaximized}
        >
          <IconMaximize aria-hidden="true" size={14} />
        </button>
      )}
      <SplitMenuButton
        className="app-tabbar-more"
        iconSize={14}
        open={props.menuOpen}
        onOpen={props.onOpenMenu}
      />
    </div>
  )
}
