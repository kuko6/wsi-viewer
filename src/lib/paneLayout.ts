import type { PaneDropZone } from '../types'

export type LayoutDirection = 'row' | 'column'
export type LayoutNode =
  | { type: 'pane'; paneId: string }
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

export function replacePaneWithSplit(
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
    const replacementSize =
      nextSizes[directIndex] / (newPaneIds.length + 1)
    nextSizes[directIndex] = replacementSize
    nextChildren.splice(
      directIndex + 1,
      0,
      ...newPaneIds.map(
        (id) => ({ type: 'pane', paneId: id }) as LayoutNode,
      ),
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

export function removePaneFromLayout(
  node: LayoutNode,
  paneId: string,
): LayoutNode | null {
  if (node.type === 'pane') {
    return node.paneId === paneId ? null : node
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

export function swapLayoutPanes(
  node: LayoutNode,
  idA: string,
  idB: string,
): LayoutNode {
  if (node.type === 'pane') {
    if (node.paneId === idA) return { ...node, paneId: idB }
    if (node.paneId === idB) return { ...node, paneId: idA }
    return node
  }
  return {
    ...node,
    children: node.children.map((child) =>
      swapLayoutPanes(child, idA, idB),
    ),
  }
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

export function paneIdsInLayout(node: LayoutNode): string[] {
  if (node.type === 'pane') return [node.paneId]
  return node.children.flatMap(paneIdsInLayout)
}

export function reorderPanesForLayout<T extends { id: string }>(
  panes: T[],
  node: LayoutNode,
): T[] {
  const byId = new Map(panes.map((pane) => [pane.id, pane]))
  return paneIdsInLayout(node)
    .map((id) => byId.get(id))
    .filter((pane): pane is T => pane !== undefined)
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

export function movePaneToEdge(
  node: LayoutNode,
  sourceId: string,
  targetId: string,
  zone: Exclude<PaneDropZone, 'center'>,
  splitId: string,
): LayoutNode {
  const withoutSource = removePaneFromLayout(node, sourceId)
  if (!withoutSource) return node
  return insertPanesAtEdge(
    withoutSource,
    targetId,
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
