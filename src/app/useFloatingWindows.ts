import { useCallback, useEffect, useRef, useState } from 'react'
import type { LayoutLeaf } from '../lib/paneLayout'
import {
  openFloatingWindow,
  type FloatingWindow,
} from './lib/floatingWindow'

// A new floating window's share of the main window.
const FLOATING_WINDOW_SCALE = 0.7

// The OS windows of floating panes. The workspace layout says which panes
// float; this hook only keeps a window for each. A pane floats in two steps
// because a window opens asynchronously: `open` makes the window, then the
// caller `adopt`s it in the same synchronous step as the layout commit that
// floats the pane. A window whose pane stops floating (docked or closed)
// closes on its own; a window the user closes reports it through onClosed,
// and the caller docks the pane.
export function useFloatingWindows(
  floating: readonly LayoutLeaf[],
  handlers: {
    onClosed: (paneId: string) => void
    onFocus: (paneId: string) => void
  },
) {
  const windowsRef = useRef(new Map<string, FloatingWindow>())
  // Each floating pane's container, for rendering (PaneLayout).
  const [containers, setContainers] = useState<
    ReadonlyMap<string, HTMLElement>
  >(() => new Map())
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers

  const open = useCallback(
    (paneId: string) =>
      openFloatingWindow({
        id: crypto.randomUUID(),
        width: window.innerWidth * FLOATING_WINDOW_SCALE,
        height: window.innerHeight * FLOATING_WINDOW_SCALE,
        onClose: () => handlersRef.current.onClosed(paneId),
        onFocus: () => handlersRef.current.onFocus(paneId),
      }),
    [],
  )

  const adopt = useCallback((paneId: string, floatingWindow: FloatingWindow) => {
    windowsRef.current.set(paneId, floatingWindow)
    setContainers((current) =>
      new Map(current).set(paneId, floatingWindow.container),
    )
  }, [])

  // After the pane has moved back into the main window (PaneHost runs in a
  // layout effect, before this one), so the window holds nothing.
  useEffect(() => {
    const windows = windowsRef.current
    const left = [...windows.keys()].filter(
      (paneId) => !floating.some((leaf) => leaf.paneId === paneId),
    )
    if (left.length === 0) return
    for (const paneId of left) {
      windows.get(paneId)?.close()
      windows.delete(paneId)
    }
    setContainers((current) => {
      const next = new Map(current)
      for (const paneId of left) next.delete(paneId)
      return next
    })
  }, [floating])

  // Floating windows go with the workspace.
  useEffect(() => {
    const windows = windowsRef.current
    return () => {
      for (const floatingWindow of windows.values()) floatingWindow.close()
      windows.clear()
    }
  }, [])

  return { containers, open, adopt }
}
