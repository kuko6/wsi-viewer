// Floating panes render in child windows that run on this window's
// JavaScript (src/app/lib/floatingWindow.ts). Every window has its own DOM
// classes and its own layout, and libraries assume the global ones. Two
// things break for a pane in a child window, and both are patched here, once
// at startup (src/main.tsx), so every library (luma, deck, Viv, React, our own
// code) works there unchanged:
//
// - `instanceof`: an element a child's document created is an instance of
//   that child's HTMLCanvasElement, not this window's. luma checks
//   `canvas instanceof HTMLCanvasElement`; failing it, it took deck's canvas
//   for a non-DOM one, never observed it, and kept the default 300x150
//   drawing buffer, stretched over the window. The DOM base classes here
//   (Node, Event, Blob, so every subclass too) also accept instances of the
//   same class from a registered child window.
// - observers: a ResizeObserver or IntersectionObserver only follows layout
//   in its own window. The global ones are swapped for ones that observe each
//   element from its own window (luma sizes deck's drawing buffer with them).
//
// An element observed in one window must not move to another while
// observed; panes never do that (PaneHost drops the viewer around a move).

const childWindows = new Set<Window>()

// Called by the floating window for as long as it is open.
export function registerChildWindow(child: Window): () => void {
  childWindows.add(child)
  return () => {
    childWindows.delete(child)
  }
}

const nativeHasInstance = Function.prototype[Symbol.hasInstance]

// Defined on a base class, Symbol.hasInstance is inherited by every subclass
// constructor (HTMLCanvasElement -> HTMLElement -> Element -> Node), and
// `this` is the class being checked, so its counterpart is found by name.
function acceptChildWindowInstances(base: { name: string }) {
  Object.defineProperty(base, Symbol.hasInstance, {
    configurable: true,
    value(this: { name: string }, instance: unknown): boolean {
      if (nativeHasInstance.call(this, instance)) return true
      if (
        childWindows.size === 0 ||
        typeof instance !== 'object' ||
        instance === null
      ) {
        return false
      }
      for (const child of childWindows) {
        try {
          if (child.closed) continue
          const counterpart = (child as unknown as Record<string, unknown>)[
            this.name
          ]
          if (
            typeof counterpart === 'function' &&
            nativeHasInstance.call(counterpart, instance)
          ) {
            return true
          }
        } catch {
          // A child torn down mid-check counts as no match.
        }
      }
      return false
    },
  })
}

type ObserverTarget = Element

function ownWindow(target: ObserverTarget): Window & typeof globalThis {
  return (target.ownerDocument.defaultView ?? window) as Window &
    typeof globalThis
}

const NativeResizeObserver = window.ResizeObserver
const NativeIntersectionObserver = window.IntersectionObserver

class CrossWindowResizeObserver implements ResizeObserver {
  private readonly callback: ResizeObserverCallback
  private readonly observers = new Map<Window, ResizeObserver>()

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
  }

  private observerFor(target: ObserverTarget): ResizeObserver {
    const view = ownWindow(target)
    let observer = this.observers.get(view)
    if (!observer) {
      const Observer =
        view === window ? NativeResizeObserver : view.ResizeObserver
      observer = new Observer((entries) => this.callback(entries, this))
      this.observers.set(view, observer)
    }
    return observer
  }

  observe(target: ObserverTarget, options?: ResizeObserverOptions): void {
    this.observerFor(target).observe(target, options)
  }

  unobserve(target: ObserverTarget): void {
    this.observers.get(ownWindow(target))?.unobserve(target)
  }

  disconnect(): void {
    for (const observer of this.observers.values()) observer.disconnect()
    this.observers.clear()
  }
}

// Only observers that watch against the viewport (no `root`) are split by
// window; one with an explicit root already lives in that root's document.
class CrossWindowIntersectionObserver implements IntersectionObserver {
  private readonly callback: IntersectionObserverCallback
  private readonly options: IntersectionObserverInit | undefined
  private readonly observers = new Map<Window, IntersectionObserver>()
  private readonly reference: IntersectionObserver

  constructor(
    callback: IntersectionObserverCallback,
    options?: IntersectionObserverInit,
  ) {
    this.callback = callback
    this.options = options
    // The main window's observer, created up front so the read-only
    // properties below are those the caller asked for.
    this.reference = this.observerFor(window)
  }

  get root() {
    return this.reference.root
  }
  get rootMargin() {
    return this.reference.rootMargin
  }
  get thresholds() {
    return this.reference.thresholds
  }

  private observerFor(view: Window): IntersectionObserver {
    let observer = this.observers.get(view)
    if (!observer) {
      const Observer =
        view === window
          ? NativeIntersectionObserver
          : (view as Window & typeof globalThis).IntersectionObserver
      observer = new Observer(
        (entries) => this.callback(entries, this),
        this.options,
      )
      this.observers.set(view, observer)
    }
    return observer
  }

  private windowFor(target: ObserverTarget): Window {
    return this.options?.root ? window : ownWindow(target)
  }

  observe(target: ObserverTarget): void {
    this.observerFor(this.windowFor(target)).observe(target)
  }

  unobserve(target: ObserverTarget): void {
    this.observers.get(this.windowFor(target))?.unobserve(target)
  }

  disconnect(): void {
    for (const observer of this.observers.values()) observer.disconnect()
  }

  takeRecords(): IntersectionObserverEntry[] {
    return [...this.observers.values()].flatMap((observer) =>
      observer.takeRecords(),
    )
  }
}

export function installCrossWindowDom(): void {
  acceptChildWindowInstances(Node)
  acceptChildWindowInstances(Event)
  acceptChildWindowInstances(Blob)
  window.ResizeObserver = CrossWindowResizeObserver
  window.IntersectionObserver = CrossWindowIntersectionObserver
}
