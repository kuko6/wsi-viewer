import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { getDefaultInitialViewState } from '@hms-dbmi/viv'
import type { LoadedImage } from '../types'

type ComputedViewState = ReturnType<typeof getDefaultInitialViewState>

type UsePaneViewportArgs = {
  image: LoadedImage | null
  containerRef: RefObject<HTMLDivElement | null>
  viewState: unknown | null
  onComputedViewState: (viewState: ComputedViewState) => void
}

export function usePaneViewport({
  image,
  containerRef,
  viewState,
  onComputedViewState,
}: UsePaneViewportArgs) {
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 })
  const viewStateRef = useRef(viewState)
  const onComputedViewStateRef = useRef(onComputedViewState)
  viewStateRef.current = viewState
  onComputedViewStateRef.current = onComputedViewState

  useEffect(() => {
    const element = containerRef.current
    if (!element) return
    // ResizeObserver fires between layout and paint. Deck.gl's own observer
    // resizes the WebGL canvas in the same window, so React must commit the
    // matching DetailView dimensions synchronously to avoid a one-frame
    // black-bar/cropped-image flash during divider drags.
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      flushSync(() => {
        setDimensions((previous) =>
          previous.width === width && previous.height === height
            ? previous
            : { width, height },
        )
      })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [containerRef])

  const initialViewState = useMemo(() => {
    if (
      !image ||
      dimensions.width === 0 ||
      dimensions.height === 0
    ) {
      return null
    }
    return getDefaultInitialViewState(
      image.loader,
      { height: dimensions.height, width: dimensions.width },
      0.5,
    )
  }, [dimensions.height, dimensions.width, image])

  useEffect(() => {
    if (initialViewState && viewStateRef.current === null) {
      onComputedViewStateRef.current(initialViewState)
    }
  }, [initialViewState])

  return {
    dimensions,
    initialViewState,
  }
}
