import type { PaneDropZone } from '../types'

export type LayoutDirection = 'row' | 'column'
// A leaf is one split on screen. `tabs` lists every pane (one image each) in
// that split, in tab order; `paneId` is the tab in front, the only one laid
// out visibly. The others stay mounted but hidden (see PaneLayout), so
// each keeps its own view, channels and annotation state. `maximized` marks
// the one split filling the whole split area (setMaximizedSplit).
export type LayoutLeaf = {
  type: 'pane'
  paneId: string
  tabs: string[]
  maximized?: boolean
}
export type LayoutNode =
  | LayoutLeaf
  | {
      type: 'split'
      id: string
      direction: LayoutDirection
      children: LayoutNode[]
      sizes: number[]
    }

export type LayoutRect = {
  x: number
  y: number
  width: number
  height: number
}

export type LayoutDivider = LayoutRect & {
  key: string
  splitId: string
  dividerIndex: number
  direction: LayoutDirection
  parentExtent: number
}

const MIN_LAYOUT_SIZE = 0.05
const DIVIDER_SIZE = 6

export function paneLeaf(paneId: string): LayoutLeaf {
  return { type: 'pane', paneId, tabs: [paneId] }
}

export function replacePaneWithSplit(
  node: LayoutNode,
  paneId: string,
  newPaneIds: string[],
  direction: LayoutDirection,
  splitId: string,
): LayoutNode {
  if (node.type === 'pane') {
    if (node.paneId !== paneId) return node
    return {
      type: 'split',
      id: splitId,
      direction,
      children: [node, ...newPaneIds.map(paneLeaf)],
      sizes: [1, ...newPaneIds.map(() => 1)],
    }
  }

  const directIndex = node.children.findIndex(
    (child) => child.type === 'pane' && child.paneId === paneId,
  )
  if (node.direction === direction && directIndex !== -1) {
    const nextChildren = [...node.children]
    const nextSizes = [...node.sizes]
    const replacementSize =
      nextSizes[directIndex] / (newPaneIds.length + 1)
    nextSizes[directIndex] = replacementSize
    nextChildren.splice(directIndex + 1, 0, ...newPaneIds.map(paneLeaf))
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
      replacePaneWithSplit(
        child,
        paneId,
        newPaneIds,
        direction,
        splitId,
      ),
    ),
  }
}

