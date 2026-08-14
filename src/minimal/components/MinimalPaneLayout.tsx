import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react'
import type { ImageSource } from '../../lib/loaders'
import {
  buildLayoutGeometry,
  type LayoutDirection,
  type LayoutDivider,
  type LayoutNode,
  type LayoutRect,
} from '../../lib/paneLayout'
import type { MinimalPaneState } from '../model/paneState'
import { MinimalPane } from './MinimalPane'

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
      className={`minimal-pane-divider ${props.direction}`}
      title="Drag to resize · double-click to reset pane sizes"
      onMouseDown={onMouseDown}
      onDoubleClick={props.onReset}
    />
  )
}

export function MinimalPaneLayout(props: {
  panes: MinimalPaneState[]
  layout: LayoutNode
  activePaneId: string
  onActivate: (paneId: string) => void
  onOpenSource: (paneId: string, source: ImageSource) => void
  onCloseImage: (paneId: string) => void
  onDismissError: (paneId: string) => void
  onViewStateChange: (paneId: string, viewState: object) => void
  onResize: (
    splitId: string,
    dividerIndex: number,
    deltaRatio: number,
  ) => void
  onResetSizes: () => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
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
  const orderedPanes = useMemo(() => {
    const paneById = new Map(props.panes.map((pane) => [pane.id, pane]))
    const visible = Array.from(geometry.paneRects.keys())
      .map((paneId) => paneById.get(paneId))
      .filter((pane): pane is MinimalPaneState => pane !== undefined)
    const parked = props.panes.filter(
      (pane) => !geometry.paneRects.has(pane.id),
    )
    return [...visible, ...parked]
  }, [geometry.paneRects, props.panes])

  return (
    <div
      ref={containerRef}
      className={`minimal-app${geometry.paneRects.size > 1 ? ' multiple' : ''}`}
    >
      {orderedPanes.map((pane) => {
        const rect = geometry.paneRects.get(pane.id)
        const parked = !rect
        return (
          <div
            key={pane.id}
            className={[
              'minimal-pane-position',
              parked ? 'parked' : '',
              pane.closing ? 'closing' : '',
              !parked && pane.id === props.activePaneId ? 'active' : '',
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
            aria-hidden={parked || undefined}
          >
            <MinimalPane
              pane={pane}
              active={!parked && pane.id === props.activePaneId}
              onActivate={() => props.onActivate(pane.id)}
              onOpenSource={(source) => props.onOpenSource(pane.id, source)}
              onCloseImage={() => props.onCloseImage(pane.id)}
              onDismissError={() => props.onDismissError(pane.id)}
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
          className="minimal-pane-divider-position"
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
