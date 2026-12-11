import { registerChildWindow } from '../../lib/crossWindowDom'
import { isTextEntry } from './dom'

// A pane floated into a window of its own (useFloatingWindows).
//
// The window is an `about:blank` child of this one, opened with
// window.open, so it shares this renderer's JavaScript: the pane keeps its
// image session, channels, annotations and undo history, and only its DOM
// moves (PaneHost). Nothing is copied or reopened, and the pane draws all
// of the window, its title bar too (FloatingTitleBar). electron/main.ts allows
// exactly these windows (FLOATING_WINDOW_NAME_PREFIX) and closes them with
// the main window.
//
// Everything the app wires to its own window has to reach this one too:
// - styles: the main document's rules are copied, and copied again when
//   they change (Vite replaces style tags on every CSS edit in development);
// - keys: the workspace's shortcuts (undo, Escape, Space to pan, polygon
//   keys) listen on the main window, so key events the floating window does
//   not handle itself are replayed there, and a shortcut that handles the
//   replay cancels the original;
// - blur and drag ends, which the pane code uses to cancel gestures and
//   clear drag state, the same way.

export const FLOATING_WINDOW_NAME_PREFIX = 'wsi-floating-pane-'

export type FloatingWindow = {
  // The element a pane's host is attached to; it fills the window.
  container: HTMLElement
  // Closes the window without calling onClose. Safe to call again.
  close: () => void
}

// How long to wait for the child's document to be ready to write into.
const READY_TIMEOUT_MS = 3000
const READY_POLL_MS = 16

function copyStyles(target: Document, styleElement: HTMLStyleElement) {
  const rules: string[] = []
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) rules.push(rule.cssText)
    } catch {
      // A sheet whose rules cannot be read is linked instead.
      if (sheet.href && !target.querySelector(`link[href="${sheet.href}"]`)) {
        const link = target.createElement('link')
        link.rel = 'stylesheet'
        link.href = sheet.href
        target.head.appendChild(link)
      }
    }
  }
  styleElement.textContent = rules.join('\n')
}

function waitForDocument(child: Window): Promise<boolean> {
  return new Promise((resolve) => {
    const started = performance.now()
    const check = () => {
      if (child.closed) {
        resolve(false)
        return
      }
      if (child.document?.readyState === 'complete' && child.document.body) {
        resolve(true)
        return
      }
      if (performance.now() - started > READY_TIMEOUT_MS) {
        resolve(false)
        return
      }
      window.setTimeout(check, READY_POLL_MS)
    }
    check()
  })
}

export async function openFloatingWindow(options: {
  id: string
  width: number
  height: number
  // The user closed the window (its close button, or the OS).
  onClose: () => void
  onFocus: () => void
}): Promise<FloatingWindow | null> {
  const width = Math.max(320, Math.round(options.width))
  const height = Math.max(240, Math.round(options.height))
  const child = window.open(
    'about:blank',
    FLOATING_WINDOW_NAME_PREFIX + options.id,
    `width=${width},height=${height}`,
  )
  if (!child) return null
  if (!(await waitForDocument(child))) {
    if (!child.closed) child.close()
    return null
  }

  const doc = child.document
  // DOM checks in this window accept the child's objects from now on.
  const unregisterChild = registerChildWindow(child)
  doc.documentElement.lang = document.documentElement.lang
  doc.documentElement.className = 'app-floating-document'
  const style = doc.createElement('style')
  doc.head.appendChild(style)
  copyStyles(doc, style)
  const styleObserver = new MutationObserver(() => copyStyles(doc, style))
  styleObserver.observe(document.head, {
    childList: true,
    subtree: true,
    characterData: true,
  })

  const container = doc.createElement('div')
  container.className = 'app-floating-window'
  doc.body.className = 'app-floating-body'
  doc.body.appendChild(container)

  const replayKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || isTextEntry(doc.activeElement)) return
    const replay = new KeyboardEvent(event.type, {
      key: event.key,
      code: event.code,
      location: event.location,
      repeat: event.repeat,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      bubbles: true,
      cancelable: true,
    })
    document.dispatchEvent(replay)
    if (replay.defaultPrevented) event.preventDefault()
  }
  const replayOnWindow = (event: Event) => {
    window.dispatchEvent(new Event(event.type))
  }
  const onFocus = () => options.onFocus()

  let closedByApp = false
  let detached = false
  const detach = () => {
    if (detached) return
    detached = true
    unregisterChild()
    styleObserver.disconnect()
    child.removeEventListener('keydown', replayKey)
    child.removeEventListener('keyup', replayKey)
    child.removeEventListener('blur', replayOnWindow)
    child.removeEventListener('dragend', replayOnWindow)
    child.removeEventListener('drop', replayOnWindow)
    child.removeEventListener('focus', onFocus)
    child.removeEventListener('pagehide', onPageHide)
    window.removeEventListener('pagehide', closeWithApp)
  }
  const onPageHide = () => {
    detach()
    if (!closedByApp) options.onClose()
  }
  // A reload or close of the main window would leave the child showing a
  // pane nobody runs any more.
  const closeWithApp = () => {
    closedByApp = true
    detach()
    child.close()
  }

  child.addEventListener('keydown', replayKey)
  child.addEventListener('keyup', replayKey)
  child.addEventListener('blur', replayOnWindow)
  child.addEventListener('dragend', replayOnWindow)
  child.addEventListener('drop', replayOnWindow)
  child.addEventListener('focus', onFocus)
  child.addEventListener('pagehide', onPageHide)
  window.addEventListener('pagehide', closeWithApp)

  return {
    container,
    close: () => {
      closedByApp = true
      detach()
      if (!child.closed) child.close()
    },
  }
}
