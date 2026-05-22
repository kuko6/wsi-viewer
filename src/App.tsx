import { useCallback, useRef, useState } from 'react'
import { Pane } from './components/Pane'
import type { LoadedImage } from './types'

// Each pane carries a stable id; React keys by it so internal state
// (channel visibility/contrast, controls open/close, etc.) follows the pane
// through drag-reorders instead of staying glued to a position.
type PaneSlot = {
  id: string
  image: LoadedImage | null
  viewState: any | null
}

export default function App() {
  const idCounterRef = useRef(0)
  const makeId = useCallback(() => `pane-${idCounterRef.current++}`, [])

  const [panes, setPanes] = useState<PaneSlot[]>(() => [
    { id: `pane-${idCounterRef.current++}`, image: null, viewState: null },
  ])
  const [synchronized, setSynchronized] = useState(false)

  const setPaneImage = (id: string, image: LoadedImage | null) => {
    setPanes((prev) =>
      prev.map((p) => (p.id === id ? { ...p, image, viewState: null } : p)),
    )
  }

  const splitRightOf = (id: string) => {
    setPanes((prev) => {
      const idx = prev.findIndex((p) => p.id === id)
      if (idx === -1) return prev
      const next = [...prev]
      next.splice(idx + 1, 0, { id: makeId(), image: null, viewState: null })
      return next
    })
  }

  const closePane = (id: string) => {
    setPanes((prev) => {
      const next = prev.filter((p) => p.id !== id)
      if (next.length <= 1) setSynchronized(false)
      return next
    })
  }

  const swapPanes = (idA: string, idB: string) => {
    if (idA === idB) return
    setPanes((prev) => {
      const a = prev.findIndex((p) => p.id === idA)
      const b = prev.findIndex((p) => p.id === idB)
      if (a === -1 || b === -1) return prev
      const next = [...prev]
      ;[next[a], next[b]] = [next[b], next[a]]
      return next
    })
  }

  // When `synchronized` is on, broadcast the delta (Δtarget, Δzoom) from this
  // pane to all others, so panes that were aligned to different points keep
  // their offsets and move together. Not coordinate-mirroring.
  const handleViewStateChange = (id: string, vs: any) => {
    setPanes((prev) => {
      const idx = prev.findIndex((p) => p.id === id)
      if (idx === -1) return prev
      const prevForThis = prev[idx].viewState
      const next = [...prev]
      next[idx] = { ...next[idx], viewState: vs }
      if (synchronized && prevForThis) {
        const t0 = prevForThis.target ?? [0, 0, 0]
        const t1 = vs.target ?? [0, 0, 0]
        const dx = (t1[0] ?? 0) - (t0[0] ?? 0)
        const dy = (t1[1] ?? 0) - (t0[1] ?? 0)
        const dz = (vs.zoom ?? 0) - (prevForThis.zoom ?? 0)
        for (let j = 0; j < next.length; j++) {
          if (j === idx) continue
          const cur = next[j].viewState
          if (!cur) continue
          const t = cur.target ?? [0, 0, 0]
          next[j] = {
            ...next[j],
            viewState: {
              ...cur,
              target: [t[0] + dx, t[1] + dy, t[2] ?? 0],
              zoom: (cur.zoom ?? 0) + dz,
            },
          }
        }
      }
      return next
    })
  }

  // Panes report their computed initial view state silently — no broadcast —
  // so delta-sync has a baseline before the user has interacted.
  const handleComputedViewState = (id: string, vs: any) => {
    setPanes((prev) => {
      const idx = prev.findIndex((p) => p.id === id)
      if (idx === -1) return prev
      if (prev[idx].viewState !== null) return prev
      const next = [...prev]
      next[idx] = { ...next[idx], viewState: vs }
      return next
    })
  }

  const matchToFirst = () => {
    setPanes((prev) => {
      const source = prev[0]?.viewState
      if (!source) return prev
      return prev.map((p) => ({ ...p, viewState: source }))
    })
  }

  const canLink = panes.length > 1 && panes.every((p) => p.image !== null)

  // A pane is "mirrored" if any other pane shares its loader by reference.
  const labelFor = (slot: PaneSlot): string | null => {
    if (!slot.image) return null
    const shared = panes.some(
      (o) => o.id !== slot.id && o.image?.loader === slot.image!.loader,
    )
    return shared ? `${slot.image.fileName} (mirrored)` : slot.image.fileName
  }

  return (
    <div style={{ width: '100vw', height: '100vh', display: 'flex', flexDirection: 'row' }}>
      {panes.map((slot) => {
        // Deduplicate by loader so mirrored copies don't show up as separate
        // "Mirror" buttons in the dropzone.
        const seen = new Set<unknown>()
        const others: LoadedImage[] = []
        for (const p of panes) {
          if (p.id === slot.id || !p.image) continue
          if (seen.has(p.image.loader)) continue
          seen.add(p.image.loader)
          others.push(p.image)
        }
        return (
          <Pane
            key={slot.id}
            paneId={slot.id}
            paneLabel={labelFor(slot)}
            image={slot.image}
            setImage={(img) => setPaneImage(slot.id, img)}
            otherPanes={others}
            viewState={slot.viewState}
            onViewStateChange={(vs) => handleViewStateChange(slot.id, vs)}
            onComputedViewState={(vs) => handleComputedViewState(slot.id, vs)}
            onSplit={() => splitRightOf(slot.id)}
            onSwap={(otherId) => swapPanes(slot.id, otherId)}
            onClosePane={panes.length > 1 ? () => closePane(slot.id) : undefined}
          />
        )
      })}
      {canLink && (
        <>
          <button
            className="split-fab match-fab"
            onClick={matchToFirst}
            title="Snap all panes to the leftmost pane's current view"
          >
            Match to first
          </button>
          <button
            className={`split-fab link-fab${synchronized ? ' active' : ''}`}
            onClick={() => setSynchronized((p) => !p)}
            title={synchronized ? 'Unlink pane movement' : 'Mirror pan/zoom across panes (deltas)'}
          >
            {synchronized ? 'Synchronized' : 'Synchronize movement'}
          </button>
        </>
      )}
    </div>
  )
}
