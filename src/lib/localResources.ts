export type LocalFileRegistration = {
  kind: 'file'
  id: string
  url: string
  name: string
}

export type LocalZarrRegistration = {
  kind: 'zarr'
  id: string
  url: string
  name: string
}

export type LocalOmeCompanionRegistration = {
  kind: 'ome-companion'
  id: string
  url: string
  name: string
}

export type LocalResourceRegistration =
  | LocalFileRegistration
  | LocalZarrRegistration

export async function registerDroppedResource(
  file: File,
): Promise<LocalResourceRegistration | null> {
  return window.localFileAccess?.register(file) ?? null
}

export async function registerOmeCompanion(
  parentId: string,
): Promise<LocalOmeCompanionRegistration | null> {
  return (
    (await window.localFileAccess?.registerOmeCompanion(parentId)) ??
    null
  )
}

export function releaseLocalResource(id: string) {
  void window.localFileAccess?.release(id)
}

export function attachLocalResourceReleases(
  loader: unknown[],
  registrationIds: string[],
) {
  const disposableLoader = loader as typeof loader & {
    dispose?: () => void | Promise<void>
  }
  const previousDispose = disposableLoader.dispose
  let released = false
  Object.defineProperty(disposableLoader, 'dispose', {
    configurable: true,
    value() {
      try {
        return previousDispose?.call(disposableLoader)
      } finally {
        // A prior disposer is third-party code and may throw synchronously.
        // The capability still belongs to this loader and must be released.
        if (!released) {
          released = true
          for (const id of registrationIds) releaseLocalResource(id)
        }
      }
    },
  })
}
