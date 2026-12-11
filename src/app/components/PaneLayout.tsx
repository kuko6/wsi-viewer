import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react'
import type { ImageSource } from '../../lib/loaders'
import type { PaneDropZone } from '../../types'
import {
  buildLayoutGeometry,
  layoutLeaves,
  maximizedSplit,
  type LayoutDirection,
  type LayoutDivider,
  type LayoutRect,
} from '../../lib/paneLayout'
import { isFloating, type WorkspaceLayout } from '../../lib/workspaceLayout'
import type { PaneCommandState } from '../model/paneCommands'
import { isEmptyPane, type PaneState } from '../model/paneState'
import type {
  ViewportController,
  PanZoomViewState,
} from '../model/viewport'
import { Pane } from './Pane'
import { PaneHost } from './PaneHost'
import type { TabBarTab } from './TabBar'
import type { ViewerTool } from './ViewerChrome'

const NO_TABS: readonly TabBarTab[] = []

// Where a pane is, which decides how its slot shows:
// - front: the tab in front of its split, on screen;
// - background: another tab of a split, laid out at the split's rect but
//   hidden, so it keeps loading and resizing at the right size and comes to
//   the front without a refit;
// - covered: in a split a maximized split covers, also kept at its own rect;
// - parked: in no split (see usePanePool);
// - floating: in a window of its own. Its slot is parked, but the pane is
//   shown, in the window.
type Placement = 'front' | 'background' | 'covered' | 'parked' | 'floating'
const HIDDEN_PLACEMENTS: ReadonlySet<Placement> = new Set([
  'background',
  'covered',
  'parked',
])

function describeTab(pane: PaneState): TabBarTab {
  return {
    paneId: pane.id,
    name: pane.session?.fileName ?? pane.sourceName ?? 'Opening image…',
    loading: pane.loading,
    failed: !pane.session && !pane.loading && pane.error !== null,
    empty: isEmptyPane(pane),
  }
}

function PaneDivider(props: {
  direction: LayoutDirection
  onResize: (deltaPx: number) => void
  onReset: () => void
}) {
  const onMouseDown = (event: ReactMouseEvent) => {
    event.preventDefault()
    let lastPosition =
      props.direction === 'row' ? event.clientX : event.clientY
    const onMove = (moveEvent: MouseEvent) => {
      const position =
        props.direction === 'row' ? moveEvent.clientX : moveEvent.clientY
      const delta = position - lastPosition
      if (delta === 0) return
      lastPosition = position
      props.onResize(delta)
    }
    const onUp = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }

  return (
    <div
      className={`app-pane-divider ${props.direction}`}
      title="Drag to resize / double-click to reset pane sizes"
      onMouseDown={onMouseDown}
      onDoubleClick={props.onReset}
    />
  )
}

// One pane's place in the layout: an absolutely positioned slot, and the
// pane itself in a PaneHost attached to that slot, or to its floating
// window's container while it floats. The slot stays, empty and parked, for
// a floating pane, so the pane keeps its place in the React tree.
function PaneSlot(props: {
  className: string
  style: CSSProperties
  hidden: boolean
  inert: boolean
  // The floating window's container while the pane floats.
  floatingContainer: HTMLElement | null
  children: (attached: boolean) => ReactNode
}) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
  return (
    <>
      <div
        ref={setSlot}
        className={props.className}
        style={props.style}
        aria-hidden={props.hidden || undefined}
        inert={props.inert || undefined}
      />
      <PaneHost target={props.floatingContainer ?? slot}>
        {props.children}
      </PaneHost>
    </>
  )
}

