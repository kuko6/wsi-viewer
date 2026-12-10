import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ImageSource } from '../../lib/loaders'
import {
  addTabs,
  findLeafWithTab,
  followMaximizedSplit,
  layoutLeaves,
  moveTabToEdge,
  moveTabToSplit,
  paneIdsInLayout,
  paneLeaf,
  rankPanesByRecency,
  removePaneFromLayout,
  removeTab,
  replacePaneWithSplit,
  resetLayoutSizes,
  resizeLayoutSplit,
  selectTab,
  tabIdsInLayout,
  type LayoutDirection,
  type LayoutNode,
} from '../../lib/paneLayout'
import type { PaneDropZone } from '../../types'
import { usePanePool } from '../usePanePool'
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

export function Workspace() {
  const layoutRef = useRef<LayoutNode | null>(null)
  const isPaneOpen = useCallback(
    (paneId: string) =>
      layoutRef.current
        ? tabIdsInLayout(layoutRef.current).includes(paneId)
        : true,
    [],
  )
  const isPaneVisible = useCallback(
    (paneId: string) =>
      layoutRef.current
        ? paneIdsInLayout(layoutRef.current).includes(paneId)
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
  const [layout, setLayout] = useState<LayoutNode>(() => paneLeaf(panes[0].id))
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
  // The split filling the whole split area, named by its front tab, or null.
  // The others stay laid out at their own rects behind it (PaneLayout), so
  // they keep their viewers, views and sizes and restoring is instant.
  const [maximizedPaneId, setMaximizedPaneId] = useState<string | null>(null)
  const maximizedPaneIdRef = useRef(maximizedPaneId)
  const [workspaceNotice, setWorkspaceNotice] = useState<{
    id: number
    message: string
  } | null>(null)
  const noticeIdRef = useRef(0)
  const noticeTimeoutRef = useRef<number | null>(null)
  const activePaneIdRef = useRef(activePaneId)
  const synchronizedRef = useRef(synchronized)
  synchronizedRef.current = synchronized
  const closingPaneIdsRef = useRef(new Set<string>())
  // Tabs being closed one by one (closeTab), as opposed to whole splits.
  const closingTabIdsRef = useRef(new Set<string>())
  // The title bar's Open image picker; it opens into the focused split.
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Every layout change passes here, so the live set updates in the same
  // render: a tab coming to the front is never shown without its viewer.
  const commitLayout = useCallback(
    (next: LayoutNode) => {
      const previous = layoutRef.current
      layoutRef.current = next
      setLayout(next)

      const maximized = maximizedPaneIdRef.current
      if (maximized && previous) {
        const followed = followMaximizedSplit(previous, next, maximized)
        if (followed !== maximized) {
          maximizedPaneIdRef.current = followed
          setMaximizedPaneId(followed)
        }
      }

      const ranked = rankPanesByRecency(
        paneRecencyRef.current,
        paneIdsInLayout(next),
        tabIdsInLayout(next),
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
    (layoutNode: LayoutNode) => {
      if (paneIdsInLayout(layoutNode).length >= MAX_VISIBLE_PANES) {
        showPaneLimitNotice()
        return false
      }
      if (tabIdsInLayout(layoutNode).length >= MAX_OPEN_PANES) {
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
      setActivePaneId(paneId)
    },
    [canUsePane],
  )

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
      const leaf = current ? findLeafWithTab(current, paneId) : null
      if (!current || !leaf || !canUsePane(paneId)) return
      if (leaf.paneId !== paneId) {
        commitLayout(selectTab(current, paneId))
        followFrontTab(leaf.paneId, paneId)
      }
      activatePane(paneId)
    },
    [activatePane, canUsePane, commitLayout, followFrontTab],
  )

  const cycleTab = useCallback(
    (step: 1 | -1) => {
      const current = layoutRef.current
      const leaf = current
        ? findLeafWithTab(current, activePaneIdRef.current)
        : null
      if (!leaf || leaf.tabs.length < 2) return
      const index = leaf.tabs.indexOf(leaf.paneId)
      const count = leaf.tabs.length
      showTab(leaf.tabs[(index + step + count) % count])
    },
    [showTab],
  )

  // Maximizes the split holding paneId, or restores the layout when that
  // split is the maximized one. A lone split has nothing to cover.
  const toggleMaximized = useCallback(
    (paneId: string) => {
      const current = layoutRef.current
      const leaf = current ? findLeafWithTab(current, paneId) : null
      if (!current || !leaf || !canUsePane(paneId)) return
      const maximized = maximizedPaneIdRef.current
      const next =
        maximized && leaf.tabs.includes(maximized)
          ? null
          : layoutLeaves(current).length > 1
            ? leaf.paneId
            : null
      maximizedPaneIdRef.current = next
      setMaximizedPaneId(next)
      // The covered splits cannot hold focus.
      if (next) activatePane(next)
    },
    [activatePane, canUsePane],
  )

  const splitPane = useCallback(
    (paneId: string, direction: LayoutDirection) => {
      const current = layoutRef.current
      if (!canUsePane(paneId) || !current) return
      if (!canAddSplit(current)) return
      const newPaneId = provisionEmptyPane()
      commitLayout(
        replacePaneWithSplit(
          current,
          paneId,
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
      commitLayout,
      provisionEmptyPane,
    ],
  )

  const mirrorPane = useCallback(
    (paneId: string) => {
      const current = layoutRef.current
      if (!current || !canUsePane(paneId)) return
      if (!canAddSplit(current)) return
      const newPaneId = mirrorPaneSession(paneId)
      if (!newPaneId) return
      commitLayout(
        replacePaneWithSplit(
          current,
          paneId,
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
      commitLayout,
      mirrorPaneSession,
    ],
  )

  // Opened and dropped images become tabs of the split they target. An
  // empty split takes the first image itself; every further image gets a
  // pane of its own, and the first new one comes to the front.
  const openSources = useCallback(
    (originPaneId: string, sources: readonly ImageSource[]) => {
      if (sources.length === 0) return
      const current = layoutRef.current
      if (
        !current ||
        !paneIdsInLayout(current).includes(originPaneId) ||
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
        MAX_OPEN_PANES -
          tabIdsInLayout(current).length +
          (reuseOrigin ? 1 : 0),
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
        commitLayout(addTabs(current, originPaneId, newPaneIds, front))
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
      commitLayout,
      discardSources,
      followFrontTab,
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
      const current = layoutRef.current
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
      commitLayout(next)
      // Joining a split brings the tab to its front.
      if (zone === 'center') followFrontTab(targetId, sourceId)
      activatePane(sourceId)
    },
    [
      activatePane,
      canUsePane,
      commitLayout,
      followFrontTab,
      showPaneLimitNotice,
    ],
  )

  // A tab dropped on a tab bar: reorder within a split or join another one
  // at that position.
  const moveTabToIndex = useCallback(
    (sourceId: string, targetTabId: string, index: number) => {
      const current = layoutRef.current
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
      commitLayout(moveTabToSplit(current, sourceId, targetTabId, index))
      followFrontTab(targetLeaf.paneId, sourceId)
      activatePane(sourceId)
    },
    [activatePane, canUsePane, commitLayout, followFrontTab],
  )

  // Closes every tab of the split whose front tab is paneId.
  const closePane = useCallback(
    async (paneId: string) => {
      if (!layoutRef.current || !canUsePane(paneId)) return
      const leaf = findLeafWithTab(layoutRef.current, paneId)
      if (!leaf) return
      const closingPaneIds = closingPaneIdsRef.current
      const visiblePaneIds = paneIdsInLayout(layoutRef.current)
      if (visiblePaneIds.length - closingPaneIds.size <= 1) return
      closingPaneIds.add(leaf.paneId)

      try {
        if (activePaneIdRef.current === leaf.paneId) {
          const paneIndex = visiblePaneIds.indexOf(leaf.paneId)
          const fallback =
            visiblePaneIds
              .slice(paneIndex + 1)
              .find((id) => !closingPaneIds.has(id)) ??
            [...visiblePaneIds]
              .slice(0, paneIndex)
              .reverse()
              .find((id) => !closingPaneIds.has(id))
          if (fallback) activatePane(fallback)
        }

        const closed = await Promise.all(leaf.tabs.map(closePaneRuntime))
        if (!closed[leaf.tabs.indexOf(leaf.paneId)] || !layoutRef.current) {
          return
        }
        // The pool has already retired the sessions and reset the runtimes.
        // removePaneFromLayout can only return null if the split vanished
        // from the layout concurrently, in which case there is nothing left
        // to do.
        const nextLayout = removePaneFromLayout(layoutRef.current, leaf.paneId)
        if (!nextLayout) return
        commitLayout(resetLayoutSizes(nextLayout))
      } finally {
        closingPaneIds.delete(leaf.paneId)
      }
    },
    [activatePane, canUsePane, closePaneRuntime, commitLayout],
  )

  // Closes one tab. A split's last tab takes the split with it, unless it is
  // the only split left, which stays as the empty workspace. Otherwise a
  // neighbor comes to the front at once and the tab retires out of sight
  // (the pool's two-phase blank-then-release).
  const closeTab = useCallback(
    async (paneId: string) => {
      const current = layoutRef.current
      const leaf = current ? findLeafWithTab(current, paneId) : null
      if (!current || !leaf || !canUsePane(paneId)) return
      const closingTabIds = closingTabIdsRef.current
      const remaining = leaf.tabs.filter(
        (id) => id !== paneId && !closingTabIds.has(id),
      )
      if (remaining.length === 0) {
        const otherSplits =
          paneIdsInLayout(current).length - closingPaneIdsRef.current.size
        if (otherSplits > 1) {
          await closePane(leaf.paneId)
          return
        }
        if (activePaneIdRef.current === paneId) setOpenTool(null)
        await closeImage(paneId)
        return
      }
      closingTabIds.add(paneId)
      try {
        if (leaf.paneId === paneId) {
          const index = leaf.tabs.indexOf(paneId)
          const next =
            leaf.tabs.slice(index + 1).find((id) => remaining.includes(id)) ??
            remaining[remaining.length - 1]
          commitLayout(selectTab(current, next))
          followFrontTab(paneId, next)
        }
        if (!(await closePaneRuntime(paneId)) || !layoutRef.current) return
        // If the other tabs closed meanwhile this one stays as the split's
        // empty pane rather than taking the split away.
        const leafNow = findLeafWithTab(layoutRef.current, paneId)
        if (leafNow && leafNow.tabs.length > 1) {
          const nextLayout = removeTab(layoutRef.current, paneId)
          if (nextLayout) commitLayout(nextLayout)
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
      commitLayout,
      followFrontTab,
    ],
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
    toggleMaximized,
  ])

  const visiblePaneIds = useMemo(() => paneIdsInLayout(layout), [layout])
  const activePane = panes.find((pane) => pane.id === activePaneId)
  const linkablePaneIds = visiblePaneIds.filter((paneId) => {
    const pane = panes.find((candidate) => candidate.id === paneId)
    return pane?.session != null && !pane.closing
  })
  const canLink =
    linkablePaneIds.length > 1 && linkablePaneIds.includes(anchorPaneId)
  const availablePaneCount = visiblePaneIds.filter(
    (paneId) =>
      !panes.find((pane) => pane.id === paneId)?.closing,
  ).length
  const synchronizationEligiblePaneCount = visiblePaneIds.filter((paneId) => {
    const pane = panes.find((candidate) => candidate.id === paneId)
    return Boolean(
      pane && !pane.closing && (pane.session != null || pane.loading),
    )
  }).length
  const activeTabCount = useMemo(
    () => findLeafWithTab(layout, activePaneId)?.tabs.length ?? 0,
    [activePaneId, layout],
  )
  const activeHasError = activePane?.error != null
  const splitCount = visiblePaneIds.length
  const activeMaximized =
    maximizedPaneId !== null &&
    findLeafWithTab(layout, activePaneId)?.tabs.includes(maximizedPaneId) === true
  useEffect(() => {
    const hasImage = activePane?.session != null && !activePane.closing
    reportMenuState({
      hasImage,
      canCloseTab: hasImage || activeTabCount > 1 || activeHasError,
      canSwitchTabs: activeTabCount > 1,
      canMirror: hasImage,
      canClosePane: availablePaneCount > 1,
      canMaximize: splitCount > 1,
      maximized: activeMaximized,
      canLink,
      synchronized,
      activeIsAnchor: activePane?.id === anchorPaneId,
    })
  }, [
    activePane?.closing,
    activePane?.session,
    activePane?.id,
    activeHasError,
    activeMaximized,
    activeTabCount,
    anchorPaneId,
    availablePaneCount,
    canLink,
    splitCount,
    synchronized,
  ])

  useEffect(() => {
    if (linkablePaneIds.includes(anchorPaneId)) return
    const anchorPane = panes.find((pane) => pane.id === anchorPaneId)
    if (
      visiblePaneIds.includes(anchorPaneId) &&
      !anchorPane?.closing &&
      (anchorPane?.session != null || anchorPane?.loading)
    ) {
      return
    }
    const fallbackPaneId =
      linkablePaneIds[0] ??
      visiblePaneIds.find(
        (paneId) => !panes.find((pane) => pane.id === paneId)?.closing,
      )
    if (fallbackPaneId && fallbackPaneId !== anchorPaneId) {
      setAnchorPaneId(fallbackPaneId)
    }
  }, [anchorPaneId, linkablePaneIds, panes, visiblePaneIds])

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
      if (!pane?.session || pane.closing || !visiblePaneIds.includes(paneId)) {
        return
      }
      setAnchorPaneId(paneId)
    },
    [panes, visiblePaneIds],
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

  const activeHasImage = activePane?.session != null && !activePane.closing

  // Fixed chrome (title bar, tool rail) frames the split area; inspectors and
  // the annotation toolbar float over the slides and never resize them.
  return (
    <div className="app-workspace">
      <TitleBar
        hasImage={activeHasImage}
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
        maximizedPaneId={maximizedPaneId}
        activePaneId={activePaneId}
        onActivate={activatePane}
        onOpenSources={openSources}
        openTool={openTool}
        onOpenToolChange={setOpenTool}
        annotationListOpen={annotationListOpen}
        onAnnotationListOpenChange={setAnnotationListOpen}
        anchorPaneId={anchorPaneId}
        canLink={canLink}
        synchronized={synchronized}
        paneActionCallbacks={{
          closeImage: (paneId) => void closeTab(paneId),
          splitPane,
          mirrorPane,
          setAnchor: setSynchronizationAnchor,
          matchToAnchor,
          toggleSynchronized: () =>
            setSynchronized((current) => !current),
          toggleMaximized,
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
          commitLayout(
            resizeLayoutSplit(
              layoutRef.current,
              splitId,
              dividerIndex,
              deltaRatio,
            ),
          )
        }}
        onResetSizes={() => {
          if (layoutRef.current) {
            commitLayout(resetLayoutSizes(layoutRef.current))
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
