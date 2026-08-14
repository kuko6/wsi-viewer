import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { MinimalPaneOptions } from './MinimalPaneOptions'

type MenuPoint = { x: number; y: number }

export function MinimalPaneContextMenu(props: {
  point: MenuPoint
  loading: boolean
  hasImage: boolean
  isAnchor: boolean
  canLink: boolean
  synchronized: boolean
  canClosePane: boolean
  onClose: (restoreFocus?: boolean) => void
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
  const menuRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState(props.point)
  const { onClose } = props

  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    const gutter = 8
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

  useEffect(() => {
    const menu = menuRef.current
    const firstEnabled = menu?.querySelector<HTMLButtonElement>(
      'button:not(:disabled)',
    )
    firstEnabled?.focus()

    const onDocumentPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        menuRef.current?.contains(event.target)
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
  }, [onClose])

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
      aria-label="Pane options"
      style={{ left: position.x, top: position.y }}
      onKeyDown={onMenuKeyDown}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <MinimalPaneOptions
        variant="context"
        loading={props.loading}
        hasImage={props.hasImage}
        isAnchor={props.isAnchor}
        canLink={props.canLink}
        synchronized={props.synchronized}
        canClosePane={props.canClosePane}
        onRequestClose={() => props.onClose()}
        onOpenImage={props.onOpenImage}
        onCloseImage={props.onCloseImage}
        onSplitRight={props.onSplitRight}
        onSplitBelow={props.onSplitBelow}
        onMirror={props.onMirror}
        onSetAnchor={props.onSetAnchor}
        onMatchToAnchor={props.onMatchToAnchor}
        onToggleSynchronized={props.onToggleSynchronized}
        onClosePane={props.onClosePane}
      />
    </div>,
    document.body,
  )
}
