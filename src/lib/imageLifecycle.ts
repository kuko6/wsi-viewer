const releasedLoaders = new WeakSet<any[]>()

function callDisposer(
  owner: object,
  disposer: (() => void | Promise<void>) | undefined,
) {
  try {
    const result = disposer?.call(owner)
    if (result && typeof result.catch === 'function') {
      void result.catch(() => undefined)
    }
  } catch {
    // Best-effort cleanup of third-party loader internals.
  }
}

export function releaseLoaderArray(loader: any[]) {
  if (releasedLoaders.has(loader)) return
  releasedLoaders.add(loader)

  for (const source of loader) {
    const disposable = source as {
      abort?: () => void
      close?: () => void
      destroy?: () => void
      dispose?: () => void
    } | null
    if (!disposable) continue
    callDisposer(disposable, disposable.abort)
    callDisposer(disposable, disposable.close)
    callDisposer(disposable, disposable.destroy)
    callDisposer(disposable, disposable.dispose)
  }

  const disposableLoader = loader as typeof loader & {
    dispose?: () => void | Promise<void>
  }
  callDisposer(disposableLoader, disposableLoader.dispose)
  loader.length = 0
}
