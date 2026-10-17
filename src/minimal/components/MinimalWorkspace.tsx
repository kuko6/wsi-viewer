import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ImageSource } from '../../lib/loaders'
import {
  paneIdsInLayout,
  movePaneToEdge,
  removePaneFromLayout,
  replacePaneWithSplit,
  resetLayoutSizes,
  resizeLayoutSplit,
  swapLayoutPanes,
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
const WORKSPACE_NOTICE_DURATION_MS = 3200

export function MinimalWorkspace() {
  const layoutRef = useRef<LayoutNode | null>(null)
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
  } = useMinimalPanePool(isPaneVisible)
  const [layout, setLayout] = useState<LayoutNode>(() => ({
    type: 'pane',
    paneId: panes[0].id,
  }))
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

  const splitPane = useCallback(
    (paneId: string, direction: LayoutDirection) => {
      const current = layoutRef.current
      if (!canUsePane(paneId) || !current) return
      if (paneIdsInLayout(current).length >= MAX_VISIBLE_PANES) {
        showPaneLimitNotice()
        return
      }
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
      canUsePane,
      commitLayout,
      provisionEmptyPane,
      showPaneLimitNotice,
    ],
  )

  const mirrorPane = useCallback(
    (paneId: string) => {
      const current = layoutRef.current
      if (!current || !canUsePane(paneId)) return
      if (paneIdsInLayout(current).length >= MAX_VISIBLE_PANES) {
        showPaneLimitNotice()
        return
      }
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
      canUsePane,
      commitLayout,
      mirrorPaneSession,
      showPaneLimitNotice,
    ],
  )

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

      // The first source replaces the origin pane and does not consume an
      // additional WebGL context. Every further source needs one new visible
      // pane, so release native registrations beyond the bounded capacity
      // before any image loading begins.
      const additionalPaneCapacity = Math.max(
        0,
        MAX_VISIBLE_PANES - paneIdsInLayout(current).length,
      )
      const acceptedSourceCount = Math.min(
        sources.length,
        additionalPaneCapacity + 1,
      )
      const acceptedSources = sources.slice(0, acceptedSourceCount)
      const excessSources = sources.slice(acceptedSourceCount)
      if (excessSources.length > 0) {
        discardSources(excessSources)
        showWorkspaceNotice(
          `Opening the first ${acceptedSources.length} of ${sources.length} images — the workspace is limited to ${MAX_VISIBLE_PANES} panes.`,
        )
      }

      const newPaneIds = provisionEmptyPanes(acceptedSources.length - 1)
      if (newPaneIds.length > 0) {
        commitLayout(
          replacePaneWithSplit(
            current,
            originPaneId,
            newPaneIds,
            'row',
            crypto.randomUUID(),
          ),
        )
      }

      // The layout is committed before these calls because openSource rejects
      // and releases registrations for pane IDs that are not visible yet.
      const targetPaneIds = [originPaneId, ...newPaneIds]
      acceptedSources.forEach((source, index) => {
        void openSource(targetPaneIds[index], source)
      })
    },
    [
      canUsePane,
      commitLayout,
      discardSources,
      openSource,
      provisionEmptyPanes,
      showWorkspaceNotice,
    ],
  )

  const movePane = useCallback(
    (sourceId: string, targetId: string, zone: PaneDropZone) => {
      const current = layoutRef.current
      if (!current || sourceId === targetId) return
      const visiblePaneIds = paneIdsInLayout(current)
      // Drag data can outlive a concurrent close. Validate against the latest
      // layout before moving, because movePaneToEdge removes the source before
      // it looks up the target.
      if (
        !visiblePaneIds.includes(sourceId) ||
        !visiblePaneIds.includes(targetId) ||
        !canUsePane(sourceId) ||
        !canUsePane(targetId)
      ) {
        return
      }
      const next =
        zone === 'center'
          ? swapLayoutPanes(current, sourceId, targetId)
          : movePaneToEdge(
              current,
              sourceId,
              targetId,
              zone,
              crypto.randomUUID(),
            )
      commitLayout(next)
      activatePane(sourceId)
    },
    [activatePane, canUsePane, commitLayout],
  )

  const closePane = useCallback(
    async (paneId: string) => {
      if (!layoutRef.current || !canUsePane(paneId)) return
      const closingPaneIds = closingPaneIdsRef.current
      const visiblePaneIds = paneIdsInLayout(layoutRef.current)
      if (visiblePaneIds.length - closingPaneIds.size <= 1) return
      closingPaneIds.add(paneId)

      try {
        if (activePaneIdRef.current === paneId) {
          const paneIndex = visiblePaneIds.indexOf(paneId)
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

        if (!(await closePaneRuntime(paneId)) || !layoutRef.current) return
        // The pool has already retired the session and reset the runtime.
        // removePaneFromLayout can only return null if the pane vanished from
        // the layout concurrently, in which case there is nothing left to do.
        const nextLayout = removePaneFromLayout(layoutRef.current, paneId)
        if (!nextLayout) return
        commitLayout(resetLayoutSizes(nextLayout))
      } finally {
        closingPaneIds.delete(paneId)
      }
    },
    [activatePane, canUsePane, closePaneRuntime, commitLayout],
  )

  const closePaneImage = useCallback(
    async (paneId: string) => {
      if (activePaneIdRef.current === paneId) setOpenTool(null)
      await closeImage(paneId)
    },
    [closeImage],
  )

  useEffect(() => {
    return subscribeMinimalMenu({
      openImages: (sources) => {
        openSources(activePaneIdRef.current, sources)
      },
      closeImage: () => {
        void closePaneImage(activePaneIdRef.current)
      },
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
    closePaneImage,
    closePane,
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
  useEffect(() => {
    const hasImage = activePane?.session != null && !activePane.closing
    reportMinimalMenuState({
      hasImage,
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
          closeImage: (paneId) => void closePaneImage(paneId),
          splitPane,
          mirrorPane,
          setAnchor: setSynchronizationAnchor,
          matchToAnchor,
          toggleSynchronized: () =>
            setSynchronized((current) => !current),
          closePane: (paneId) => void closePane(paneId),
        }}
        onPaneDrop={movePane}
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
