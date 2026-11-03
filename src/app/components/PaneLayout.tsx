import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import type { ImageSource } from '../../lib/loaders'
import type { PaneDropZone } from '../../types'
import {
  buildLayoutGeometry,
  layoutLeaves,
  type LayoutDirection,
  type LayoutDivider,
  type LayoutNode,
  type LayoutRect,
} from '../../lib/paneLayout'
import type { PaneState } from '../model/paneState'
import type {
  ViewportController,
  PanZoomViewState,
} from '../model/viewport'
import { Pane } from './Pane'
import type { TabBarTab } from './TabBar'
import type { ViewerTool } from './ViewerChrome'

const NO_TABS: readonly TabBarTab[] = []

function describeTab(pane: PaneState): TabBarTab {
  return {
    paneId: pane.id,
    name: pane.session?.fileName ?? pane.sourceName ?? 'Opening image…',
    loading: pane.loading,
    failed: !pane.session && !pane.loading && pane.error !== null,
    empty: !pane.session && !pane.loading && pane.error === null,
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

export function PaneLayout(props: {
  panes: PaneState[]
  layout: LayoutNode
  activePaneId: string
  onActivate: (paneId: string) => void
  onOpenSources: (paneId: string, sources: ImageSource[]) => void
  openTool: ViewerTool
  onOpenToolChange: (tool: ViewerTool) => void
  annotationListOpen: boolean
  onAnnotationListOpenChange: (open: boolean) => void
  anchorPaneId: string
  canLink: boolean
  synchronized: boolean
  paneActionCallbacks: {
    closeImage: (paneId: string) => void
    splitPane: (paneId: string, direction: LayoutDirection) => void
    mirrorPane: (paneId: string) => void
    setAnchor: (paneId: string) => void
    matchToAnchor: () => void
    toggleSynchronized: () => void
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
  // The container's window offset (below the title bar), so pane rects can
  // be handed to chrome that is portalled to <body>.
  const [containerOrigin, setContainerOrigin] = useState({ left: 0, top: 0 })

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
      const bounds = element.getBoundingClientRect()
      setContainerOrigin((current) =>
        current.left === bounds.left && current.top === bounds.top
          ? current
          : { left: bounds.left, top: bounds.top },
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const geometry = useMemo(() => {
    const paneRects = new Map<string, LayoutRect>()
    const dividers: LayoutDivider[] = []
    buildLayoutGeometry(
      props.layout,
      { x: 0, y: 0, ...containerSize },
      paneRects,
      dividers,
    )
    return { paneRects, dividers }
  }, [containerSize, props.layout])
  // Every split's tabs. A background tab is laid out at its split's rect but
  // hidden, so it keeps loading and resizing at the right size and comes to
  // the front without a refit. Only the front tab gets the list: every pane
  // rendering every tab of its split would make the tab count quadratic.
  const tabs = useMemo(() => {
    const paneById = new Map(props.panes.map((pane) => [pane.id, pane]))
    const frontByTab = new Map<string, string>()
    const tabsByFront = new Map<string, TabBarTab[]>()
    for (const leaf of layoutLeaves(props.layout)) {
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
  }, [props.layout, props.panes])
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
      className={`app-pane-layout${geometry.paneRects.size > 1 ? ' multiple' : ''}`}
    >
      {orderedPanes.map((pane) => {
        const frontId = tabs.frontByTab.get(pane.id)
        const front = frontId === pane.id
        const background = frontId !== undefined && !front
        const rect = frontId ? geometry.paneRects.get(frontId) : undefined
        const parked = !rect
        const hidden = parked || background
        return (
          <div
            key={pane.id}
            className={[
              'app-pane-position',
              parked ? 'parked' : '',
              background ? 'background' : '',
              pane.closing ? 'closing' : '',
              !hidden && pane.id === props.activePaneId ? 'active' : '',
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
            aria-hidden={hidden || undefined}
            inert={hidden || pane.closing || undefined}
          >
            <Pane
              pane={pane}
              viewerLive={props.liveViewerIds.has(pane.id)}
              tabs={front ? tabs.tabsByFront.get(pane.id) ?? NO_TABS : NO_TABS}
              tabScroll={tabScrollRef.current}
              onSelectTab={props.onSelectTab}
              onCloseTab={props.onCloseTab}
              onTabDrop={(sourceId, index) =>
                props.onTabDrop(sourceId, pane.id, index)
              }
              active={!hidden && pane.id === props.activePaneId}
              onActivate={() => props.onActivate(pane.id)}
              onOpenSources={(sources) =>
                props.onOpenSources(pane.id, sources)
              }
              openTool={props.openTool}
              onOpenToolChange={props.onOpenToolChange}
              annotationListOpen={props.annotationListOpen}
              onAnnotationListOpenChange={props.onAnnotationListOpenChange}
              screenRect={rect && !background
                ? {
                    left: containerOrigin.left + rect.x,
                    top: containerOrigin.top + rect.y,
                    width: rect.width,
                    height: rect.height,
                  }
                : null}
              isAnchor={pane.id === props.anchorPaneId}
              canLink={props.canLink}
              synchronized={props.synchronized}
              canClosePane={geometry.paneRects.size > 1}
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
          </div>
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
