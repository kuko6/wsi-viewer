import {
  addTabs,
  findLeafWithTab,
  layoutLeaves,
  paneIdsInLayout,
  paneLeaf,
  removePaneFromLayout,
  removeTab,
  resetLayoutSizes,
  type LayoutLeaf,
  type LayoutNode,
} from './paneLayout'

// Every place a pane is shown: the split tree of the main window, and the
// panes floated into windows of their own. A floating window holds one
// image, so it is a one-tab leaf; they are kept in the order they floated.
// A floating pane is open and on screen exactly like a split's front tab, so
// the queries below count it with the splits and the pane pool treats both
// alike (sessions kept, views synced, a live viewer).
export type WorkspaceLayout = {
  main: LayoutNode
  floating: readonly LayoutLeaf[]
}

export function workspaceLayout(paneId: string): WorkspaceLayout {
  return { main: paneLeaf(paneId), floating: [] }
}

function workspaceLeaves(layout: WorkspaceLayout): LayoutLeaf[] {
  return [...layoutLeaves(layout.main), ...layout.floating]
}

// The front tab of every split and every floating pane: all panes on screen.
export function shownPaneIds(layout: WorkspaceLayout): string[] {
  return workspaceLeaves(layout).map((leaf) => leaf.paneId)
}

// Every pane in a split or a floating window, in front or not.
export function openPaneIds(layout: WorkspaceLayout): string[] {
  return workspaceLeaves(layout).flatMap((leaf) => leaf.tabs)
}

// The split, or the floating window, holding paneId.
export function findSplit(
  layout: WorkspaceLayout,
  paneId: string,
): LayoutLeaf | null {
  return (
    workspaceLeaves(layout).find((leaf) => leaf.tabs.includes(paneId)) ?? null
  )
}

export function isFloating(layout: WorkspaceLayout, paneId: string): boolean {
  return layout.floating.some((leaf) => leaf.paneId === paneId)
}

// Whether the split or floating window whose front tab is paneId may close.
// The main window always keeps one split (its empty workspace); `closing`
// lists splits already on their way out.
export function canCloseSplit(
  layout: WorkspaceLayout,
  paneId: string,
  closing: ReadonlySet<string>,
): boolean {
  if (closing.has(paneId)) return false
  if (isFloating(layout, paneId)) return true
  const remaining = paneIdsInLayout(layout.main).filter(
    (id) => !closing.has(id),
  )
  return remaining.length > 1 && remaining.includes(paneId)
}

// Moves one tab out of the main window into a floating window of its own.
// Its split goes with its last tab, and the last split left keeps
// `emptyPaneId` in its place, as when its last image closes; null when it
// is needed and missing.
export function floatTab(
  layout: WorkspaceLayout,
  paneId: string,
  emptyPaneId: string | null,
): WorkspaceLayout | null {
  const leaf = findLeafWithTab(layout.main, paneId)
  if (!leaf) return null
  let main: LayoutNode | null
  if (leaf.tabs.length > 1) {
    main = removeTab(layout.main, paneId)
  } else {
    const remaining = removePaneFromLayout(layout.main, paneId)
    main = remaining
      ? resetLayoutSizes(remaining)
      : emptyPaneId
        ? paneLeaf(emptyPaneId)
        : null
  }
  if (!main) return null
  return { main, floating: [...layout.floating, paneLeaf(paneId)] }
}

// Puts a floating pane back as the front tab of the split holding
// `targetPaneId`.
export function dockTab(
  layout: WorkspaceLayout,
  paneId: string,
  targetPaneId: string,
): WorkspaceLayout {
  return {
    main: addTabs(layout.main, targetPaneId, [paneId], paneId),
    floating: layout.floating.filter((leaf) => leaf.paneId !== paneId),
  }
}

// Takes away the split or floating window whose front tab is paneId, once
// its tabs have closed. Null for the main window's last split.
export function removeSplit(
  layout: WorkspaceLayout,
  paneId: string,
): WorkspaceLayout | null {
  if (isFloating(layout, paneId)) {
    return {
      ...layout,
      floating: layout.floating.filter((leaf) => leaf.paneId !== paneId),
    }
  }
  const main = removePaneFromLayout(layout.main, paneId)
  return main && { ...layout, main: resetLayoutSizes(main) }
}
