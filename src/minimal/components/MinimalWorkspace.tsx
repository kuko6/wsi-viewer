import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  paneIdsInLayout,
  removePaneFromLayout,
  replacePaneWithSplit,
  resetLayoutSizes,
  resizeLayoutSplit,
  type LayoutDirection,
  type LayoutNode,
} from '../../lib/paneLayout'
import { useMinimalPanePool } from '../useMinimalPanePool'
import {
  reportMinimalMenuState,
  subscribeMinimalMenu,
} from '../nativeMenu'
import { MinimalPaneLayout } from './MinimalPaneLayout'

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
    recordViewState,
  } = useMinimalPanePool(isPaneVisible)
  const [layout, setLayout] = useState<LayoutNode>(() => ({
    type: 'pane',
    paneId: panes[0].id,
  }))
  if (!layoutRef.current) layoutRef.current = layout
  const [activePaneId, setActivePaneId] = useState(panes[0].id)
  const activePaneIdRef = useRef(activePaneId)
  const closingPaneIdsRef = useRef(new Set<string>())

  const commitLayout = useCallback((next: LayoutNode) => {
    layoutRef.current = next
    setLayout(next)
  }, [])

  const activatePane = useCallback(
    (paneId: string) => {
      if (!canUsePane(paneId)) return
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
      closePane: () => void closePane(activePaneIdRef.current),
    })
  }, [closeImage, closePane, mirrorPane, openSource, splitPane])

  const visiblePaneIds = useMemo(() => paneIdsInLayout(layout), [layout])
  const activePane = panes.find((pane) => pane.id === activePaneId)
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
    })
  }, [activePane?.closing, activePane?.session, availablePaneCount])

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
      onDismissError={dismissError}
      onViewStateChange={recordViewState}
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
