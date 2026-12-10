import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ImageSource } from '../../lib/loaders'
import {
  addTabs,
  findLeafWithTab,
  keepMaximizedSplit,
  moveTabToEdge,
  moveTabToSplit,
  neighborSplit,
  neighborTab,
  paneIdsInLayout,
  rankPanesByRecency,
  removeTab,
  replacePaneWithSplit,
  resetLayoutSizes,
  resizeLayoutSplit,
  selectTab,
  setMaximizedSplit,
  tabIdsInLayout,
  type LayoutDirection,
  type LayoutNode,
} from '../../lib/paneLayout'
import {
  canCloseSplit,
  dockTab,
  findSplit,
  floatTab,
  isFloating,
  openPaneIds,
  removeSplit,
  shownPaneIds,
  workspaceLayout,
  type WorkspaceLayout,
} from '../../lib/workspaceLayout'
import type { PaneDropZone } from '../../types'
import { usePanePool } from '../usePanePool'
import { useFloatingWindows } from '../useFloatingWindows'
import { paneCommands } from '../model/paneCommands'
import { isEmptyPane } from '../model/paneState'
import type { PanZoomViewState } from '../model/viewport'
import {
  reportMenuState,
  subscribeNativeMenu,
} from '../nativeMenu'
import { IMAGE_FILE_ACCEPT } from '../lib/imageFileAccept'
import { PaneLayout } from './PaneLayout'
import type { ViewerTool } from './ViewerChrome'
import { TitleBar } from './TitleBar'

const MAX_VISIBLE_PANES = 4
// Each mounted viewer owns a WebGL context, and Chromium starts dropping the
// oldest past 16. It also holds a tile cache. Only this many panes keep one:
// the ones on screen, then the most recently shown. An evicted tab keeps its
// session and pane state and gets a new viewer when it comes back, so with
// this many panes or fewer nothing ever unmounts.
const MAX_LIVE_VIEWERS = 8
// Images in tabs plus empty splits. Panes without a viewer are cheap, but each
// still holds its session (byte cache, decoded bitmap, or OpenSlide handle)
// and annotations, and a tab strip this long is the practical limit anyway.
const MAX_OPEN_PANES = 64
const WORKSPACE_NOTICE_DURATION_MS = 3200
// Panes in windows of their own. Each floating pane is on screen, so it
// counts against MAX_LIVE_VIEWERS like a split does.
const MAX_FLOATING_PANES = 4

