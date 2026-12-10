import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import type { PaneActions } from '../../types'
import type { PaneCommandState } from '../model/paneCommands'
import { PaneMenu } from './PaneMenu'
import { usePaneWindow } from '../paneWindow'

type MenuPoint = { x: number; y: number }

// The least room kept between the menu and the window's edges.
const MENU_GUTTER = 8

// The PaneMenu at a point, as a menu: the split's right click menu and the
// tab bar's split menu. Opens at the pointer and stays in the window, focuses
// the first enabled item, moves with the arrow keys, and closes on Escape, a
// click elsewhere, blur or resize.
export function PaneMenuPopup(props: {
  point: MenuPoint
  commands: PaneCommandState
  classLegend: { visible: boolean; onToggle: () => void } | null
  segmentation?: ComponentProps<typeof PaneMenu>['segmentation']
  displayType?: ComponentProps<typeof PaneMenu>['displayType']
  importAnnotations?: ComponentProps<typeof PaneMenu>['importAnnotations']
  label?: string
  // The button that opened the menu: pressing it again toggles the menu
  // closed through its own click instead of reopening it here.
  trigger?: HTMLElement | null
  onClose: (restoreFocus?: boolean) => void
  actions: PaneActions
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  // The pane's window: the main one, or the floating window it is in.
  const paneWindow = usePaneWindow()
  const paneDocument = paneWindow.document
  const [position, setPosition] = useState(props.point)
  const { onClose, trigger } = props

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const gutter = MENU_GUTTER
    const width = menu.offsetWidth
    const height = menu.offsetHeight
    const preferredX =
      props.point.x + width + gutter <= paneWindow.innerWidth
        ? props.point.x
        : props.point.x - width
    const preferredY =
      props.point.y + height + gutter <= paneWindow.innerHeight
        ? props.point.y
        : props.point.y - height
    setPosition({
      x: Math.max(
        gutter,
        Math.min(preferredX, paneWindow.innerWidth - width - gutter),
      ),
      y: Math.max(
        gutter,
        Math.min(preferredY, paneWindow.innerHeight - height - gutter),
      ),
    })
  }, [paneWindow, props.point])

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
    paneDocument.addEventListener('pointerdown', onDocumentPointerDown, true)
    paneDocument.addEventListener('keydown', onDocumentKeyDown)
    paneWindow.addEventListener('blur', onWindowChange)
    paneWindow.addEventListener('resize', onWindowChange)
    return () => {
      paneDocument.removeEventListener(
        'pointerdown',
        onDocumentPointerDown,
        true,
      )
      paneDocument.removeEventListener('keydown', onDocumentKeyDown)
      paneWindow.removeEventListener('blur', onWindowChange)
      paneWindow.removeEventListener('resize', onWindowChange)
    }
  }, [onClose, paneDocument, paneWindow, trigger])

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
    // The menu's own rows only: an open submenu (PaneMenu's Segmentation)
    // sits inside the menu but moves through its items itself.
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        '.app-pane-actions > button:not(:disabled)',
      ),
    )
    if (items.length === 0) return
    event.preventDefault()
    const currentIndex = items.indexOf(
      paneDocument.activeElement as HTMLButtonElement,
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
      className="app-pane-context-menu"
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
        commands={props.commands}
        classLegend={props.classLegend}
        segmentation={props.segmentation}
        displayType={props.displayType}
        importAnnotations={props.importAnnotations}
        onRequestClose={() => props.onClose()}
        actions={props.actions}
      />
    </div>,
    paneDocument.body,
  )
}
