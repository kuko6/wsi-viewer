import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Pane } from './components/Pane'
import type { FreehandRoiAnnotation, LoadedImage } from './types'
import {
  isGeoJsonFile,
  segmentationMatchKey,
  type SegmentationSource,
} from './lib/geojson'
import { isOpenSlideImageName, type ImageSource } from './lib/loaders'
import { releaseLoadedImage } from './lib/imageLifecycle'
import {
  nameFromPath,
  onMenuEvent,
  pathToLocalUrl,
  reportActivePane,
  reportCanClosePane,
  reportCanLink,
  reportSynchronized,
} from './lib/menuBridge'
import {
  allAnnotationHistogramsToTsv,
  type AnnotationHistogramExporter,
} from './lib/allAnnotationHistograms'
import {
  CopyBulkAnnotationHistogramsDialog,
  type BulkHistogramImageOption,
} from './components/CopyBulkAnnotationHistogramsDialog'

// Each pane carries a stable id; React keys by it so internal state
// (channel visibility/contrast, controls open/close, etc.) follows the pane
// through drag-reorders instead of staying glued to a position.
// `flex` is the pane's share of the row's width (sum-relative).
// `pendingFile` is a one-shot "load this file" command; the pane consumes
// it on mount/change and clears it via `onPendingFileConsumed`.
// `pendingSegmentationFile` is the same pattern for GeoJSON overlays.
// `pendingRois` is the same one-shot pattern for annotations copied here from another
// pane (see copyRoisToOtherPanes): the pane merges them into its own annotation state
// and re-quantifies against its own image, then clears the slot.
// `isMirror` is set when an image arrived here via the Mirror button rather
// than a fresh load — only mirrors get the "(mirrored)" tag, the source pane
// stays plain.
type PaneSlot = {
  id: string
  image: LoadedImage | null
  viewState: any | null
  flex: number
  pendingFile?: ImageSource
  pendingSegmentationFile?: SegmentationSource
  pendingRois?: FreehandRoiAnnotation[]
  isMirror: boolean
}

const MIN_FLEX = 0.05

function Divider({
  onResize,
  onReset,
}: {
  onResize: (deltaPx: number) => void
  onReset: () => void
}) {
  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault()
    let lastX = e.clientX
    const onMove = (ev: MouseEvent) => {
      const dx = ev.clientX - lastX
      if (dx !== 0) {
        lastX = ev.clientX
        onResize(dx)
      }
    }
    const onUp = () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }
  return (
    <div
      className="pane-divider"
      title="Drag to resize · double-click to reset all panes to equal width"
      onMouseDown={onMouseDown}
      onDoubleClick={onReset}
    />
  )
}

