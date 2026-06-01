// Each tracked object goes into a WeakRef so we can check liveness
// synchronously at probe time. FinalizationRegistry would also work but its
// callbacks are scheduled by the host and can lag behind GC by a frame or
// more — confusing when you're trying to decide whether an object is *still*
// reachable. WeakRef.deref() returns undefined the moment the GC has
// collected the target, so a probe call right after window.gc() reads the
// real picture.

// ES2021. Declared locally so we don't have to bump tsconfig "lib".
declare class WeakRef<T extends object> {
  constructor(target: T)
  deref(): T | undefined
}

const trackers: Record<string, WeakRef<object>[]> = {}

export function track(obj: object, label: string) {
  if (!trackers[label]) trackers[label] = []
  trackers[label].push(new WeakRef(obj))
}

declare global {
  interface Window {
    gc?: () => void
  }
}

export async function probe() {
  // Two gc() passes with a tick in between gives V8 a chance to chase down
  // anything that was only reachable via the dead set the first pass freed.
  if (typeof window.gc === 'function') {
    window.gc()
    await new Promise((r) => setTimeout(r, 50))
    window.gc()
    await new Promise((r) => setTimeout(r, 50))
  }
  const mem = (performance as unknown as {
    memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number }
  }).memory
  const alive: Record<string, number> = {}
  for (const label of Object.keys(trackers)) {
    // Prune dead refs as we count so the array doesn't grow without bound.
    trackers[label] = trackers[label].filter((ref) => ref.deref() !== undefined)
    alive[label] = trackers[label].length
  }
  return {
    heapMB: mem ? +(mem.usedJSHeapSize / 1048576).toFixed(1) : null,
    heapTotalMB: mem ? +(mem.totalJSHeapSize / 1048576).toFixed(1) : null,
    alive,
  }
}
