import { createContext, useContext } from 'react'

// The window a pane is shown in: the main window, or a floating one
// (PaneHost provides it). Pane code that portals (menus at the pointer) or
// measures against the window reads it from here instead of the global
// `window` / `document`.
export const PaneWindowContext = createContext<Window>(window)

export function usePaneWindow(): Window {
  return useContext(PaneWindowContext)
}
