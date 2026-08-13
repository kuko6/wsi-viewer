import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { ImageSource } from '../lib/loaders'
import { ChannelPanel } from './components/ChannelPanel'
import { MinimalVivViewer } from './components/MinimalVivViewer'
import {
  disposeImageSession,
  openImageSession,
  type ImageSession,
} from './model/imageSession'
import { afterViewerDiff } from './model/retireSession'
import {
  reportMinimalMenuState,
  subscribeMinimalMenu,
} from './nativeMenu'
import { useMinimalChannels } from './useMinimalChannels'

export default function MinimalApp() {
  const [session, setSession] = useState<ImageSession | null>(null)
  const [viewState, setViewState] = useState<object | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const sessionRef = useRef<ImageSession | null>(null)
  const loadGenerationRef = useRef(0)
  const mountedRef = useRef(true)
  const channels = useMinimalChannels(session)

  const attachSession = useCallback((next: ImageSession | null) => {
    sessionRef.current = next
    setSession(next)
    setViewState(null)
  }, [])

  const closeImage = useCallback(async () => {
    loadGenerationRef.current += 1
    setLoading(false)
    const outgoing = sessionRef.current
    if (!outgoing) return
    flushSync(() => attachSession(null))
    await afterViewerDiff()
    disposeImageSession(outgoing)
  }, [attachSession])

  const openSource = useCallback(
    async (source: ImageSource) => {
      const generation = ++loadGenerationRef.current
      setLoading(true)
      setError(null)
      try {
        const incoming = await openImageSession(source)
        if (
          !mountedRef.current ||
          generation !== loadGenerationRef.current
        ) {
          disposeImageSession(incoming)
          return
        }

        const outgoing = sessionRef.current
        if (outgoing) {
          // A synchronous blank commit followed by two frames makes deck see
          // old-image -> blank -> new-image as three distinct layer states.
          // This prevents an outgoing Tileset2D overview tile from flashing
          // under another TIFF whose Viv layer receives the same generated id.
          flushSync(() => attachSession(null))
          await afterViewerDiff()
          disposeImageSession(outgoing)
        }

        if (
          !mountedRef.current ||
          generation !== loadGenerationRef.current
        ) {
          disposeImageSession(incoming)
          return
        }
        attachSession(incoming)
      } catch (caught) {
        if (
          mountedRef.current &&
          generation === loadGenerationRef.current
        ) {
          setError(
            caught instanceof Error
              ? caught.message
              : 'Unable to open the image',
          )
        }
      } finally {
        if (
          mountedRef.current &&
          generation === loadGenerationRef.current
        ) {
          setLoading(false)
        }
      }
    },
    [attachSession],
  )

  useEffect(() => {
    const unsubscribe = subscribeMinimalMenu({
      openImage: (source) => void openSource(source),
      closeImage: () => void closeImage(),
    })
    return unsubscribe
  }, [closeImage, openSource])

  useEffect(() => {
    reportMinimalMenuState(session !== null)
  }, [session])

  useEffect(() => {
    return () => {
      mountedRef.current = false
      loadGenerationRef.current += 1
      const current = sessionRef.current
      sessionRef.current = null
      if (current) {
        // Let the child VivViewer finalize before mutating the loader array.
        // Window shutdown also clears registrations in Electron if the next
        // animation frames never run.
        void afterViewerDiff().then(() => disposeImageSession(current))
      }
    }
  }, [])

  const openFiles = (files: FileList | File[]) => {
    const file = files[0]
    if (file) void openSource(file)
  }

  return (
    <div
      className="minimal-app"
      onDragOver={(event) => {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }}
      onDrop={(event) => {
        event.preventDefault()
        openFiles(event.dataTransfer.files)
      }}
    >
      <main className="minimal-stage">
        <MinimalVivViewer
          session={session}
          selections={channels.activeSelections}
          colors={channels.activeColors}
          contrastLimits={channels.activeContrastLimits}
          channelsVisible={channels.activeVisible}
          viewState={viewState}
          onViewStateChange={setViewState}
        />
        <header className="minimal-toolbar">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
          >
            Open image
          </button>
          <button
            type="button"
            disabled={!session}
            onClick={() => void closeImage()}
          >
            Close
          </button>
          {session && (
            <div className="minimal-file-summary">
              <strong>{session.fileName}</strong>
              <span>{session.loadTime.toFixed(0)} ms</span>
            </div>
          )}
          {loading && <span className="minimal-status">Opening…</span>}
        </header>
        <input
          ref={fileInputRef}
          className="minimal-file-input"
          type="file"
          accept=".tif,.tiff,.ome.tif,.ome.tiff,.png,.jpg,.jpeg,.svs,.ndpi,.mrxs,.scn,.bif,.czi,.dcm"
          onChange={(event) => {
            if (event.currentTarget.files) {
              openFiles(event.currentTarget.files)
            }
            event.currentTarget.value = ''
          }}
        />
        {!session && !loading && (
          <button
            type="button"
            className="minimal-empty-state"
            onClick={() => fileInputRef.current?.click()}
          >
            <strong>Open a microscopy image</strong>
            <span>Choose a file or drop it here</span>
          </button>
        )}
        {error && (
          <div className="minimal-error" role="alert">
            <strong>Could not open image</strong>
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}
      </main>
      {session && <ChannelPanel controls={channels} />}
    </div>
  )
}
