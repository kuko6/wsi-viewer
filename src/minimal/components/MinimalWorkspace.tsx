import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import {
  reportMinimalMenuState,
  subscribeMinimalMenu,
} from '../nativeMenu'
import { MinimalPaneLayout } from './MinimalPaneLayout'
import type { MinimalViewerTool } from './MinimalViewerChrome'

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
    mirrorPane: mirrorPaneSession,
    openSource,
    closeImage,
    beginPaneClose,
    finishPaneClose,
    cancelPaneClose,
    dismissError,
    registerViewportController,
    recordViewState,
    matchVisiblePanesZoomTo,
  } = useMinimalPanePool(isPaneVisible)
  const [layout, setLayout] = useState<LayoutNode>(() => ({
    type: 'pane',
    paneId: panes[0].id,
  }))
  if (!layoutRef.current) layoutRef.current = layout
  const [activePaneId, setActivePaneId] = useState(panes[0].id)
  const [openTool, setOpenTool] = useState<MinimalViewerTool>(null)
  const [toolDockHidden, setToolDockHidden] = useState(false)
  const [anchorPaneId, setAnchorPaneId] = useState(panes[0].id)
  const [synchronized, setSynchronized] = useState(false)
  const activePaneIdRef = useRef(activePaneId)
  const synchronizedRef = useRef(synchronized)
  synchronizedRef.current = synchronized
  const closingPaneIdsRef = useRef(new Set<string>())

  const commitLayout = useCallback((next: LayoutNode) => {
    layoutRef.current = next
    setLayout(next)
  }, [])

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
      if (!canUsePane(paneId) || !layoutRef.current) return
      const newPaneId = provisionEmptyPane()
      commitLayout(
        replacePaneWithSplit(
          layoutRef.current,
          paneId,
          [newPaneId],
          direction,
          crypto.randomUUID(),
        ),
      )
      activatePane(newPaneId)
    },
    [activatePane, canUsePane, commitLayout, provisionEmptyPane],
  )

  const mirrorPane = useCallback(
    (paneId: string) => {
      if (!layoutRef.current) return
      const newPaneId = mirrorPaneSession(paneId)
      if (!newPaneId) return
      commitLayout(
        replacePaneWithSplit(
          layoutRef.current,
          paneId,
          [newPaneId],
          'row',
          crypto.randomUUID(),
        ),
      )
      activatePane(newPaneId)
    },
    [activatePane, commitLayout, mirrorPaneSession],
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

      const closing = beginPaneClose(paneId)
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

      let parked = false
      try {
        if (!(await closing) || !layoutRef.current) return
        const nextLayout = removePaneFromLayout(layoutRef.current, paneId)
        if (!nextLayout) return
        commitLayout(resetLayoutSizes(nextLayout))
        finishPaneClose(paneId)
        parked = true
      } finally {
        closingPaneIds.delete(paneId)
        if (!parked) cancelPaneClose(paneId)
      }
    },
    [
      activatePane,
      beginPaneClose,
      cancelPaneClose,
      canUsePane,
      commitLayout,
      finishPaneClose,
    ],
  )

  useEffect(() => {
    return subscribeMinimalMenu({
      openImage: (source) => {
        void openSource(activePaneIdRef.current, source)
      },
      closeImage: () => {
        void closeImage(activePaneIdRef.current)
      },
      splitRight: () => splitPane(activePaneIdRef.current, 'row'),
      splitBelow: () => splitPane(activePaneIdRef.current, 'column'),
      mirror: () => mirrorPane(activePaneIdRef.current),
      setAnchor: () => setAnchorPaneId(activePaneIdRef.current),
      matchToAnchor: () => matchVisiblePanesZoomTo(anchorPaneId),
      toggleSync: () => setSynchronized((current) => !current),
      closePane: () => void closePane(activePaneIdRef.current),
    })
  }, [
    anchorPaneId,
    closeImage,
    closePane,
    matchVisiblePanesZoomTo,
    mirrorPane,
    openSource,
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
    if (availablePaneCount <= 1 && synchronized) {
      setSynchronized(false)
    }
  }, [availablePaneCount, synchronized])

  useEffect(() => {
    if (openTool === 'channels' && activePane?.session == null) {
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
    if (canLink) matchVisiblePanesZoomTo(anchorPaneId)
  }, [anchorPaneId, canLink, matchVisiblePanesZoomTo])

  const handleViewStateChange = useCallback(
    (paneId: string, viewState: object) => {
      recordViewState(paneId, viewState, synchronizedRef.current)
    },
    [recordViewState],
  )

  return (
    <MinimalPaneLayout
      panes={panes}
      layout={layout}
      activePaneId={activePaneId}
      onActivate={activatePane}
      onOpenSource={(paneId, source) => {
        void openSource(paneId, source)
      }}
      onCloseImage={(paneId) => void closeImage(paneId)}
      openTool={openTool}
      onOpenToolChange={setOpenTool}
      toolDockHidden={toolDockHidden}
      onToolDockHiddenChange={setToolDockHidden}
      anchorPaneId={anchorPaneId}
      canLink={canLink}
      synchronized={synchronized}
      onSplitPane={splitPane}
      onMirrorPane={mirrorPane}
      onSetAnchor={setSynchronizationAnchor}
      onMatchToAnchor={matchToAnchor}
      onToggleSynchronized={() =>
        setSynchronized((current) => !current)
      }
      onClosePane={(paneId) => void closePane(paneId)}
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
  )
}
