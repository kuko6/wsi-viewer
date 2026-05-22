import { useState } from 'react'
import { Pane } from './components/Pane'
import type { LoadedImage, OtherPaneInfo } from './types'

export default function App() {
  const [paneImages, setPaneImages] = useState<(LoadedImage | null)[]>([null])
  const [paneViewStates, setPaneViewStates] = useState<(any | null)[]>([null])
  const [synchronized, setSynchronized] = useState(false)

  const setPaneImage = (i: number, img: LoadedImage | null) => {
    setPaneImages((prev) => {
      const next = [...prev]
      next[i] = img
      return next
    })
    setPaneViewStates((prev) => {
      const next = [...prev]
      next[i] = null
      return next
    })
  }

  const splitRight = () => {
    setPaneImages((prev) => (prev.length === 1 ? [...prev, null] : prev))
    setPaneViewStates((prev) => (prev.length === 1 ? [...prev, null] : prev))
  }

  const closePane = (i: number) => {
    setPaneImages((prev) => prev.filter((_, j) => j !== i))
    setPaneViewStates((prev) => prev.filter((_, j) => j !== i))
    if (paneImages.length <= 2) setSynchronized(false)
  }

  // When `synchronized` is on, broadcast the delta (Δtarget, Δzoom) from this
  // pane to all others, so panes that were aligned to different points keep
  // their offsets and move together. Not coordinate-mirroring.
  const handleViewStateChange = (i: number, vs: any) => {
    setPaneViewStates((prev) => {
      const next = [...prev]
      const prevForThis = prev[i]
      next[i] = vs
      if (synchronized && prevForThis) {
        const t0 = prevForThis.target ?? [0, 0, 0]
        const t1 = vs.target ?? [0, 0, 0]
        const dx = (t1[0] ?? 0) - (t0[0] ?? 0)
        const dy = (t1[1] ?? 0) - (t0[1] ?? 0)
        const dz = (vs.zoom ?? 0) - (prevForThis.zoom ?? 0)
        for (let j = 0; j < next.length; j++) {
          if (j === i) continue
          const cur = next[j]
          if (!cur) continue
          const t = cur.target ?? [0, 0, 0]
          next[j] = {
            ...cur,
            target: [t[0] + dx, t[1] + dy, t[2] ?? 0],
            zoom: (cur.zoom ?? 0) + dz,
          }
        }
      }
      return next
    })
  }

  // Panes report their computed initial view state silently — no broadcast —
  // so delta-sync has a baseline before the user has interacted.
  const handleComputedViewState = (i: number, vs: any) => {
    setPaneViewStates((prev) => {
      if (prev[i] !== null) return prev
      const next = [...prev]
      next[i] = vs
      return next
    })
  }

  const matchToPane1 = () => {
    setPaneViewStates((prev) => {
      const source = prev[0]
      if (!source) return prev
      return prev.map(() => source)
    })
  }

  const showLabels = paneImages.length > 1
  const canLink = paneImages.length > 1 && paneImages.every((p) => p !== null)

  return (
    <div style={{ width: '100vw', height: '100vh', display: 'flex', flexDirection: 'row' }}>
      {paneImages.map((img, i) => {
        const others: OtherPaneInfo[] = paneImages
          .map((other, j) => ({ image: other, idx: j }))
          .filter((o) => o.idx !== i && o.image !== null)
          .map((o) => ({ label: `Pane ${o.idx + 1}`, image: o.image as LoadedImage }))
        return (
          <Pane
            key={i}
            paneLabel={showLabels ? `Pane ${i + 1}` : null}
            image={img}
            setImage={(next) => setPaneImage(i, next)}
            otherPanes={others}
            viewState={paneViewStates[i]}
            onViewStateChange={(vs) => handleViewStateChange(i, vs)}
            onComputedViewState={(vs) => handleComputedViewState(i, vs)}
            onSplit={!showLabels && i === paneImages.length - 1 ? splitRight : undefined}
            onClosePane={showLabels ? () => closePane(i) : undefined}
          />
        )
      })}
      {!showLabels && paneImages[0] !== null && (
        <button className="split-fab" onClick={splitRight} title="Split right">
          Split
        </button>
      )}
      {canLink && (
        <>
          <button
            className="split-fab match-fab"
            onClick={matchToPane1}
            title="Snap all panes to Pane 1's current view"
          >
            Match to Pane 1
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