export function Workspace() {
  // The splits of the main window and the floating panes
  // (lib/workspaceLayout.ts). The ref is the truth the pool and async
  // actions read synchronously; `layout` mirrors it for rendering.
  const layoutRef = useRef<WorkspaceLayout | null>(null)
  const isPaneOpen = useCallback(
    (paneId: string) =>
      layoutRef.current
        ? openPaneIds(layoutRef.current).includes(paneId)
        : true,
    [],
  )
  const isPaneVisible = useCallback(
    (paneId: string) =>
      layoutRef.current
        ? shownPaneIds(layoutRef.current).includes(paneId)
        : true,
    [],
  )
  const {
    panes,
    canUsePane,
    provisionEmptyPane,
    provisionEmptyPanes,
    discardSources,
    mirrorPane: mirrorPaneSession,
    openSource,
    closeImage,
    closePane: closePaneRuntime,
    dismissError,
    registerViewportController,
    snapshotViewStates,
    recordViewState,
    matchVisiblePanesViewTo,
  } = usePanePool(isPaneOpen, isPaneVisible)
  const panesRef = useRef(panes)
  panesRef.current = panes
  const [layout, setLayout] = useState(() => workspaceLayout(panes[0].id))
  if (!layoutRef.current) layoutRef.current = layout
  const paneRecencyRef = useRef([panes[0].id])
  const [liveViewerIds, setLiveViewerIds] = useState<ReadonlySet<string>>(
    () => new Set([panes[0].id]),
  )
  const liveViewerIdsRef = useRef(liveViewerIds)
  const [activePaneId, setActivePaneId] = useState(panes[0].id)
  const [openTool, setOpenTool] = useState<ViewerTool>(null)
  const [annotationListOpen, setAnnotationListOpen] = useState(false)
  const [anchorPaneId, setAnchorPaneId] = useState(panes[0].id)
  const [synchronized, setSynchronized] = useState(false)
  const [workspaceNotice, setWorkspaceNotice] = useState<{
    id: number
    message: string
  } | null>(null)
  const noticeIdRef = useRef(0)
  const noticeTimeoutRef = useRef<number | null>(null)
  const activePaneIdRef = useRef(activePaneId)
  // The last focused pane in the main window (mainSplitFor).
  const lastMainPaneIdRef = useRef(activePaneId)
  const synchronizedRef = useRef(synchronized)
  synchronizedRef.current = synchronized
  // Splits and floating panes being closed whole (closePane).
  const closingPaneIdsRef = useRef(new Set<string>())
  // Tabs being closed one by one (closeTab), as opposed to whole splits.
  const closingTabIdsRef = useRef(new Set<string>())
  // The title bar's Open image picker; it opens into the focused split.
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Every layout change passes here, so the live set updates in the same
  // render: a tab coming to the front is never shown without its viewer.
  const commitLayout = useCallback(
    (proposed: WorkspaceLayout) => {
      const previous = layoutRef.current
      const main = previous
        ? keepMaximizedSplit(previous.main, proposed.main)
        : proposed.main
      const next = main === proposed.main ? proposed : { ...proposed, main }
      layoutRef.current = next
      setLayout(next)

      const ranked = rankPanesByRecency(
        paneRecencyRef.current,
        shownPaneIds(next),
        openPaneIds(next),
        panesRef.current.map((pane) => pane.id),
      )
      paneRecencyRef.current = ranked
      const live = ranked.slice(0, MAX_LIVE_VIEWERS)
      const current = liveViewerIdsRef.current
      const evicted = [...current].filter((id) => !live.includes(id))
      // Divider drags commit continuously; keep the same Set for those.
      if (evicted.length === 0 && live.length === current.size) return
      snapshotViewStates(evicted)
      const nextLive = new Set(live)
      liveViewerIdsRef.current = nextLive
      setLiveViewerIds(nextLive)
    },
    [snapshotViewStates],
  )
  // Most changes only touch the main window's splits.
  const commitMain = useCallback(
    (main: LayoutNode) => {
      if (layoutRef.current) commitLayout({ ...layoutRef.current, main })
    },
    [commitLayout],
  )

  const showWorkspaceNotice = useCallback((message: string) => {
    noticeIdRef.current += 1
    setWorkspaceNotice({ id: noticeIdRef.current, message })
    if (noticeTimeoutRef.current !== null) {
      window.clearTimeout(noticeTimeoutRef.current)
    }
    noticeTimeoutRef.current = window.setTimeout(() => {
      setWorkspaceNotice(null)
      noticeTimeoutRef.current = null
    }, WORKSPACE_NOTICE_DURATION_MS)
  }, [])

  useEffect(() => {
    return () => {
      if (noticeTimeoutRef.current !== null) {
        window.clearTimeout(noticeTimeoutRef.current)
      }
    }
  }, [])

  const showPaneLimitNotice = useCallback(() => {
    showWorkspaceNotice(
      `This workspace supports up to ${MAX_VISIBLE_PANES} panes.`,
    )
  }, [showWorkspaceNotice])

  const showImageLimitNotice = useCallback(() => {
    showWorkspaceNotice(
      `The workspace holds up to ${MAX_OPEN_PANES} images. Close a tab to open another.`,
    )
  }, [showWorkspaceNotice])

  // A new split needs room on screen and one more pane in the pool.
  const canAddSplit = useCallback(
    (current: WorkspaceLayout) => {
      if (paneIdsInLayout(current.main).length >= MAX_VISIBLE_PANES) {
        showPaneLimitNotice()
        return false
      }
      if (openPaneIds(current).length >= MAX_OPEN_PANES) {
        showImageLimitNotice()
        return false
      }
      return true
    },
    [showImageLimitNotice, showPaneLimitNotice],
  )

  const activatePane = useCallback(
    (paneId: string) => {
      if (!canUsePane(paneId)) return
      // A channel value may still be an in-progress text draft. Commit its
      // blur before changing which pane owns the shared floating controls.
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur()
      }
      activePaneIdRef.current = paneId
      if (layoutRef.current && findLeafWithTab(layoutRef.current.main, paneId)) {
        lastMainPaneIdRef.current = paneId
      }
      setActivePaneId(paneId)
    },
    [canUsePane],
  )

  // The main window's split that a pane's split, mirror and open actions
  // act on: its own, or for a floating pane (its window holds one image)
  // the main window's focused split. Null for a pane in neither.
  const mainSplitFor = useCallback((paneId: string): string | null => {
    const current = layoutRef.current
    if (!current) return null
    if (findLeafWithTab(current.main, paneId)) return paneId
    if (!isFloating(current, paneId)) return null
    return (
      findLeafWithTab(current.main, lastMainPaneIdRef.current)?.paneId ??
      paneIdsInLayout(current.main)[0]
    )
  }, [])

  // Focus and the view anchor belong to a split, so when another tab comes
  // to its front they move to that tab.
  const followFrontTab = useCallback(
    (previous: string, next: string) => {
      if (previous === next) return
      setAnchorPaneId((anchor) => (anchor === previous ? next : anchor))
      if (activePaneIdRef.current === previous) activatePane(next)
    },
    [activatePane],
  )

  const showTab = useCallback(
    (paneId: string) => {
      const current = layoutRef.current
      const leaf = current ? findLeafWithTab(current.main, paneId) : null
      if (!current || !leaf || !canUsePane(paneId)) return
      if (leaf.paneId !== paneId) {
        commitMain(selectTab(current.main, paneId))
        followFrontTab(leaf.paneId, paneId)
      }
      activatePane(paneId)
    },
    [activatePane, canUsePane, commitMain, followFrontTab],
  )

  const cycleTab = useCallback(
    (step: 1 | -1) => {
      const current = layoutRef.current
      const leaf = current
        ? findLeafWithTab(current.main, activePaneIdRef.current)
        : null
      if (!leaf || leaf.tabs.length < 2) return
      const index = leaf.tabs.indexOf(leaf.paneId)
      const count = leaf.tabs.length
      showTab(leaf.tabs[(index + step + count) % count])
    },
    [showTab],
  )

  // Maximizes the split holding paneId, or restores the layout when that
  // split is the maximized one. A lone split has nothing to cover. The
  // splits it covers stay laid out behind it (PaneLayout), so they keep
  // their viewers, views and sizes and restoring is instant.
  const toggleMaximized = useCallback(
    (paneId: string) => {
      const current = layoutRef.current
      const leaf = current ? findLeafWithTab(current.main, paneId) : null
      if (!current || !leaf || !canUsePane(paneId)) return
      const maximize =
        !leaf.maximized && paneIdsInLayout(current.main).length > 1
      commitMain(setMaximizedSplit(current.main, maximize ? paneId : null))
      // The covered splits cannot hold focus.
      if (maximize) activatePane(leaf.paneId)
    },
    [activatePane, canUsePane, commitMain],
  )

  const splitPane = useCallback(
    (paneId: string, direction: LayoutDirection) => {
      const current = layoutRef.current
      const target = mainSplitFor(paneId)
      if (!current || !target || !canUsePane(paneId)) return
      if (!canAddSplit(current)) return
      const newPaneId = provisionEmptyPane()
      commitMain(
        replacePaneWithSplit(
          current.main,
          target,
          [newPaneId],
          direction,
          crypto.randomUUID(),
        ),
      )
      activatePane(newPaneId)
    },
    [
      activatePane,
      canAddSplit,
      canUsePane,
      commitMain,
      mainSplitFor,
      provisionEmptyPane,
    ],
  )

  const mirrorPane = useCallback(
    (paneId: string) => {
      const current = layoutRef.current
      const target = mainSplitFor(paneId)
      if (!current || !target || !canUsePane(paneId)) return
      if (!canAddSplit(current)) return
      const newPaneId = mirrorPaneSession(paneId)
      if (!newPaneId) return
      commitMain(
        replacePaneWithSplit(
          current.main,
          target,
          [newPaneId],
          'row',
          crypto.randomUUID(),
        ),
      )
      activatePane(newPaneId)
    },
    [
      activatePane,
      canAddSplit,
      canUsePane,
      commitMain,
      mainSplitFor,
      mirrorPaneSession,
    ],
  )

  // Opened and dropped images become tabs of the split they target. An
  // empty split takes the first image itself; every further image gets a
  // pane of its own, and the first new one comes to the front.
  const openSources = useCallback(
    (requestedPaneId: string, sources: readonly ImageSource[]) => {
      if (sources.length === 0) return
      const current = layoutRef.current
      const originPaneId = mainSplitFor(requestedPaneId)
      if (
        !current ||
        !originPaneId ||
        !paneIdsInLayout(current.main).includes(originPaneId) ||
        !canUsePane(originPaneId)
      ) {
        discardSources(sources)
        showWorkspaceNotice(
          'The target pane is no longer available. No images were opened.',
        )
        return
      }
      if (activePaneIdRef.current === originPaneId) setOpenTool(null)

      const origin = panesRef.current.find((pane) => pane.id === originPaneId)
      const reuseOrigin = Boolean(
        origin && !origin.session && !origin.loading && !origin.closing,
      )
      // Release native registrations beyond the bounded capacity before any
      // image loading begins.
      const capacity = Math.max(
        0,
        MAX_OPEN_PANES - openPaneIds(current).length + (reuseOrigin ? 1 : 0),
      )
      const acceptedSources = sources.slice(0, capacity)
      const excessSources = sources.slice(capacity)
      if (excessSources.length > 0) {
        discardSources(excessSources)
        if (acceptedSources.length === 0) {
          showImageLimitNotice()
          return
        }
        showWorkspaceNotice(
          `Opening the first ${acceptedSources.length} of ${sources.length} images. The workspace holds up to ${MAX_OPEN_PANES}.`,
        )
      }

      const newPaneIds = provisionEmptyPanes(
        acceptedSources.length - (reuseOrigin ? 1 : 0),
      )
      const targetPaneIds = reuseOrigin
        ? [originPaneId, ...newPaneIds]
        : newPaneIds
      const front = targetPaneIds[0]
      if (newPaneIds.length > 0) {
        commitMain(addTabs(current.main, originPaneId, newPaneIds, front))
        followFrontTab(originPaneId, front)
      }

      // The layout is committed before these calls because openSource rejects
      // and releases registrations for panes that are not in a split yet.
      acceptedSources.forEach((source, index) => {
        void openSource(targetPaneIds[index], source)
      })
    },
    [
      canUsePane,
      commitMain,
      discardSources,
      followFrontTab,
      mainSplitFor,
      openSource,
      provisionEmptyPanes,
      showImageLimitNotice,
      showWorkspaceNotice,
    ],
  )

  // A dragged tab (one image) dropped on a split: its center adds the tab
  // there, an edge makes a new split for it. A split's last tab takes the
  // split with it.
  const moveTab = useCallback(
    (sourceId: string, targetId: string, zone: PaneDropZone) => {
      const current = layoutRef.current?.main
      if (!current) return
      // Drag data can outlive a concurrent close. Validate against the latest
      // layout before moving.
      const sourceLeaf = findLeafWithTab(current, sourceId)
      if (
        !sourceLeaf ||
        !paneIdsInLayout(current).includes(targetId) ||
        !canUsePane(sourceId) ||
        !canUsePane(targetId)
      ) {
        return
      }
      const ownSplit = sourceLeaf.tabs.includes(targetId)
      let next: LayoutNode
      if (zone === 'center') {
        if (ownSplit) return
        next = moveTabToSplit(current, sourceId, targetId)
      } else {
        // Moving adds no pane, only a split on screen when tabs stay behind.
        if (
          sourceLeaf.tabs.length > 1 &&
          paneIdsInLayout(current).length >= MAX_VISIBLE_PANES
        ) {
          showPaneLimitNotice()
          return
        }
        next = moveTabToEdge(
          current,
          sourceId,
          targetId,
          zone,
          crypto.randomUUID(),
        )
      }
      if (next === current) return
      commitMain(next)
      // Joining a split brings the tab to its front.
      if (zone === 'center') followFrontTab(targetId, sourceId)
      activatePane(sourceId)
    },
    [
      activatePane,
      canUsePane,
      commitMain,
      followFrontTab,
      showPaneLimitNotice,
    ],
  )

  // A tab dropped on a tab bar: reorder within a split or join another one
  // at that position.
  const moveTabToIndex = useCallback(
    (sourceId: string, targetTabId: string, index: number) => {
      const current = layoutRef.current?.main
      if (!current) return
      const targetLeaf = findLeafWithTab(current, targetTabId)
      if (
        !targetLeaf ||
        !findLeafWithTab(current, sourceId) ||
        !canUsePane(sourceId) ||
        !canUsePane(targetTabId)
      ) {
        return
      }
      commitMain(moveTabToSplit(current, sourceId, targetTabId, index))
      followFrontTab(targetLeaf.paneId, sourceId)
      activatePane(sourceId)
    },
    [activatePane, canUsePane, commitMain, followFrontTab],
  )

  // Closes the split whose front tab is paneId with every tab in it, or a
  // floating pane with its window. The pool retires the tabs first
  // (blank-then-release), then the split leaves the layout.
  const closePane = useCallback(
    async (paneId: string) => {
      const current = layoutRef.current
      const split = current ? findSplit(current, paneId) : null
      const closing = closingPaneIdsRef.current
      if (
        !current ||
        !split ||
        !canUsePane(paneId) ||
        !canCloseSplit(current, split.paneId, closing)
      ) {
        return
      }
      closing.add(split.paneId)
      try {
        if (activePaneIdRef.current === split.paneId) {
          // From a floating window back to the main window; from a split to
          // its neighbor.
          const fallback = isFloating(current, split.paneId)
            ? mainSplitFor(split.paneId)
            : neighborSplit(current.main, split.paneId, closing)
          if (fallback) activatePane(fallback)
        }

        const closed = await Promise.all(split.tabs.map(closePaneRuntime))
        if (!closed[split.tabs.indexOf(split.paneId)] || !layoutRef.current) {
          return
        }
        // The pool has already retired the sessions and reset the runtimes.
        // removeSplit can only return null if the split vanished from the
        // layout concurrently, in which case there is nothing left to do.
        const next = removeSplit(layoutRef.current, split.paneId)
        if (next) commitLayout(next)
      } finally {
        closing.delete(split.paneId)
      }
    },
    [activatePane, canUsePane, closePaneRuntime, commitLayout, mainSplitFor],
  )

  // Closes one tab. A split's last tab takes the split with it, unless it is
  // the only split left, which stays as the empty workspace; a floating
  // pane takes its window. Otherwise a neighbor comes to the front at once
  // and the tab retires out of sight (the pool's two-phase
  // blank-then-release).
  const closeTab = useCallback(
    async (paneId: string) => {
      const current = layoutRef.current
      const split = current ? findSplit(current, paneId) : null
      if (!current || !split || !canUsePane(paneId)) return
      const closingTabIds = closingTabIdsRef.current
      const remaining = split.tabs.filter(
        (id) => id !== paneId && !closingTabIds.has(id),
      )
      if (remaining.length === 0) {
        if (canCloseSplit(current, split.paneId, closingPaneIdsRef.current)) {
          await closePane(split.paneId)
          return
        }
        if (activePaneIdRef.current === paneId) setOpenTool(null)
        await closeImage(paneId)
        return
      }
      closingTabIds.add(paneId)
      try {
        if (split.paneId === paneId) {
          const index = split.tabs.indexOf(paneId)
          const next =
            split.tabs.slice(index + 1).find((id) => remaining.includes(id)) ??
            remaining[remaining.length - 1]
          commitMain(selectTab(current.main, next))
          followFrontTab(paneId, next)
        }
        if (!(await closePaneRuntime(paneId)) || !layoutRef.current) return
        // If the other tabs closed meanwhile this one stays as the split's
        // empty pane rather than taking the split away.
        const leafNow = findLeafWithTab(layoutRef.current.main, paneId)
        if (leafNow && leafNow.tabs.length > 1) {
          const nextMain = removeTab(layoutRef.current.main, paneId)
          if (nextMain) commitMain(nextMain)
        }
      } finally {
        closingTabIds.delete(paneId)
      }
    },
    [
      canUsePane,
      closeImage,
      closePane,
      closePaneRuntime,
      commitMain,
      followFrontTab,
    ],
  )

  // Puts a floating pane back as the front tab of the main window's focused
  // split: the menu toggle, and the user closing its window.
  const dockPane = useCallback(
    (paneId: string) => {
      const current = layoutRef.current
      const target = mainSplitFor(paneId)
      if (
        !current ||
        !target ||
        !isFloating(current, paneId) ||
        closingPaneIdsRef.current.has(paneId)
      ) {
        return
      }
      // The viewer is still mounted in the floating window: keep its view
      // for the one the pane gets back in the main window.
      snapshotViewStates([paneId])
      const targetPane = panesRef.current.find((pane) => pane.id === target)
      commitLayout(dockTab(current, paneId, target))
      followFrontTab(target, paneId)
      activatePane(paneId)
      // An empty split's own pane gives way, as it does to an opened image.
      if (targetPane && isEmptyPane(targetPane)) void closeTab(target)
    },
    [
      activatePane,
      closeTab,
      commitLayout,
      followFrontTab,
      mainSplitFor,
      snapshotViewStates,
    ],
  )

  const floatingWindows = useFloatingWindows(layout.floating, {
    onClosed: dockPane,
    onFocus: activatePane,
  })
  const { open: openFloatingWindow, adopt: adoptFloatingWindow } =
    floatingWindows

  // Moves a pane (one image) out of the main window into a window of its
  // own (floatTab). The window opens first, and the layout may change
  // meanwhile, so the pane is checked again before it moves.
  const floatingPendingIdsRef = useRef(new Set<string>())
  const floatPane = useCallback(
    async (paneId: string) => {
      const floatable = () => {
        const pane = panesRef.current.find((candidate) => candidate.id === paneId)
        return Boolean(
          layoutRef.current &&
            findLeafWithTab(layoutRef.current.main, paneId) &&
            pane?.session &&
            !pane.loading &&
            !pane.closing &&
            canUsePane(paneId),
        )
      }
      const pending = floatingPendingIdsRef.current
      if (!layoutRef.current || pending.has(paneId) || !floatable()) return
      if (layoutRef.current.floating.length + pending.size >= MAX_FLOATING_PANES) {
        showWorkspaceNotice(
          `Up to ${MAX_FLOATING_PANES} images can float in windows of their own.`,
        )
        return
      }
      pending.add(paneId)
      const floatingWindow = await openFloatingWindow(paneId).finally(() =>
        pending.delete(paneId),
      )
      if (!floatingWindow) {
        showWorkspaceNotice('Could not open a new window for this image.')
        return
      }

      const current = layoutRef.current
      const leaf = current ? findLeafWithTab(current.main, paneId) : null
      if (!current || !leaf || !floatable()) {
        floatingWindow.close()
        return
      }
      // The last tab of the last split leaves an empty pane in its place.
      const emptyPaneId =
        tabIdsInLayout(current.main).length === 1 ? provisionEmptyPane() : null
      const next = floatTab(current, paneId, emptyPaneId)
      if (!next) {
        floatingWindow.close()
        return
      }
      // The viewer is about to move windows; keep its view for the new one.
      snapshotViewStates([paneId])
      adoptFloatingWindow(paneId, floatingWindow)
      commitLayout(next)
      // The floating pane keeps focus (and the anchor, if it had it). The
      // main window's focused split becomes the one the pane left.
      lastMainPaneIdRef.current =
        neighborTab(leaf, paneId) ?? emptyPaneId ?? lastMainPaneIdRef.current
      activatePane(paneId)
    },
    [
      activatePane,
      adoptFloatingWindow,
      canUsePane,
      commitLayout,
      openFloatingWindow,
      provisionEmptyPane,
      showWorkspaceNotice,
      snapshotViewStates,
    ],
  )

  const toggleFloating = useCallback(
    (paneId: string) => {
      if (layoutRef.current && isFloating(layoutRef.current, paneId)) {
        dockPane(paneId)
      } else {
        void floatPane(paneId)
      }
    },
    [dockPane, floatPane],
  )

  useEffect(() => {
    return subscribeNativeMenu({
      openImages: (sources) => {
        openSources(activePaneIdRef.current, sources)
      },
      closeImage: () => {
        void closeTab(activePaneIdRef.current)
      },
      nextTab: () => cycleTab(1),
      previousTab: () => cycleTab(-1),
      splitRight: () => splitPane(activePaneIdRef.current, 'row'),
      splitBelow: () => splitPane(activePaneIdRef.current, 'column'),
      mirror: () => mirrorPane(activePaneIdRef.current),
      setAnchor: () => setAnchorPaneId(activePaneIdRef.current),
      matchToAnchor: () => matchVisiblePanesViewTo(anchorPaneId),
      toggleSync: () => setSynchronized((current) => !current),
      toggleMaximized: () => toggleMaximized(activePaneIdRef.current),
      toggleFloating: () => toggleFloating(activePaneIdRef.current),
      closePane: () => void closePane(activePaneIdRef.current),
    })
  }, [
    anchorPaneId,
    closeTab,
    closePane,
    cycleTab,
    matchVisiblePanesViewTo,
    mirrorPane,
    openSources,
    splitPane,
    toggleFloating,
    toggleMaximized,
  ])

  // Everything on screen (split fronts and floating panes), for linking.
  const onScreenPaneIds = useMemo(() => shownPaneIds(layout), [layout])
  const activePane = panes.find((pane) => pane.id === activePaneId)
  const linkablePaneIds = onScreenPaneIds.filter((paneId) => {
    const pane = panes.find((candidate) => candidate.id === paneId)
    return pane?.session != null && !pane.closing
  })
  const canLink =
    linkablePaneIds.length > 1 && linkablePaneIds.includes(anchorPaneId)
  const synchronizationEligiblePaneCount = onScreenPaneIds.filter((paneId) => {
    const pane = panes.find((candidate) => candidate.id === paneId)
    return Boolean(
      pane && !pane.closing && (pane.session != null || pane.loading),
    )
  }).length
  const commandsFor = useMemo(
    () =>
      paneCommands({
        layout,
        panes,
        anchorPaneId,
        canLink,
        synchronized,
        maxFloatingPanes: MAX_FLOATING_PANES,
      }),
    [anchorPaneId, canLink, layout, panes, synchronized],
  )
  const activeCommands = useMemo(
    () => (activePane ? commandsFor(activePane) : null),
    [activePane, commandsFor],
  )
  const activeTabCount = useMemo(
    () => findSplit(layout, activePaneId)?.tabs.length ?? 0,
    [activePaneId, layout],
  )
  const activeHasError = activePane?.error != null
  useEffect(() => {
    if (!activeCommands) return
    reportMenuState({
      ...activeCommands,
      canCloseTab:
        activeCommands.hasImage || activeTabCount > 1 || activeHasError,
      canSwitchTabs: activeTabCount > 1,
    })
  }, [activeCommands, activeHasError, activeTabCount])

  useEffect(() => {
    if (linkablePaneIds.includes(anchorPaneId)) return
    const anchorPane = panes.find((pane) => pane.id === anchorPaneId)
    if (
      onScreenPaneIds.includes(anchorPaneId) &&
      !anchorPane?.closing &&
      (anchorPane?.session != null || anchorPane?.loading)
    ) {
      return
    }
    const fallbackPaneId =
      linkablePaneIds[0] ??
      onScreenPaneIds.find(
        (paneId) => !panes.find((pane) => pane.id === paneId)?.closing,
      )
    if (fallbackPaneId && fallbackPaneId !== anchorPaneId) {
      setAnchorPaneId(fallbackPaneId)
    }
  }, [anchorPaneId, linkablePaneIds, panes, onScreenPaneIds])

  useEffect(() => {
    // A replacement briefly blanks its pane for the required two-frame Viv
    // retirement while `loading` remains true. Treat that pane as eligible so
    // synchronization survives replacement, but turn it off after a real
    // image/pane close instead of leaving a checked, disabled command behind.
    if (synchronizationEligiblePaneCount < 2 && synchronized) {
      setSynchronized(false)
    }
  }, [synchronizationEligiblePaneCount, synchronized])

  useEffect(() => {
    if (
      (openTool === 'channels' ||
        openTool === 'info' ||
        openTool === 'annotations') &&
      activePane?.session == null
    ) {
      setOpenTool(null)
    }
  }, [activePane?.session, openTool])

  const setSynchronizationAnchor = useCallback(
    (paneId: string) => {
      const pane = panes.find((candidate) => candidate.id === paneId)
      if (!pane?.session || pane.closing || !onScreenPaneIds.includes(paneId)) {
        return
      }
      setAnchorPaneId(paneId)
    },
    [panes, onScreenPaneIds],
  )

  const matchToAnchor = useCallback(() => {
    if (canLink) matchVisiblePanesViewTo(anchorPaneId)
  }, [anchorPaneId, canLink, matchVisiblePanesViewTo])

  const handleViewStateChange = useCallback(
    (paneId: string, viewState: PanZoomViewState) => {
      recordViewState(paneId, viewState, synchronizedRef.current)
    },
    [recordViewState],
  )

  // Fixed chrome (title bar, tool rail) frames the split area; inspectors and
  // the annotation toolbar float over the slides and never resize them.
  return (
    <div className="app-workspace">
      <TitleBar
        hasImage={activeCommands?.hasImage ?? false}
        canLink={canLink}
        synchronized={synchronized}
        onSplitRight={() => splitPane(activePaneIdRef.current, 'row')}
        onSplitBelow={() => splitPane(activePaneIdRef.current, 'column')}
        onMirror={() => mirrorPane(activePaneIdRef.current)}
        onToggleSynchronized={() => setSynchronized((current) => !current)}
        onOpenImage={() => fileInputRef.current?.click()}
      />
      <input
        ref={fileInputRef}
        className="app-file-input"
        type="file"
        accept={IMAGE_FILE_ACCEPT}
        multiple
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? [])
          if (files.length > 0) openSources(activePaneIdRef.current, files)
          event.currentTarget.value = ''
        }}
      />
      <PaneLayout
        panes={panes}
        layout={layout}
        floatingContainers={floatingWindows.containers}
        commandsFor={commandsFor}
        activePaneId={activePaneId}
        onActivate={activatePane}
        onOpenSources={openSources}
        openTool={openTool}
        onOpenToolChange={setOpenTool}
        annotationListOpen={annotationListOpen}
        onAnnotationListOpenChange={setAnnotationListOpen}
        paneActionCallbacks={{
          closeImage: (paneId) => void closeTab(paneId),
          splitPane,
          mirrorPane,
          setAnchor: setSynchronizationAnchor,
          matchToAnchor,
          toggleSynchronized: () =>
            setSynchronized((current) => !current),
          toggleMaximized,
          toggleFloating,
          closePane: (paneId) => void closePane(paneId),
        }}
        onPaneDrop={moveTab}
        onSelectTab={showTab}
        onCloseTab={(paneId) => void closeTab(paneId)}
        onTabDrop={moveTabToIndex}
        liveViewerIds={liveViewerIds}
        onDismissError={dismissError}
        registerViewportController={registerViewportController}
        onViewStateChange={handleViewStateChange}
        onResize={(splitId, dividerIndex, deltaRatio) => {
          if (!layoutRef.current) return
          commitMain(
            resizeLayoutSplit(
              layoutRef.current.main,
              splitId,
              dividerIndex,
              deltaRatio,
            ),
          )
        }}
        onResetSizes={() => {
          if (layoutRef.current) {
            commitMain(resetLayoutSizes(layoutRef.current.main))
          }
        }}
      />
      {/* The tool rail strip; the focused split's chrome fills it with
          buttons (ViewerChrome). */}
      <aside className="app-tool-rail-strip" aria-hidden="true" />
      {workspaceNotice && (
        <div
          key={workspaceNotice.id}
          className="app-workspace-notice"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {workspaceNotice.message}
        </div>
      )}
    </div>
  )
}
