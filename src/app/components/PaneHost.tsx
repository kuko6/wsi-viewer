import { useLayoutEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { PaneWindowContext } from '../paneWindow'

// Renders a pane into an element of its own (the host) and attaches the host
// wherever the pane belongs: its slot in the split layout, or a floating
// window's container. Moving the host moves the pane's DOM without moving it
// in the React tree, so the pane and all its hooks' state survive a trip to
// another window.
//
// A WebGL canvas must not change documents under a running deck, so while
// the host is between places `attached` is false and the pane drops its
// viewer, exactly like a viewer eviction (the session and pane state stay;
// the caller snapshots the view first). Once the host sits in its new place
// the next render mounts a fresh viewer there. React removes the old canvas
// in its mutation phase, before this layout effect moves the host, and
// deck's own teardown runs later on the detached canvas.
export function PaneHost(props: {
  target: HTMLElement | null
  children: (attached: boolean) => ReactNode
}) {
  const [host] = useState(() => {
    const element = document.createElement('div')
    element.className = 'app-pane-host'
    return element
  })
  const [attachedTo, setAttachedTo] = useState<HTMLElement | null>(null)
  const { target } = props

  useLayoutEffect(() => {
    if (!target) return
    if (host.parentNode !== target) target.appendChild(host)
    setAttachedTo(target)
  }, [host, target])

  useLayoutEffect(() => () => host.remove(), [host])

  const attached = target !== null && attachedTo === target
  // The target's window from the first render on, even before the host
  // moves there, so pane code never mistakes the main window for its own
  // (FloatingTitleBar titles its window from this).
  const paneWindow = target?.ownerDocument.defaultView ?? window
  return createPortal(
    <PaneWindowContext.Provider value={paneWindow}>
      {props.children(attached)}
    </PaneWindowContext.Provider>,
    host,
  )
}
