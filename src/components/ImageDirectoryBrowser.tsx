import { useEffect, useMemo, useState } from 'react'
import {
  encodeImageDirectoryDragPayload,
  IMAGE_DIRECTORY_ENTRY_DRAG_MIME,
} from '../lib/imageDirectory'
import type {
  ImageDirectoryEntry,
  ImageDirectoryListing,
} from '../lib/imageDirectory'

type ImageDirectoryBrowserProps = {
  listing: ImageDirectoryListing | null
  expanded: boolean
  picking: boolean
  openingEntryId: string | null
  error: string | null
  onExpandedChange: (expanded: boolean) => void
  onPickDirectory: () => void
  onCloseDirectory: () => void
  onOpenEntry: (entry: ImageDirectoryEntry) => void
}

type ImageDirectoryGroup = {
  directory: string
  entries: ImageDirectoryEntry[]
}

function entryDirectory(entry: ImageDirectoryEntry): string {
  const parts = entry.relativePath.split('/')
  parts.pop()
  return parts.join('/')
}

export function ImageDirectoryBrowser({
  listing,
  expanded,
  picking,
  openingEntryId,
  error,
  onExpandedChange,
  onPickDirectory,
  onCloseDirectory,
  onOpenEntry,
}: ImageDirectoryBrowserProps) {
  const [query, setQuery] = useState('')
  useEffect(() => {
    setQuery('')
  }, [listing?.id])

  const normalizedQuery = query.trim().toLowerCase()
  const entries = useMemo(() => {
    const all = listing?.entries ?? []
    if (!normalizedQuery) return all
    return all.filter((entry) =>
      entry.relativePath.toLowerCase().includes(normalizedQuery),
    )
  }, [listing, normalizedQuery])
  const groups = useMemo(() => {
    const grouped: ImageDirectoryGroup[] = []
    const byDirectory = new Map<string, ImageDirectoryGroup>()
    for (const entry of entries) {
      const directory = entryDirectory(entry)
      let group = byDirectory.get(directory)
      if (!group) {
        group = { directory, entries: [] }
        byDirectory.set(directory, group)
        grouped.push(group)
      }
      group.entries.push(entry)
    }
    return grouped
  }, [entries])

  if (!expanded) {
    return (
      <aside className="image-browser collapsed">
        <button
          type="button"
          className="controls-toggle image-browser-tab"
          onClick={() => onExpandedChange(true)}
          title="Browse images from a folder"
          aria-label="Browse images from a folder"
        >
          images
        </button>
      </aside>
    )
  }

  return (
    <aside className="image-browser open">
      <button
        type="button"
        className="controls-toggle controls-toggle-inside image-browser-toggle-inside"
        onClick={() => onExpandedChange(false)}
        title="Collapse image browser"
        aria-label="Collapse image browser"
      >
        {"<"}
      </button>
      <div className="image-browser-header">
        <div>
          <h3>Images</h3>
          <span>
            {listing
              ? `${listing.entries.length} found in ${listing.name}`
              : 'No folder selected'}
          </span>
        </div>
      </div>

      <div className="image-browser-actions">
        <button
          type="button"
          className="btn btn-compact"
          onClick={onPickDirectory}
          disabled={picking}
        >
          {picking ? 'Opening...' : 'Open Folder...'}
        </button>
        {listing && (
          <button
            type="button"
            className="btn btn-compact"
            onClick={onCloseDirectory}
          >
            Clear
          </button>
        )}
      </div>

      {listing && (
        <input
          className="image-browser-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter images"
          aria-label="Filter images"
        />
      )}

      {error && <div className="image-browser-error">{error}</div>}
      {listing?.truncated && (
        <div className="image-browser-note">
          Showing the first 5000 supported images.
        </div>
      )}

      {listing ? (
        <div className="image-browser-list">
          {entries.length === 0 ? (
            <div className="image-browser-empty">No matching images.</div>
          ) : (
            groups.map((group) => (
              <section
                key={group.directory || '__top_level__'}
                className="image-browser-group"
              >
                {group.directory && (
                  <div
                    className="image-browser-group-heading"
                    title={group.directory}
                  >
                    {group.directory}
                  </div>
                )}
                {group.entries.map((entry) => {
                  const isOpening = openingEntryId === entry.id
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      className={`image-browser-item${isOpening ? ' opening' : ''}`}
                      onClick={() => onOpenEntry(entry)}
                      disabled={openingEntryId !== null}
                      draggable={openingEntryId === null}
                      onDragStart={(event) => {
                        event.dataTransfer.setData(
                          IMAGE_DIRECTORY_ENTRY_DRAG_MIME,
                          encodeImageDirectoryDragPayload({
                            directoryId: listing.id,
                            entryId: entry.id,
                          }),
                        )
                        event.dataTransfer.effectAllowed = 'copy'
                      }}
                      title={entry.relativePath}
                    >
                      <span className="image-browser-item-name">
                        {isOpening ? 'Opening...' : entry.name}
                      </span>
                    </button>
                  )
                })}
              </section>
            ))
          )}
        </div>
      ) : (
        <div className="image-browser-empty">
          Open a folder to browse supported image files.
        </div>
      )}
    </aside>
  )
}
