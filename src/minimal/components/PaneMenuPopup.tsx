import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import type { MinimalPaneActions } from '../../types'
import { PaneMenu } from './PaneMenu'

type MenuPoint = { x: number; y: number }

// The least room kept between the menu and the window's edges.
const MENU_GUTTER = 8

// The PaneMenu at a point, as a menu: the split's right click menu and the
// tab bar's split menu. Opens at the pointer and stays in the window, focuses
// the first enabled item, moves with the arrow keys, and closes on Escape, a
// click elsewhere, blur or resize.
export function PaneMenuPopup(props: {
  point: MenuPoint
  loading: boolean
  hasImage: boolean
  isAnchor: boolean
  canLink: boolean
  synchronized: boolean
  canClosePane: boolean
  classLegend: { visible: boolean; onToggle: () => void } | null
  segmentation?: ComponentProps<typeof PaneMenu>['segmentation']
  displayType?: ComponentProps<typeof PaneMenu>['displayType']
  importAnnotations?: ComponentProps<typeof PaneMenu>['importAnnotations']
  label?: string
  // The button that opened the menu: pressing it again toggles the menu
  // closed through its own click instead of reopening it here.
  trigger?: HTMLElement | null
  onClose: (restoreFocus?: boolean) => void
  actions: MinimalPaneActions
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState(props.point)
  const { onClose, trigger } = props

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const gutter = MENU_GUTTER
    const width = menu.offsetWidth
    const height = menu.offsetHeight
    const preferredX =
      props.point.x + width + gutter <= window.innerWidth
        ? props.point.x
        : props.point.x - width
    const preferredY =
      props.point.y + height + gutter <= window.innerHeight
        ? props.point.y
        : props.point.y - height
    setPosition({
      x: Math.max(
        gutter,
        Math.min(preferredX, window.innerWidth - width - gutter),
      ),
      y: Math.max(
        gutter,
        Math.min(preferredY, window.innerHeight - height - gutter),
      ),
    })
  }, [props.point])

  // A roll-down row (Segmentation's Show) makes the open menu taller. Keep
  // its bottom on screen by moving it up, rather than placing it afresh,
  // which could flip it to the other side of the pointer.
  useEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const observer = new ResizeObserver(() => {
      setPosition((current) => {
        const y = Math.max(
          MENU_GUTTER,
          Math.min(current.y, window.innerHeight - menu.offsetHeight - MENU_GUTTER),
        )
        return y === current.y ? current : { ...current, y }
      })
    })
    observer.observe(menu)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const menu = menuRef.current
    const firstEnabled = menu?.querySelector<HTMLButtonElement>(
      'button:not(:disabled)',
    )
    firstEnabled?.focus()

    const onDocumentPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        (menuRef.current?.contains(event.target) ||
          trigger?.contains(event.target))
      ) {
        return
      }
      onClose()
    }
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose(true)
    }
    const onWindowChange = () => onClose()
    document.addEventListener('pointerdown', onDocumentPointerDown, true)
    document.addEventListener('keydown', onDocumentKeyDown)
    window.addEventListener('blur', onWindowChange)
    window.addEventListener('resize', onWindowChange)
    return () => {
      document.removeEventListener(
        'pointerdown',
        onDocumentPointerDown,
        true,
      )
      document.removeEventListener('keydown', onDocumentKeyDown)
      window.removeEventListener('blur', onWindowChange)
      window.removeEventListener('resize', onWindowChange)
    }
  }, [onClose, trigger])

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      props.onClose()
      return
    }
    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return
    }
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        'button:not(:disabled)',
      ),
    )
    if (items.length === 0) return
    event.preventDefault()
    const currentIndex = items.indexOf(
      document.activeElement as HTMLButtonElement,
    )
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : event.key === 'ArrowDown'
            ? (currentIndex + 1 + items.length) % items.length
            : (currentIndex - 1 + items.length) % items.length
    items[nextIndex]?.focus()
  }

  return createPortal(
    <div
      ref={menuRef}
      className="minimal-pane-context-menu"
      role="menu"
      aria-label={props.label ?? 'Pane options'}
      style={{ left: position.x, top: position.y }}
      onKeyDown={onMenuKeyDown}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <PaneMenu
        variant="context"
        loading={props.loading}
        hasImage={props.hasImage}
        isAnchor={props.isAnchor}
        canLink={props.canLink}
        synchronized={props.synchronized}
        canClosePane={props.canClosePane}
        classLegend={props.classLegend}
        segmentation={props.segmentation}
        displayType={props.displayType}
        importAnnotations={props.importAnnotations}
        onRequestClose={() => props.onClose()}
        actions={props.actions}
      />
    </div>,
    document.body,
  )
}
