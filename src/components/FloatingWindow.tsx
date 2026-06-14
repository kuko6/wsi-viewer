import {
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react'

type WindowDrag =
  | {
      kind: 'move'
      startX: number
      startY: number
      startPosX: number
      startPosY: number
    }
  | {
      kind: 'resize'
      startX: number
      startY: number
      startWidth: number
      startHeight: number
    }

type Props = {
  className?: string
  defaultWidth: number
  defaultHeight: number
  minWidth: number
  minHeight: number
  header: ReactNode
  children: ReactNode
  onClose: () => void
}

export function FloatingWindow({
  className = '',
  defaultWidth,
  defaultHeight,
  minWidth,
  minHeight,
  header,
  children,
  onClose,
}: Props) {
  const [position, setPosition] = useState(() => ({
    x: Math.max(16, Math.floor((window.innerWidth - defaultWidth) / 2)),
    y: Math.max(16, Math.floor((window.innerHeight - defaultHeight) / 3)),
  }))
  const [size, setSize] = useState({
    width: defaultWidth,
    height: defaultHeight,
  })
  const dragRef = useRef<WindowDrag | null>(null)

  useEffect(() => {
    const onMouseMove = (event: MouseEvent) => {
      const drag = dragRef.current
      if (!drag) return
      const dx = event.clientX - drag.startX
      const dy = event.clientY - drag.startY

      if (drag.kind === 'move') {
        // Keep enough of the header visible that an off-screen window can
        // always be recovered.
        setPosition({
          x: Math.min(
            window.innerWidth - 60,
            Math.max(-(size.width - 60), drag.startPosX + dx),
          ),
          y: Math.min(
            window.innerHeight - 24,
            Math.max(0, drag.startPosY + dy),
          ),
        })
        return
      }

      setSize({
        width: Math.max(minWidth, drag.startWidth + dx),
        height: Math.max(minHeight, drag.startHeight + dy),
      })
    }
    const onMouseUp = () => {
      dragRef.current = null
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [minHeight, minWidth, size.width])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const onHeaderMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return
    event.preventDefault()
    dragRef.current = {
      kind: 'move',
      startX: event.clientX,
      startY: event.clientY,
      startPosX: position.x,
      startPosY: position.y,
    }
  }

  const onResizeMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    dragRef.current = {
      kind: 'resize',
      startX: event.clientX,
      startY: event.clientY,
      startWidth: size.width,
      startHeight: size.height,
    }
  }

  return (
    <div
      className={`histogram-window${className ? ` ${className}` : ''}`}
      style={{
        left: position.x,
        top: position.y,
        width: size.width,
        height: size.height,
      }}
    >
      <div
        className="histogram-window-header"
        onMouseDown={onHeaderMouseDown}
        title="Drag to move"
      >
        {header}
        <button
          type="button"
          className="histogram-modal-close"
          onClick={onClose}
          title="Close (Esc)"
        >
          &times;
        </button>
      </div>
      {children}
      <div
        className="histogram-window-resize"
        onMouseDown={onResizeMouseDown}
        title="Drag to resize"
      />
    </div>
  )
}
