import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

// How long the pointer rests on a name before it shows in full, as long as a
// tab's (TabBar).
const NAME_TOOLTIP_DELAY_MS = 350

// Whether any of the name is out of sight: cut off with an ellipsis, or under
// `coveredBy` (hover actions laid over the end of a row).
function nameIsCutOff(name: HTMLElement, coveredBy: Element | null | undefined) {
  const bounds = name.getBoundingClientRect()
  const coverLeft = coveredBy?.getBoundingClientRect().left ?? Infinity
  // scrollWidth is rounded to whole pixels.
  return bounds.left + name.scrollWidth > Math.min(bounds.right, coverLeft) + 1
}

export type NameTooltipTarget = {
  // The row the tooltip goes under; it stays within the row's width.
  row: Element
  // The element that truncates the name.
  name: HTMLElement
  text: string
  coveredBy?: Element | null
}

// A cut-off name in full, under its row after a short rest, like a tab's
// name. Only for cut-off names: in a long list, one on every row would be
// noise. It is fixed to the window in a portal so a scrolling list cannot
// clip it, which is why scrolling hides it. Rows call show on pointer enter
// and hide on leave, press and wheel, and the hook's owner (a row or a whole
// list) renders `element`. Rows drop their native title for the name, or both
// would show.
export function useMinimalNameTooltip() {
  const [tooltip, setTooltip] = useState<{
    text: string
    left: number
    top: number
    maxWidth: number
  } | null>(null)
  const timerRef = useRef<number | null>(null)

  const hide = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    setTooltip(null)
  }

  const show = (target: NameTooltipTarget) => {
    hide()
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      const { row, name, text, coveredBy } = target
      if (!name.isConnected || !nameIsCutOff(name, coveredBy)) return
      const rowBounds = row.getBoundingClientRect()
      const left = name.getBoundingClientRect().left
      setTooltip({ text, left, top: rowBounds.bottom, maxWidth: rowBounds.right - left })
    }, NAME_TOOLTIP_DELAY_MS)
  }

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    },
    [],
  )

  const element = tooltip && createPortal(
    <div
      className="minimal-name-tooltip"
      aria-hidden="true"
      style={{ left: tooltip.left, top: tooltip.top, maxWidth: tooltip.maxWidth }}
    >
      {tooltip.text}
    </div>,
    document.body,
  )

  return { show, hide, element }
}