export default function App() {
  const idCounterRef = useRef(0)
  const makeId = useCallback(() => `pane-${idCounterRef.current++}`, [])

  const [panes, setPanes] = useState<PaneSlot[]>(() => [
    {
      id: `pane-${idCounterRef.current++}`,
      image: null,
      viewState: null,
      flex: 1,
      isMirror: false,
    },
  ])
  const [synchronized, setSynchronized] = useState(false)
  const [bulkHistogramImages, setBulkHistogramImages] =
    useState<BulkHistogramImageOption[] | null>(null)
  // The pane the user last clicked. Pane-scoped menu actions (Open Image,
  // Image ▸ Type, Mirror, Close Pane, …) target this one. Kept valid by the
  // effect below: if the active pane is removed, it falls back to the first.
  const [activePaneId, setActivePaneId] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const previousImagesRef = useRef<LoadedImage[]>([])
  const annotationHistogramExportersRef =
    useRef(new Map<string, AnnotationHistogramExporter>())

  const setAnnotationHistogramExporter = useCallback(
    (paneId: string, exporter: AnnotationHistogramExporter | null) => {
      if (exporter) {
        annotationHistogramExportersRef.current.set(paneId, exporter)
      } else {
        annotationHistogramExportersRef.current.delete(paneId)
      }
    },
    [],
  )

  useEffect(() => {
    const currentLoaders = new Set<any[]>()
    const currentImages: LoadedImage[] = []
    for (const pane of panes) {
      if (!pane.image) continue
      currentLoaders.add(pane.image.loader)
      currentImages.push(pane.image)
    }

    const releasedLoaders = new Set<any[]>()
    for (const image of previousImagesRef.current) {
      if (currentLoaders.has(image.loader) || releasedLoaders.has(image.loader)) continue
      releaseLoadedImage(image)
      releasedLoaders.add(image.loader)
    }
    previousImagesRef.current = currentImages
  }, [panes])

  const setPaneImage = (
    id: string,
    image: LoadedImage | null,
    opts?: { mirror?: boolean },
  ) => {
    setPanes((prev) =>
      prev.map((p) =>
        p.id === id
          ? {
              ...p,
              image,
              viewState: null,
              // Mirror tag is only meaningful when there's actually an image.
              isMirror: image ? !!opts?.mirror : false,
            }
          : p,
      ),
    )
  }

  const splitRightOf = (id: string) => {
    // Pre-allocate the id so we can focus the new (empty) pane — the natural
    // next step after splitting is to load something into it.
    const newId = makeId()
    setPanes((prev) => {
      const idx = prev.findIndex((p) => p.id === id)
      if (idx === -1) return prev
      const next = [...prev]
      const half = next[idx].flex / 2
      next[idx] = { ...next[idx], flex: half }
      next.splice(idx + 1, 0, {
        id: newId,
        image: null,
        viewState: null,
        flex: half,
        isMirror: false,
      })
      return next
    })
    setActivePaneId(newId)
  }

  // Mirror the given pane's image into a fresh pane immediately to its right.
  // The new pane shares the same loader (isMirror tags it for the label) and
  // starts at the source's current view so they line up before any pan/zoom.
  const mirrorPane = (id: string) => {
    const newId = makeId()
    setPanes((prev) => {
      const idx = prev.findIndex((p) => p.id === id)
      if (idx === -1 || !prev[idx].image) return prev
      const src = prev[idx]
      const next = [...prev]
      const half = src.flex / 2
      next[idx] = { ...next[idx], flex: half }
      next.splice(idx + 1, 0, {
        id: newId,
        image: src.image,
        viewState: src.viewState,
        flex: half,
        isMirror: true,
      })
      return next
    })
  }

  // Drag-resize: pull `deltaPx` from pane[i+1] into pane[i]. Other panes hold
  // their flex (and thus their relative width) since we keep left+right sum
  // constant. Both clamped to MIN_FLEX so neither can be squashed to 0.
  const resizeAtDivider = (i: number, deltaPx: number) => {
    const width = containerRef.current?.clientWidth
    if (!width) return
    setPanes((prev) => {
      if (i < 0 || i >= prev.length - 1) return prev
      const total = prev.reduce((s, p) => s + p.flex, 0)
      const deltaFlex = (deltaPx / width) * total
      const sumLR = prev[i].flex + prev[i + 1].flex
      const newLeft = Math.max(
        MIN_FLEX,
        Math.min(sumLR - MIN_FLEX, prev[i].flex + deltaFlex),
      )
      const newRight = sumLR - newLeft
      const next = [...prev]
      next[i] = { ...next[i], flex: newLeft }
      next[i + 1] = { ...next[i + 1], flex: newRight }
      return next
    })
  }

  const closePane = (id: string) => {
    // Two-phase close so the deck.gl finalize leak doesn't fire with the
    // image still attached. Phase 1 swaps the pane's image to null and
    // flushSync forces React to commit + run effects — LowDprViewer rebuilds
    // its layerConfig with BLANK_LOADER, deck.gl diffs the MultiscaleImageLayer
    // (and any segmentation layers) and finalizes their state through the
    // working diff path, releasing tile cache and segmentation buffers.
    // Phase 2 (next frame, after deck.gl's animation loop has actually
    // processed the layer update) actually removes the pane; the unmount
    // then leaks an empty Deck instead of one full of tiles.
    flushSync(() => {
      setPanes((prev) =>
        prev.map((p) =>
          p.id === id ? { ...p, image: null, viewState: null } : p,
        ),
      )
    })
    // Two RAFs: frame 1 lets deck.gl process the layer diff (image →
    // BLANK_LOADER, segmentation layers removed) on its own animation loop;
    // frame 2 lets it actually finalize the layer state from that diff before
    // we trigger unmount. One RAF is enough most of the time but the
    // segmentation finalize occasionally lags into the second frame.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setPanes((prev) => {
          const next = prev.filter((p) => p.id !== id)
          if (next.length <= 1) setSynchronized(false)
          // Reset remaining panes to equal width — a lone pane fills, two split
          // 50/50, etc. Without this, the closed pane's flex disappears and the
          // surviving panes keep whatever uneven proportions they had.
          return next.map((p) => ({ ...p, flex: 1 }))
        })
      })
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

  // Load the first file into the origin pane and create N-1 sibling panes to
  // its right for the remaining files. The origin's flex is sliced N-ways so
  // the affected group sits at equal widths; unrelated panes are untouched.
  const loadFilesIntoPanes = (originId: string, files: File[]) => {
    if (files.length === 0) return
    const segmentationFiles = files.filter(isGeoJsonFile)
    const imageFiles = files.filter((file) => !isGeoJsonFile(file))

    setPanes((prev) => {
      const idx = prev.findIndex((p) => p.id === originId)
      if (idx === -1) return prev

      if (imageFiles.length === 0) {
        return prev.map((p) =>
          p.id === originId ? { ...p, pendingSegmentationFile: segmentationFiles[0] } : p,
        )
      }

      const segmentationsByKey = new Map(
        segmentationFiles.map((file) => [segmentationMatchKey(file.name), file]),
      )
      const segmentationForImage = (file: File, fileIndex: number) =>
        segmentationsByKey.get(segmentationMatchKey(file.name)) ??
        (imageFiles.length === segmentationFiles.length ? segmentationFiles[fileIndex] : undefined) ??
        (imageFiles.length === 1 ? segmentationFiles[0] : undefined)

      // Drag-dropped / file-picked images arrive as Blob-backed File objects.
      // Reading tiles out of those goes through the browser's FileReader, which
      // Chromium serializes per file — so at high zoom tiles trickle in one at a
      // time (measured: ~1 effective concurrent read with the decode pool idle).
      // Electron tags local files with an absolute `.path`, so we re-route them
      // through the same viv-file:// streaming source the menu uses: that adds
      // GeoTIFF's BlockedSource (block cache + batched range reads) and lets the
      // worker pool actually parallelize. Files without a path (non-Electron or
      // unusual sources) fall back to the Blob path.
      const toImageSource = (file: File): ImageSource => {
        const path = (file as { path?: string }).path
        if (!path) return file
        const lower = file.name.toLowerCase()
        if (
          isOpenSlideImageName(lower) ||
          lower.endsWith('.ome.zarr') ||
          lower.endsWith('.zarr')
        ) {
          return { kind: 'local', path, name: file.name }
        }
        return { kind: 'url', url: pathToLocalUrl(path), name: file.name }
      }

      const next = [...prev]
      const slice = next[idx].flex / imageFiles.length
      next[idx] = {
        ...next[idx],
        flex: slice,
        pendingFile: toImageSource(imageFiles[0]),
        pendingSegmentationFile: segmentationForImage(imageFiles[0], 0),
      }
      for (let i = 1; i < imageFiles.length; i++) {
        next.splice(idx + i, 0, {
          id: makeId(),
          image: null,
          viewState: null,
          flex: slice,
          pendingFile: toImageSource(imageFiles[i]),
          pendingSegmentationFile: segmentationForImage(imageFiles[i], i),
          isMirror: false,
        })
      }
      return next
    })
  }

  const clearPendingFile = (id: string) => {
    setPanes((prev) =>
      prev.map((p) => (p.id === id ? { ...p, pendingFile: undefined } : p)),
    )
  }

  const clearPendingSegmentationFile = (id: string) => {
    setPanes((prev) =>
      prev.map((p) =>
        p.id === id ? { ...p, pendingSegmentationFile: undefined } : p,
      ),
    )
  }

  // Copy the source pane's annotations onto every other pane that has an image. The
  // annotations are carried in image-pixel coordinates, so this assumes the panes show
  // the same tissue (e.g. different treatments registered to the same frame) —
  // the whole point of the feature. Each target consumes `pendingRois`, clones
  // the shapes with fresh ids, and re-quantifies them against its own channels.
  const copyRoisToOtherPanes = (
    sourceId: string,
    rois: FreehandRoiAnnotation[],
  ) => {
    if (rois.length === 0) return
    setPanes((prev) =>
      prev.map((p) =>
        p.id !== sourceId && p.image ? { ...p, pendingRois: rois } : p,
      ),
    )
  }

  const clearPendingRois = (id: string) => {
    setPanes((prev) =>
      prev.map((p) => (p.id === id ? { ...p, pendingRois: undefined } : p)),
    )
  }

  // Native menu wiring. The menu lives in the main process; here we listen for
  // its events and act on the *active* pane. panesRef / activeIdRef keep the
  // handlers reading current values without resubscribing every render.
  const panesRef = useRef(panes)
  const activeIdRef = useRef<string | null>(activePaneId)
  useEffect(() => {
    panesRef.current = panes
    reportCanClosePane(panes.length > 1)
  }, [panes])

  // Keep activePaneId valid, and report it to the menu bridge so pane-scoped
  // menu items reflect the active pane's state.
  useEffect(() => {
    setActivePaneId((prev) =>
      prev && panes.some((p) => p.id === prev) ? prev : (panes[0]?.id ?? null),
    )
  }, [panes])
  useEffect(() => {
    activeIdRef.current = activePaneId
    reportActivePane(activePaneId)
  }, [activePaneId])

  // Resolve the pane a menu action should target: the active one, falling
  // back to the first pane (and, for segmentation, the first loaded pane).
  const activeOr = useCallback((predicate?: (p: PaneSlot) => boolean) => {
    const list = panesRef.current
    const active = list.find((p) => p.id === activeIdRef.current)
    if (active && (!predicate || predicate(active))) return active
    if (predicate) return list.find(predicate) ?? null
    return active ?? list[0] ?? null
  }, [])

  const openBulkHistogramDialog = useCallback(() => {
    const images: BulkHistogramImageOption[] = []
    for (const pane of panesRef.current) {
      const exporter = annotationHistogramExportersRef.current.get(pane.id)
      if (!exporter) continue
      images.push({
        paneId: pane.id,
        imageName: exporter.imageName,
        channelNames: exporter.channelNames,
        initialChannels: exporter.initialChannels,
        annotationCount: exporter.annotationCount,
      })
    }
    if (images.length > 0) setBulkHistogramImages(images)
  }, [])

  const copyAllAnnotationHistograms = useCallback(async (
    selection: Map<string, number[]>,
  ) => {
    const groups = []
    // Run pane exporters sequentially: each one already walks every ROI tile,
    // and parallelizing all panes can create a large burst of tile buffers.
    for (const pane of panesRef.current) {
      const exporter = annotationHistogramExportersRef.current.get(pane.id)
      const channelIndices = selection.get(pane.id)
      if (exporter && channelIndices?.length) {
        groups.push(...await exporter.exportChannels(channelIndices))
      }
    }
    const tsv = allAnnotationHistogramsToTsv(groups)
    if (tsv) await navigator.clipboard.writeText(tsv)
  }, [])

  useEffect(() => {
    const offOpen = onMenuEvent('open-image', (filePath) => {
      // Build a URL-shaped source so Viv can lazily fetch tile bytes through
      // the viv-file:// protocol handler rather than us reading the whole
      // file into memory and shipping it over IPC.
      const name = nameFromPath(filePath)
      const lower = name.toLowerCase()
      const source: ImageSource =
        isOpenSlideImageName(lower) ||
        lower.endsWith('.ome.zarr') ||
        lower.endsWith('.zarr')
          ? { kind: 'local', path: filePath, name }
          : { kind: 'url', url: pathToLocalUrl(filePath), name }
      const target = activeOr()
      if (!target) return
      setPanes((prev) =>
        prev.map((p) =>
          p.id === target.id ? { ...p, pendingFile: source } : p,
        ),
      )
    })
    const offSeg = onMenuEvent('open-segmentation', (filePath) => {
      const source: SegmentationSource = {
        url: pathToLocalUrl(filePath),
        name: nameFromPath(filePath),
      }
      // Active pane if it has an image, else the first pane that does.
      const target = activeOr((p) => p.image !== null)
      if (!target) return
      setPanes((prev) =>
        prev.map((p) =>
          p.id === target.id ? { ...p, pendingSegmentationFile: source } : p,
        ),
      )
    })
    const offCloseImage = onMenuEvent('close-image', () => {
      const target = activeOr((p) => p.image !== null)
      if (!target) return
      flushSync(() => {
        setPanes((prev) =>
          prev.map((p) =>
            p.id === target.id ? { ...p, image: null, viewState: null, isMirror: false } : p,
          ),
        )
      })
    })
    const offClosePane = onMenuEvent('close-pane', () => {
      if (panesRef.current.length <= 1) return
      const target = activeOr()
      if (target) closePane(target.id)
    })
    const offSplit = onMenuEvent('split', () => {
      const target = activeOr()
      if (target) splitRightOf(target.id)
    })
    const offMirror = onMenuEvent('mirror', () => {
      const target = activeOr((p) => p.image !== null)
      if (target) mirrorPane(target.id)
    })
    const offMatch = onMenuEvent('match-to-first', () => {
      matchToFirst()
    })
    const offSync = onMenuEvent('toggle-sync', () => {
      setSynchronized((p) => !p)
    })
    const offCopyAllHistograms = onMenuEvent(
      'copy-all-annotation-histograms',
      () => {
        openBulkHistogramDialog()
      },
    )
    return () => {
      offOpen()
      offSeg()
      offCloseImage()
      offClosePane()
      offSplit()
      offMirror()
      offMatch()
      offSync()
      offCopyAllHistograms()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOr, openBulkHistogramDialog])

  const resetPaneSizes = () => {
    setPanes((prev) => prev.map((p) => ({ ...p, flex: 1 })))
  }

  const matchToFirst = () => {
    setPanes((prev) => {
      const source = prev[0]?.viewState
      if (!source) return prev
      return prev.map((p) => ({ ...p, viewState: source }))
    })
  }

  const canLink = panes.length > 1 && panes.every((p) => p.image !== null)

  // Keep the native Pane menu's "Match to First" / "Synchronize Movement"
  // items in sync with the FAB state: enabled iff linking applies, and the
  // checkbox reflecting whether movement is currently synchronized.
  useEffect(() => {
    reportCanLink(canLink)
  }, [canLink])
  useEffect(() => {
    reportSynchronized(synchronized)
  }, [synchronized])

  // The source pane keeps the plain file name; only panes that received the
  // image via the Mirror button get the "(mirrored)" tag.
  const labelFor = (slot: PaneSlot): string | null => {
    if (!slot.image) return null
    return slot.isMirror ? `${slot.image.fileName} (mirrored)` : slot.image.fileName
  }

  return (
    <div
      ref={containerRef}
      style={{ width: '100vw', height: '100vh', display: 'flex', flexDirection: 'row' }}
    >
      {panes.map((slot, i) => {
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
        // Copy-annotations targets aren't deduped by loader (unlike `others`, which
        // feeds the Mirror buttons): a mirrored pane is a distinct view with
        // its own annotation state, so it's a valid place to land copied annotations.
        const canCopyRois = panes.some((p) => p.id !== slot.id && p.image)
        return (
          <Fragment key={slot.id}>
            <Pane
              paneId={slot.id}
              paneLabel={labelFor(slot)}
              image={slot.image}
              setImage={(img, opts) => setPaneImage(slot.id, img, opts)}
              otherPanes={others}
              viewState={slot.viewState}
              flex={slot.flex}
              isActive={slot.id === activePaneId}
              showActive={panes.length > 1}
              onActivate={() => setActivePaneId(slot.id)}
              pendingFile={slot.pendingFile}
              pendingSegmentationFile={slot.pendingSegmentationFile}
              pendingRois={slot.pendingRois}
              canCopyRois={canCopyRois}
              onLoadFiles={(files) => loadFilesIntoPanes(slot.id, files)}
              onPendingFileConsumed={() => clearPendingFile(slot.id)}
              onPendingSegmentationFileConsumed={() => clearPendingSegmentationFile(slot.id)}
              onPendingRoisConsumed={() => clearPendingRois(slot.id)}
              onCopyRoisToOtherPanes={(rois) => copyRoisToOtherPanes(slot.id, rois)}
              onAnnotationHistogramExporterChange={setAnnotationHistogramExporter}
              onViewStateChange={(vs) => handleViewStateChange(slot.id, vs)}
              onComputedViewState={(vs) => handleComputedViewState(slot.id, vs)}
              onSplit={() => splitRightOf(slot.id)}
              onSwap={(otherId) => swapPanes(slot.id, otherId)}
              onClosePane={panes.length > 1 ? () => closePane(slot.id) : undefined}
            />
            {i < panes.length - 1 && (
              <Divider
                onResize={(dx) => resizeAtDivider(i, dx)}
                onReset={resetPaneSizes}
              />
            )}
          </Fragment>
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
      {bulkHistogramImages && (
        <CopyBulkAnnotationHistogramsDialog
          images={bulkHistogramImages}
          onCopy={(selection) => {
            setBulkHistogramImages(null)
            void copyAllAnnotationHistograms(selection).catch((error) => {
              console.warn('Copy all annotation histograms failed:', error)
            })
          }}
          onClose={() => setBulkHistogramImages(null)}
        />
      )}
    </div>
  )
}
