import { findLeafWithTab, paneIdsInLayout } from '../../lib/paneLayout'
import {
  canCloseSplit,
  findSplit,
  isFloating,
  type WorkspaceLayout,
} from '../../lib/workspaceLayout'
import type { PaneState } from './paneState'

// What a pane's commands may do right now. The Pane inspector, the right
// click and split menus, the tab bar and the native Pane menu (for the
// focused pane) all read this one state, so they cannot disagree.
export type PaneCommandState = {
  hasImage: boolean
  loading: boolean
  isAnchor: boolean
  // Other panes on screen can follow the anchor's view.
  canLink: boolean
  synchronized: boolean
  canClosePane: boolean
  // The pane's split fills the split area / there are other splits to cover.
  maximized: boolean
  canMaximize: boolean
  // The pane is in a window of its own / may move into one.
  floating: boolean
  canFloat: boolean
}

// The command state of any pane in this workspace. What is shared by every
// pane is worked out once, here; the returned function only adds the pane.
export function paneCommands(workspace: {
  layout: WorkspaceLayout
  panes: readonly PaneState[]
  anchorPaneId: string
  canLink: boolean
  synchronized: boolean
  maxFloatingPanes: number
}): (pane: PaneState) => PaneCommandState {
  const { layout } = workspace
  const closing = new Set(
    workspace.panes.filter((pane) => pane.closing).map((pane) => pane.id),
  )
  const splitCount = paneIdsInLayout(layout.main).length
  const canFloatMore = layout.floating.length < workspace.maxFloatingPanes
  return (pane) => {
    const split = findSplit(layout, pane.id)
    const floating = isFloating(layout, pane.id)
    const inMainWindow = findLeafWithTab(layout.main, pane.id) !== null
    const hasImage = pane.session !== null && !pane.closing
    return {
      hasImage,
      loading: pane.loading,
      isAnchor: pane.id === workspace.anchorPaneId,
      canLink: workspace.canLink,
      synchronized: workspace.synchronized,
      canClosePane:
        split !== null && canCloseSplit(layout, split.paneId, closing),
      maximized: split?.maximized === true,
      canMaximize: inMainWindow && splitCount > 1,
      floating,
      canFloat:
        floating || (inMainWindow && hasImage && !pane.loading && canFloatMore),
    }
  }
}
