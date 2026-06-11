import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Pane } from './components/Pane'
import type {
  FreehandRoiAnnotation,
  LoadedImage,
  PaneDropZone,
} from './types'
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
  pendingFile?: ImageSource
  pendingSegmentationFile?: SegmentationSource
  pendingRois?: FreehandRoiAnnotation[]
  isMirror: boolean
}

type LayoutDirection = 'row' | 'column'
type LayoutNode =
  | { type: 'pane'; paneId: string }
  | {
      type: 'split'
      id: string
      direction: LayoutDirection
      children: LayoutNode[]
      sizes: number[]
    }

const MIN_LAYOUT_SIZE = 0.05
const DIVIDER_SIZE = 6

type LayoutRect = { x: number; y: number; width: number; height: number }
type LayoutDivider = LayoutRect & {
  key: string
  splitId: string
  dividerIndex: number
  direction: LayoutDirection
  parentExtent: number
}

function Divider({
  direction,
  onResize,
  onReset,
}: {
  direction: LayoutDirection
  onResize: (deltaPx: number) => void
  onReset: () => void
}) {
  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault()
    let lastPosition = direction === 'row' ? e.clientX : e.clientY
    const onMove = (ev: MouseEvent) => {
      const position = direction === 'row' ? ev.clientX : ev.clientY
      const delta = position - lastPosition
      if (delta !== 0) {
        lastPosition = position
        onResize(delta)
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
      className={`pane-divider ${direction}`}
      title="Drag to resize · double-click to reset all pane sizes"
      onMouseDown={onMouseDown}
      onDoubleClick={onReset}
    />
  )
}

function replacePaneWithSplit(
  node: LayoutNode,
  paneId: string,
  newPaneIds: string[],
  direction: LayoutDirection,
  splitId: string,
): LayoutNode {
  if (node.type === 'pane') {
    if (node.paneId !== paneId) return node
    const paneIds = [paneId, ...newPaneIds]
    return {
      type: 'split',
      id: splitId,
      direction,
      children: paneIds.map((id) => ({ type: 'pane', paneId: id })),
      sizes: paneIds.map(() => 1),
    }
  }

  const directIndex = node.children.findIndex(
    (child) => child.type === 'pane' && child.paneId === paneId,
  )
  if (node.direction === direction && directIndex !== -1) {
    const nextChildren = [...node.children]
    const nextSizes = [...node.sizes]
    const replacementSize = nextSizes[directIndex] / (newPaneIds.length + 1)
    nextSizes[directIndex] = replacementSize
    nextChildren.splice(
      directIndex + 1,
      0,
      ...newPaneIds.map((id) => ({ type: 'pane', paneId: id }) as LayoutNode),
    )
    nextSizes.splice(
      directIndex + 1,
      0,
      ...newPaneIds.map(() => replacementSize),
    )
    return { ...node, children: nextChildren, sizes: nextSizes }
  }

  return {
    ...node,
    children: node.children.map((child) =>
      replacePaneWithSplit(child, paneId, newPaneIds, direction, splitId),
    ),
  }
}

function removePaneFromLayout(node: LayoutNode, paneId: string): LayoutNode | null {
  if (node.type === 'pane') return node.paneId === paneId ? null : node

  const children: LayoutNode[] = []
  const sizes: number[] = []
  node.children.forEach((child, index) => {
    const nextChild = removePaneFromLayout(child, paneId)
    if (nextChild) {
      children.push(nextChild)
      sizes.push(node.sizes[index])
    }
  })
  if (children.length === 0) return null
  if (children.length === 1) return children[0]
  return { ...node, children, sizes }
}

function swapLayoutPanes(node: LayoutNode, idA: string, idB: string): LayoutNode {
  if (node.type === 'pane') {
    if (node.paneId === idA) return { ...node, paneId: idB }
    if (node.paneId === idB) return { ...node, paneId: idA }
    return node
  }
  return {
    ...node,
    children: node.children.map((child) => swapLayoutPanes(child, idA, idB)),
  }
}

function resetLayoutSizes(node: LayoutNode): LayoutNode {
  if (node.type === 'pane') return node
  return {
    ...node,
    children: node.children.map(resetLayoutSizes),
    sizes: node.children.map(() => 1),
  }
}

function resizeLayoutSplit(
  node: LayoutNode,
  splitId: string,
  dividerIndex: number,
  deltaRatio: number,
): LayoutNode {
  if (node.type === 'pane') return node
  if (node.id === splitId) {
    const sizes = [...node.sizes]
    const total = sizes.reduce((sum, size) => sum + size, 0)
    const delta = deltaRatio * total
    const pairTotal = sizes[dividerIndex] + sizes[dividerIndex + 1]
    // Deeply nested same-direction splits can make a branch's relative share
    // smaller than the normal clamp. Cap the minimum at half of the available
    // pair so resizing can never produce a negative sibling.
    const minimum = Math.min(MIN_LAYOUT_SIZE, pairTotal / 2)
    const first = Math.max(
      minimum,
      Math.min(pairTotal - minimum, sizes[dividerIndex] + delta),
    )
    sizes[dividerIndex] = first
    sizes[dividerIndex + 1] = pairTotal - first
    return { ...node, sizes }
  }
  return {
    ...node,
    children: node.children.map((child) =>
      resizeLayoutSplit(child, splitId, dividerIndex, deltaRatio),
    ),
  }
}

function paneIdsInLayout(node: LayoutNode): string[] {
  if (node.type === 'pane') return [node.paneId]
  return node.children.flatMap(paneIdsInLayout)
}

function reorderPanesForLayout(panes: PaneSlot[], node: LayoutNode): PaneSlot[] {
  const byId = new Map(panes.map((pane) => [pane.id, pane]))
  return paneIdsInLayout(node)
    .map((id) => byId.get(id))
    .filter((pane): pane is PaneSlot => pane !== undefined)
}

function insertPanesAtEdge(
  node: LayoutNode,
  targetId: string,
  paneIds: string[],
  zone: Exclude<PaneDropZone, 'center'>,
  splitId: string,
): LayoutNode {
  const direction: LayoutDirection =
    zone === 'left' || zone === 'right' ? 'row' : 'column'
  const before = zone === 'left' || zone === 'top'

  if (node.type === 'pane') {
    if (node.paneId !== targetId) return node
    const children = paneIds.map((paneId) => ({
      type: 'pane' as const,
      paneId,
    }))
    const target = { type: 'pane' as const, paneId: targetId }
    return {
      type: 'split',
      id: splitId,
      direction,
      children: before ? [...children, target] : [target, ...children],
      sizes: Array(paneIds.length + 1).fill(1),
    }
  }

  const targetIndex = node.children.findIndex(
    (child) => child.type === 'pane' && child.paneId === targetId,
  )
  if (node.direction === direction && targetIndex !== -1) {
    const children = [...node.children]
    const sizes = [...node.sizes]
    const inserted = paneIds.map((paneId) => ({
      type: 'pane' as const,
      paneId,
    }))
    const insertionIndex = before ? targetIndex : targetIndex + 1
    const share = sizes[targetIndex] / (paneIds.length + 1)
    sizes[targetIndex] = share
    children.splice(insertionIndex, 0, ...inserted)
    sizes.splice(insertionIndex, 0, ...paneIds.map(() => share))
    return { ...node, children, sizes }
  }

  return {
    ...node,
    children: node.children.map((child) =>
      insertPanesAtEdge(child, targetId, paneIds, zone, splitId),
    ),
  }
}

function movePaneToEdge(
  node: LayoutNode,
  sourceId: string,
  targetId: string,
  zone: Exclude<PaneDropZone, 'center'>,
  splitId: string,
): LayoutNode {
  const withoutSource = removePaneFromLayout(node, sourceId)
  if (!withoutSource) return node
  return insertPanesAtEdge(withoutSource, targetId, [sourceId], zone, splitId)
}

function buildLayoutGeometry(
  node: LayoutNode,
  rect: LayoutRect,
  paneRects: Map<string, LayoutRect>,
  dividers: LayoutDivider[],
) {
  if (node.type === 'pane') {
    paneRects.set(node.paneId, rect)
    return
  }

  const horizontal = node.direction === 'row'
  const extent = horizontal ? rect.width : rect.height
  const usableExtent = Math.max(0, extent - DIVIDER_SIZE * (node.children.length - 1))
  const totalSize = node.sizes.reduce((sum, size) => sum + size, 0)
  let cursor = 0
  let allocated = 0

  node.children.forEach((child, index) => {
    const childExtent =
      index === node.children.length - 1
        ? usableExtent - allocated
        : usableExtent * (node.sizes[index] / totalSize)
    const childRect: LayoutRect = horizontal
      ? { x: rect.x + cursor, y: rect.y, width: childExtent, height: rect.height }
      : { x: rect.x, y: rect.y + cursor, width: rect.width, height: childExtent }
    buildLayoutGeometry(child, childRect, paneRects, dividers)
    cursor += childExtent
    allocated += childExtent

    if (index < node.children.length - 1) {
      dividers.push({
        key: `${node.id}-${index}`,
        splitId: node.id,
        dividerIndex: index,
        direction: node.direction,
        parentExtent: extent,
        ...(horizontal
          ? {
              x: rect.x + cursor,
              y: rect.y,
              width: DIVIDER_SIZE,
              height: rect.height,
            }
          : {
              x: rect.x,
              y: rect.y + cursor,
              width: rect.width,
              height: DIVIDER_SIZE,
            }),
      })
      cursor += DIVIDER_SIZE
    }
  })
}

export default function App() {
  const idCounterRef = useRef(0)
  const makeId = useCallback(() => `pane-${idCounterRef.current++}`, [])
  const splitIdCounterRef = useRef(0)
  const makeSplitId = useCallback(
    () => `layout-split-${splitIdCounterRef.current++}`,
    [],
  )
  const initialPaneIdRef = useRef<string | null>(null)
  if (initialPaneIdRef.current === null) initialPaneIdRef.current = makeId()
  const initialPaneId = initialPaneIdRef.current

  const [panes, setPanes] = useState<PaneSlot[]>(() => [
    {
      id: initialPaneId,
      image: null,
      viewState: null,
      isMirror: false,
    },
  ])
  const [layout, setLayout] = useState<LayoutNode>(() => ({
    type: 'pane',
    paneId: initialPaneId,
  }))
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 })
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

  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    const updateSize = () => {
      setContainerSize({
        width: element.clientWidth,
        height: element.clientHeight,
      })
    }
    updateSize()
    const observer = new ResizeObserver(updateSize)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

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

  const splitPane = (id: string, direction: LayoutDirection) => {
    // Pre-allocate the id so we can focus the new (empty) pane — the natural
    // next step after splitting is to load something into it.
    const newId = makeId()
    const splitId = makeSplitId()
    setPanes((prev) => {
      const idx = prev.findIndex((p) => p.id === id)
      if (idx === -1) return prev
      const next = [...prev]
      next.splice(idx + 1, 0, {
        id: newId,
        image: null,
        viewState: null,
        isMirror: false,
      })
      return next
    })
    setLayout((prev) =>
      replacePaneWithSplit(prev, id, [newId], direction, splitId),
    )
    setActivePaneId(newId)
  }

  // Mirror the given pane's image into a fresh pane immediately to its right.
  // The new pane shares the same loader (isMirror tags it for the label) and
  // starts at the source's current view so they line up before any pan/zoom.
  const mirrorPane = (id: string) => {
    const newId = makeId()
    const splitId = makeSplitId()
    setPanes((prev) => {
      const idx = prev.findIndex((p) => p.id === id)
      if (idx === -1 || !prev[idx].image) return prev
      const src = prev[idx]
      const next = [...prev]
      next.splice(idx + 1, 0, {
        id: newId,
        image: src.image,
        viewState: src.viewState,
        isMirror: true,
      })
      return next
    })
    setLayout((prev) =>
      replacePaneWithSplit(prev, id, [newId], 'row', splitId),
    )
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
          return next
        })
        setLayout((prev) => {
          const next = removePaneFromLayout(prev, id)
          return next ? resetLayoutSizes(next) : prev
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
    setLayout((prev) => swapLayoutPanes(prev, idA, idB))
  }

  const handlePaneDrop = (
    sourceId: string,
    targetId: string,
    zone: PaneDropZone,
  ) => {
    if (sourceId === targetId) return
    if (zone === 'center') {
      swapPanes(sourceId, targetId)
    } else {
      const nextLayout = movePaneToEdge(
        layout,
        sourceId,
        targetId,
        zone,
        makeSplitId(),
      )
      setLayout(nextLayout)
      setPanes((current) => reorderPanesForLayout(current, nextLayout))
    }
    setActivePaneId(sourceId)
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

  // Center drops retain the existing replace behavior. Edge drops leave the
  // target intact and create a sibling group in the indicated direction.
  const loadFilesIntoPanes = (
    originId: string,
    files: File[],
    zone: PaneDropZone = 'center',
  ) => {
    if (files.length === 0) return
    const segmentationFiles = files.filter(isGeoJsonFile)
    const imageFiles = files.filter((file) => !isGeoJsonFile(file))
    const edgeZone = zone === 'center' ? null : zone
    const newPaneIds = (edgeZone ? imageFiles : imageFiles.slice(1)).map(() =>
      makeId(),
    )
    const splitId = newPaneIds.length > 0 ? makeSplitId() : null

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
      if (edgeZone) {
        const inserted = imageFiles.map((file, index) => ({
          id: newPaneIds[index],
          image: null,
          viewState: null,
          pendingFile: toImageSource(file),
          pendingSegmentationFile: segmentationForImage(file, index),
          isMirror: false,
        }))
        const before = edgeZone === 'left' || edgeZone === 'top'
        next.splice(before ? idx : idx + 1, 0, ...inserted)
        return next
      }

      next[idx] = {
        ...next[idx],
        pendingFile: toImageSource(imageFiles[0]),
        pendingSegmentationFile: segmentationForImage(imageFiles[0], 0),
      }
      for (let i = 1; i < imageFiles.length; i++) {
        next.splice(idx + i, 0, {
          id: newPaneIds[i - 1],
          image: null,
          viewState: null,
          pendingFile: toImageSource(imageFiles[i]),
          pendingSegmentationFile: segmentationForImage(imageFiles[i], i),
          isMirror: false,
        })
      }
      return next
    })
    if (splitId && edgeZone) {
      const nextLayout = insertPanesAtEdge(
        layout,
        originId,
        newPaneIds,
        edgeZone,
        splitId,
      )
      setLayout(nextLayout)
      setPanes((current) => reorderPanesForLayout(current, nextLayout))
      setActivePaneId(newPaneIds[0])
    } else if (splitId) {
      setLayout((current) =>
        replacePaneWithSplit(current, originId, newPaneIds, 'row', splitId),
      )
    }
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
    const offSplitRight = onMenuEvent('split-right', () => {
      const target = activeOr()
      if (target) splitPane(target.id, 'row')
    })
    const offSplitBelow = onMenuEvent('split-below', () => {
      const target = activeOr()
      if (target) splitPane(target.id, 'column')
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
      offSplitRight()
      offSplitBelow()
      offMirror()
      offMatch()
      offSync()
      offCopyAllHistograms()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeOr, openBulkHistogramDialog])

  const resetPaneSizes = () => setLayout((prev) => resetLayoutSizes(prev))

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

  const geometry = useMemo(() => {
    const paneRects = new Map<string, LayoutRect>()
    const dividers: LayoutDivider[] = []
    buildLayoutGeometry(
      layout,
      { x: 0, y: 0, ...containerSize },
      paneRects,
      dividers,
    )
    return { paneRects, dividers }
  }, [containerSize, layout])

  return (
    <div
      ref={containerRef}
      className="app-layout"
    >
      {panes.map((slot) => {
        const rect = geometry.paneRects.get(slot.id)
        if (!rect) return null
        // Deduplicate by loader so mirrored copies don't show up as separate
        // "Mirror" buttons in the dropzone.
        const seen = new Set<unknown>()
        const others: LoadedImage[] = []
        for (const pane of panes) {
          if (pane.id === slot.id || !pane.image) continue
          if (seen.has(pane.image.loader)) continue
          seen.add(pane.image.loader)
          others.push(pane.image)
        }
        const canCopyRois = panes.some(
          (pane) => pane.id !== slot.id && pane.image,
        )
        return (
          <div
            key={slot.id}
            className="pane-position"
            style={{
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
            }}
          >
            <Pane
              paneId={slot.id}
              paneLabel={labelFor(slot)}
              image={slot.image}
              setImage={(img, opts) => setPaneImage(slot.id, img, opts)}
              otherPanes={others}
              viewState={slot.viewState}
              flex={1}
              isActive={slot.id === activePaneId}
              showActive={panes.length > 1}
              onActivate={() => setActivePaneId(slot.id)}
              pendingFile={slot.pendingFile}
              pendingSegmentationFile={slot.pendingSegmentationFile}
              pendingRois={slot.pendingRois}
              canCopyRois={canCopyRois}
              onLoadFiles={(files, zone) =>
                loadFilesIntoPanes(slot.id, files, zone)
              }
              onPendingFileConsumed={() => clearPendingFile(slot.id)}
              onPendingSegmentationFileConsumed={() =>
                clearPendingSegmentationFile(slot.id)
              }
              onPendingRoisConsumed={() => clearPendingRois(slot.id)}
              onCopyRoisToOtherPanes={(rois) =>
                copyRoisToOtherPanes(slot.id, rois)
              }
              onAnnotationHistogramExporterChange={
                setAnnotationHistogramExporter
              }
              onViewStateChange={(vs) => handleViewStateChange(slot.id, vs)}
              onComputedViewState={(vs) =>
                handleComputedViewState(slot.id, vs)
              }
              onSplitRight={() => splitPane(slot.id, 'row')}
              onSplitBelow={() => splitPane(slot.id, 'column')}
              onPaneDrop={(sourceId, zone) =>
                handlePaneDrop(sourceId, slot.id, zone)
              }
              onClosePane={
                panes.length > 1 ? () => closePane(slot.id) : undefined
              }
            />
          </div>
        )
      })}
      {geometry.dividers.map((divider) => (
        <div
          key={divider.key}
          className="pane-divider-position"
          style={{
            left: divider.x,
            top: divider.y,
            width: divider.width,
            height: divider.height,
          }}
        >
          <Divider
            direction={divider.direction}
            onResize={(deltaPx) => {
              if (!divider.parentExtent) return
              setLayout((prev) =>
                resizeLayoutSplit(
                  prev,
                  divider.splitId,
                  divider.dividerIndex,
                  deltaPx / divider.parentExtent,
                ),
              )
            }}
            onReset={resetPaneSizes}
          />
        </div>
      ))}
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