// Removes the whole split (every tab) that holds paneId.
export function removePaneFromLayout(
  node: LayoutNode,
  paneId: string,
): LayoutNode | null {
  if (node.type === 'pane') {
    return node.tabs.includes(paneId) ? null : node
  }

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

export function resetLayoutSizes(node: LayoutNode): LayoutNode {
  if (node.type === 'pane') return node
  return {
    ...node,
    children: node.children.map(resetLayoutSizes),
    sizes: node.children.map(() => 1),
  }
}

export function resizeLayoutSplit(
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
    // smaller than the normal clamp. Never permit a negative sibling.
    const minimum = Math.min(MIN_LAYOUT_SIZE, pairTotal / 2)
    const first = Math.max(
      minimum,
      Math.min(
        pairTotal - minimum,
        sizes[dividerIndex] + delta,
      ),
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

// The panes in front, one per split: the ones laid out on screen.
export function paneIdsInLayout(node: LayoutNode): string[] {
  if (node.type === 'pane') return [node.paneId]
  return node.children.flatMap(paneIdsInLayout)
}

export function layoutLeaves(node: LayoutNode): LayoutLeaf[] {
  if (node.type === 'pane') return [node]
  return node.children.flatMap(layoutLeaves)
}

// Every pane in a split, in front or not.
export function tabIdsInLayout(node: LayoutNode): string[] {
  return layoutLeaves(node).flatMap((leaf) => leaf.tabs)
}

// Every pane, most recently shown first: panes on screen, then other tabs by
// when they last were, then tabs never shown, then parked panes. The workspace
// gives viewers to the head of this list, so tabs never shown and parked panes
// only lose theirs once the workspace outgrows its budget.
export function rankPanesByRecency(
  previous: readonly string[],
  visible: readonly string[],
  open: readonly string[],
  all: readonly string[],
): string[] {
  const openIds = new Set(open)
  return [
    ...new Set([
      ...visible,
      ...previous.filter((id) => openIds.has(id)),
      ...open,
      ...all,
    ]),
  ]
}

export function findLeafWithTab(
  node: LayoutNode,
  paneId: string,
): LayoutLeaf | null {
  return layoutLeaves(node).find((leaf) => leaf.tabs.includes(paneId)) ?? null
}

function mapLeafWithTab(
  node: LayoutNode,
  paneId: string,
  update: (leaf: LayoutLeaf) => LayoutLeaf,
): LayoutNode {
  if (node.type === 'pane') {
    return node.tabs.includes(paneId) ? update(node) : node
  }
  return {
    ...node,
    children: node.children.map((child) =>
      mapLeafWithTab(child, paneId, update),
    ),
  }
}

function mapLeaves(
  node: LayoutNode,
  update: (leaf: LayoutLeaf) => LayoutLeaf,
): LayoutNode {
  if (node.type === 'pane') return update(node)
  return {
    ...node,
    children: node.children.map((child) => mapLeaves(child, update)),
  }
}

export function maximizedSplit(node: LayoutNode): LayoutLeaf | null {
  return layoutLeaves(node).find((leaf) => leaf.maximized) ?? null
}

// Maximizes the split holding paneId, or restores the layout (null).
export function setMaximizedSplit(
  node: LayoutNode,
  paneId: string | null,
): LayoutNode {
  return mapLeaves(node, (leaf) => {
    const maximized = paneId !== null && leaf.tabs.includes(paneId)
    return maximized === Boolean(leaf.maximized) ? leaf : { ...leaf, maximized }
  })
}

// The flag is on the split's leaf, which every tab change copies, so a
// maximized split stays maximized while its tabs switch, move or close.
// Adding or removing a split restores the layout: a new split would
// otherwise open out of sight, and a closed one leaves a different layout
// to look at.
export function keepMaximizedSplit(
  previous: LayoutNode,
  next: LayoutNode,
): LayoutNode {
  if (
    !maximizedSplit(next) ||
    layoutLeaves(next).length === layoutLeaves(previous).length
  ) {
    return next
  }
  return setMaximizedSplit(next, null)
}

export function selectTab(node: LayoutNode, paneId: string): LayoutNode {
  return mapLeafWithTab(node, paneId, (leaf) =>
    leaf.paneId === paneId ? leaf : { ...leaf, paneId },
  )
}

// Inserts new tabs into the split holding `besidePaneId`, right after that
// tab (or at `index`), and brings `front` to the front.
export function addTabs(
  node: LayoutNode,
  besidePaneId: string,
  paneIds: readonly string[],
  front: string,
  index?: number,
): LayoutNode {
  return mapLeafWithTab(node, besidePaneId, (leaf) => {
    const tabs = [...leaf.tabs]
    const at = Math.max(
      0,
      Math.min(tabs.length, index ?? tabs.indexOf(besidePaneId) + 1),
    )
    tabs.splice(at, 0, ...paneIds)
    return { ...leaf, tabs, paneId: front }
  })
}

// The split that takes focus when the one fronted by `paneId` closes: the
// next in layout order, else the previous, skipping splits closing too.
export function neighborSplit(
  node: LayoutNode,
  paneId: string,
  closing: ReadonlySet<string>,
): string | null {
  const splits = paneIdsInLayout(node)
  const index = splits.indexOf(paneId)
  const open = (id: string) => !closing.has(id)
  return (
    splits.slice(index + 1).find(open) ??
    splits.slice(0, index).reverse().find(open) ??
    null
  )
}

// The tab that takes the front when `paneId` leaves its split: the next one
// to the right, else the one to the left (as in editors).
export function neighborTab(leaf: LayoutLeaf, paneId: string): string | null {
  const index = leaf.tabs.indexOf(paneId)
  return leaf.tabs[index + 1] ?? leaf.tabs[index - 1] ?? null
}

// Takes one tab out of its split. The split goes away with its last tab.
export function removeTab(
  node: LayoutNode,
  paneId: string,
): LayoutNode | null {
  const leaf = findLeafWithTab(node, paneId)
  if (!leaf) return node
  if (leaf.tabs.length === 1) return removePaneFromLayout(node, paneId)
  return mapLeafWithTab(node, paneId, (current) => ({
    ...current,
    tabs: current.tabs.filter((id) => id !== paneId),
    paneId:
      current.paneId === paneId
        ? (neighborTab(current, paneId) as string)
        : current.paneId,
  }))
}

// Moves a tab into the split holding `targetPaneId` at `index` (the end by
// default) and brings it to the front. Within one split this reorders.
export function moveTabToSplit(
  node: LayoutNode,
  paneId: string,
  targetPaneId: string,
  index?: number,
): LayoutNode {
  const source = findLeafWithTab(node, paneId)
  const target = findLeafWithTab(node, targetPaneId)
  if (!source || !target) return node
  if (source === target) {
    return mapLeafWithTab(node, paneId, (leaf) => {
      const tabs = leaf.tabs.filter((id) => id !== paneId)
      const from = leaf.tabs.indexOf(paneId)
      // `index` counts the dragged tab's old slot; drop it from the count.
      let at = index ?? tabs.length
      if (from < at) at -= 1
      tabs.splice(Math.max(0, Math.min(tabs.length, at)), 0, paneId)
      return { ...leaf, tabs, paneId }
    })
  }
  const without = removeTab(node, paneId)
  if (!without) return node
  return addTabs(without, targetPaneId, [paneId], paneId, index ?? target.tabs.length)
}

export function insertPanesAtEdge(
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
    const children = paneIds.map(paneLeaf)
    const target = node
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
    const inserted = paneIds.map(paneLeaf)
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
      insertPanesAtEdge(
        child,
        targetId,
        paneIds,
        zone,
        splitId,
      ),
    ),
  }
}

// Moves one tab out into a new split at an edge of the split holding
// `targetId`. That can be its own split, when it has other tabs.
export function moveTabToEdge(
  node: LayoutNode,
  sourceId: string,
  targetId: string,
  zone: Exclude<PaneDropZone, 'center'>,
  splitId: string,
): LayoutNode {
  const source = findLeafWithTab(node, sourceId)
  const target = findLeafWithTab(node, targetId)
  if (!source || !target) return node
  if (source === target && source.tabs.length === 1) return node
  const withoutSource = removeTab(node, sourceId)
  if (!withoutSource) return node
  // The target split's front tab may have changed when the source left it.
  const remainingTarget =
    source === target
      ? findLeafWithTab(
          withoutSource,
          target.tabs.find((id) => id !== sourceId) as string,
        )
      : findLeafWithTab(withoutSource, targetId)
  if (!remainingTarget) return node
  return insertPanesAtEdge(
    withoutSource,
    remainingTarget.paneId,
    [sourceId],
    zone,
    splitId,
  )
}

export function buildLayoutGeometry(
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
  const usableExtent = Math.max(
    0,
    extent - DIVIDER_SIZE * (node.children.length - 1),
  )
  const totalSize = node.sizes.reduce((sum, size) => sum + size, 0)
  let cursor = 0
  let allocated = 0

  node.children.forEach((child, index) => {
    const childExtent =
      index === node.children.length - 1
        ? usableExtent - allocated
        : usableExtent * (node.sizes[index] / totalSize)
    const childRect: LayoutRect = horizontal
      ? {
          x: rect.x + cursor,
          y: rect.y,
          width: childExtent,
          height: rect.height,
        }
      : {
          x: rect.x,
          y: rect.y + cursor,
          width: rect.width,
          height: childExtent,
        }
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
