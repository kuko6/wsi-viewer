import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ImageSource } from '../../lib/loaders'
import {
  addTabs,
  findLeafWithTab,
  moveTabToEdge,
  moveTabToSplit,
  paneIdsInLayout,
  paneLeaf,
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
import { useMinimalPanePool } from '../useMinimalPanePool'
import type { PanZoomViewState } from '../model/viewport'
import {
  reportMinimalMenuState,
  subscribeMinimalMenu,
} from '../nativeMenu'
import { IMAGE_FILE_ACCEPT } from '../lib/imageFileAccept'
import { MinimalPaneLayout } from './MinimalPaneLayout'
import type { MinimalViewerTool } from './MinimalViewerChrome'
import { TitleBar } from './TitleBar'

const MAX_VISIBLE_PANES = 4
// Every pane, front tab or not, keeps its own mounted Viv canvas and WebGL
// context, and Chromium starts dropping the oldest contexts past 16. Parked
// panes are reused before new ones are made, so capping the panes in the
// layout (images in tabs plus empty splits) also caps the pool.
const MAX_OPEN_PANES = 8
const WORKSPACE_NOTICE_DURATION_MS = 3200

export function MinimalWorkspace() {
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
    recordViewState,
    matchVisiblePanesViewTo,
  } = useMinimalPanePool(isPaneOpen, isPaneVisible)
  const panesRef = useRef(panes)
  panesRef.current = panes
  const [layout, setLayout] = useState<LayoutNode>(() => paneLeaf(panes[0].id))
  if (!layoutRef.current) layoutRef.current = layout
  const [activePaneId, setActivePaneId] = useState(panes[0].id)
  const [openTool, setOpenTool] = useState<MinimalViewerTool>(null)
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
  const synchronizedRef = useRef(synchronized)
  synchronizedRef.current = synchronized
  const closingPaneIdsRef = useRef(new Set<string>())
  // Tabs being closed one by one (closeTab), as opposed to whole splits.
  const closingTabIdsRef = useRef(new Set<string>())
  // The title bar's Open image picker; it opens into the focused split.
  const fileInputRef = useRef<HTMLInputElement>(null)

  const commitLayout = useCallback((next: LayoutNode) => {
    layoutRef.current = next
    setLayout(next)
  }, [])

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
    return subscribeMinimalMenu({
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
  useEffect(() => {
    const hasImage = activePane?.session != null && !activePane.closing
    reportMinimalMenuState({
      hasImage,
      canCloseTab: hasImage || activeTabCount > 1 || activeHasError,
      canSwitchTabs: activeTabCount > 1,
      canMirror: hasImage,
      canClosePane: availablePaneCount > 1,
      canLink,
      synchronized,
      activeIsAnchor: activePane?.id === anchorPaneId,
    })
  }, [
    activePane?.closing,
    activePane?.session,
    activePane?.id,
    activeHasError,
    activeTabCount,
    anchorPaneId,
    availablePaneCount,
    canLink,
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
    <div className="minimal-workspace">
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
        className="minimal-file-input"
        type="file"
        accept={IMAGE_FILE_ACCEPT}
        multiple
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? [])
          if (files.length > 0) openSources(activePaneIdRef.current, files)
          event.currentTarget.value = ''
        }}
      />
      <MinimalPaneLayout
        panes={panes}
        layout={layout}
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
          closePane: (paneId) => void closePane(paneId),
        }}
        onPaneDrop={moveTab}
        onSelectTab={showTab}
        onCloseTab={(paneId) => void closeTab(paneId)}
        onTabDrop={moveTabToIndex}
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
          buttons (MinimalViewerChrome). */}
      <aside className="minimal-tool-rail-strip" aria-hidden="true" />
      {workspaceNotice && (
        <div
          key={workspaceNotice.id}
          className="minimal-workspace-notice"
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