export function PaneLayout(props: {
  panes: PaneState[]
  layout: WorkspaceLayout
  // Each floating pane's container in its own window (useFloatingWindows).
  floatingContainers: ReadonlyMap<string, HTMLElement>
  commandsFor: (pane: PaneState) => PaneCommandState
  activePaneId: string
  onActivate: (paneId: string) => void
  onOpenSources: (paneId: string, sources: ImageSource[]) => void
  openTool: ViewerTool
  onOpenToolChange: (tool: ViewerTool) => void
  annotationListOpen: boolean
  onAnnotationListOpenChange: (open: boolean) => void
  paneActionCallbacks: {
    closeImage: (paneId: string) => void
    splitPane: (paneId: string, direction: LayoutDirection) => void
    mirrorPane: (paneId: string) => void
    setAnchor: (paneId: string) => void
    matchToAnchor: () => void
    toggleSynchronized: () => void
    toggleMaximized: (paneId: string) => void
    toggleFloating: (paneId: string) => void
    closePane: (paneId: string) => void
  }
  onPaneDrop: (
    sourceId: string,
    targetId: string,
    zone: PaneDropZone,
  ) => void
  onSelectTab: (paneId: string) => void
  onCloseTab: (paneId: string) => void
  onTabDrop: (sourceId: string, targetTabId: string, index: number) => void
  // The panes allowed a mounted viewer (see MAX_LIVE_VIEWERS in Workspace).
  liveViewerIds: ReadonlySet<string>
  onDismissError: (paneId: string) => void
  registerViewportController: (
    paneId: string,
    controller: ViewportController,
  ) => () => void
  onViewStateChange: (
    paneId: string,
    viewState: PanZoomViewState,
  ) => void
  onResize: (
    splitId: string,
    dividerIndex: number,
    deltaRatio: number,
  ) => void
  onResetSizes: () => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  // Each split's tab strip scroll position, recorded under every tab in it:
  // only the front pane renders the strip, so it remounts on each tab switch
  // and has to pick up where the previous front tab's strip left off.
  const tabScrollRef = useRef(new Map<string, number>())
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 })

  useLayoutEffect(() => {
    const element = containerRef.current
    if (!element) return
    const measure = () => {
      const next = {
        width: element.clientWidth,
        height: element.clientHeight,
      }
      setContainerSize((current) =>
        current.width === next.width && current.height === next.height
          ? current
          : next,
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const { main } = props.layout
  const maximizedFrontId = maximizedSplit(main)?.paneId ?? null
  // A maximized split takes the whole area. The splits it covers keep their
  // own rects, hidden like background tabs, so their viewers are not resized
  // (no refit, no tile refetch) and restoring is only a layout change. The
  // dividers go: there is nothing to resize while one split fills the area.
  const geometry = useMemo(() => {
    const paneRects = new Map<string, LayoutRect>()
    const dividers: LayoutDivider[] = []
    const area = { x: 0, y: 0, ...containerSize }
    buildLayoutGeometry(main, area, paneRects, dividers)
    if (maximizedFrontId && paneRects.has(maximizedFrontId)) {
      paneRects.set(maximizedFrontId, area)
      return { paneRects, dividers: [], covering: maximizedFrontId }
    }
    return { paneRects, dividers, covering: null }
  }, [containerSize, main, maximizedFrontId])
  // Every split's tabs. Only the front tab gets the list: every pane
  // rendering every tab of its split would make the tab count quadratic.
  const tabs = useMemo(() => {
    const paneById = new Map(props.panes.map((pane) => [pane.id, pane]))
    const frontByTab = new Map<string, string>()
    const tabsByFront = new Map<string, TabBarTab[]>()
    for (const leaf of layoutLeaves(main)) {
      tabsByFront.set(
        leaf.paneId,
        leaf.tabs.flatMap((id) => {
          const pane = paneById.get(id)
          return pane ? [describeTab(pane)] : []
        }),
      )
      for (const id of leaf.tabs) frontByTab.set(id, leaf.paneId)
    }
    return { frontByTab, tabsByFront }
  }, [main, props.panes])
  const orderedPanes = useMemo(() => {
    const paneById = new Map(props.panes.map((pane) => [pane.id, pane]))
    const visible = Array.from(geometry.paneRects.keys())
      .map((paneId) => paneById.get(paneId))
      .filter((pane): pane is PaneState => pane !== undefined)
    const rest = props.panes.filter(
      (pane) => !geometry.paneRects.has(pane.id),
    )
    return [...visible, ...rest]
  }, [geometry.paneRects, props.panes])

  return (
    <div
      ref={containerRef}
      className={`app-pane-layout${geometry.paneRects.size > 1 && !geometry.covering ? ' multiple' : ''}`}
    >
      {orderedPanes.map((pane) => {
        const frontId = tabs.frontByTab.get(pane.id)
        const rect = frontId ? geometry.paneRects.get(frontId) : undefined
        const floating = isFloating(props.layout, pane.id)
        const placement: Placement = floating
          ? 'floating'
          : !rect
            ? 'parked'
            : geometry.covering !== null && frontId !== geometry.covering
              ? 'covered'
              : frontId !== pane.id
                ? 'background'
                : 'front'
        const hidden = HIDDEN_PLACEMENTS.has(placement)
        const active = !hidden && pane.id === props.activePaneId
        return (
          <PaneSlot
            key={pane.id}
            floatingContainer={
              floating ? props.floatingContainers.get(pane.id) ?? null : null
            }
            className={[
              'app-pane-position',
              placement,
              pane.closing ? 'closing' : '',
              active ? 'active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            style={
              rect
                ? {
                    left: rect.x,
                    top: rect.y,
                    width: rect.width,
                    height: rect.height,
                  }
                : { left: -10000, top: -10000, width: 1, height: 1 }
            }
            hidden={hidden}
            inert={hidden || pane.closing}
          >
            {(attached) => (
            <Pane
              pane={pane}
              viewerLive={attached && props.liveViewerIds.has(pane.id)}
              tabs={tabs.tabsByFront.get(pane.id) ?? NO_TABS}
              commands={props.commandsFor(pane)}
              tabScroll={tabScrollRef.current}
              onSelectTab={props.onSelectTab}
              onCloseTab={props.onCloseTab}
              onTabDrop={(sourceId, index) =>
                props.onTabDrop(sourceId, pane.id, index)
              }
              active={active}
              onActivate={() => props.onActivate(pane.id)}
              onOpenSources={(sources) =>
                props.onOpenSources(pane.id, sources)
              }
              openTool={props.openTool}
              onOpenToolChange={props.onOpenToolChange}
              annotationListOpen={props.annotationListOpen}
              onAnnotationListOpenChange={props.onAnnotationListOpenChange}
              paneActions={{
                closeImage: () =>
                  props.paneActionCallbacks.closeImage(pane.id),
                splitRight: () =>
                  props.paneActionCallbacks.splitPane(pane.id, 'row'),
                splitBelow: () =>
                  props.paneActionCallbacks.splitPane(pane.id, 'column'),
                mirror: () => props.paneActionCallbacks.mirrorPane(pane.id),
                setAnchor: () => props.paneActionCallbacks.setAnchor(pane.id),
                matchToAnchor: props.paneActionCallbacks.matchToAnchor,
                toggleSynchronized:
                  props.paneActionCallbacks.toggleSynchronized,
                toggleMaximized: () =>
                  props.paneActionCallbacks.toggleMaximized(pane.id),
                toggleFloating: () =>
                  props.paneActionCallbacks.toggleFloating(pane.id),
                closePane: () => props.paneActionCallbacks.closePane(pane.id),
              }}
              onPaneDrop={(sourceId, zone) =>
                props.onPaneDrop(sourceId, pane.id, zone)
              }
              onDismissError={() => props.onDismissError(pane.id)}
              registerViewportController={(controller) =>
                props.registerViewportController(pane.id, controller)
              }
              onViewStateChange={(viewState) =>
                props.onViewStateChange(pane.id, viewState)
              }
            />
            )}
          </PaneSlot>
        )
      })}
      {geometry.dividers.map((divider) => (
        <div
          key={divider.key}
          className="app-pane-divider-position"
          style={{
            left: divider.x,
            top: divider.y,
            width: divider.width,
            height: divider.height,
          }}
        >
          <PaneDivider
            direction={divider.direction}
            onResize={(deltaPx) => {
              if (divider.parentExtent === 0) return
              props.onResize(
                divider.splitId,
                divider.dividerIndex,
                deltaPx / divider.parentExtent,
              )
            }}
            onReset={props.onResetSizes}
          />
        </div>
      ))}
    </div>
  )
}
