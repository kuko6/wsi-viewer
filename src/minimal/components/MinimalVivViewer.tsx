import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ColorPaletteExtension,
  DETAIL_VIEW_ID,
  DetailView,
  VivViewer,
  getDefaultInitialViewState,
} from '@hms-dbmi/viv'
import type { ImageSession } from '../model/imageSession'

const IMAGE_TILE_CACHE_SIZE = 64

// Normal image close keeps the Viv/deck canvas alive and swaps this tiny
// source in. Repeatedly destroying the canvas exercises a known luma.gl 9.2
// observer leak; changing the image layer lets deck finalize its tile cache
// while preserving the one long-lived WebGL context owned by this pane.
const BLANK_LOADER: ImageSession['loader'] = [
  {
    shape: [1, 1, 1, 1, 1],
    labels: ['t', 'c', 'z', 'y', 'x'],
    dtype: 'Uint8',
    tileSize: 256,
    meta: { photometricInterpretation: 0 },
    getTile: async () => ({
      data: new Uint8Array(0),
      width: 0,
      height: 0,
    }),
    getRaster: async () => ({
      data: new Uint8Array(0),
      width: 0,
      height: 0,
    }),
  },
]

const EMPTY_VIEW_STATE = {
  target: [0, 0, 0],
  zoom: 0,
  rotationOrbit: 0,
}

export function MinimalVivViewer(props: {
  session: ImageSession | null
  selections: { t: number; c: number; z: number }[]
  colors: [number, number, number][]
  contrastLimits: [number, number][]
  channelsVisible: boolean[]
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 })
  const [viewState, setViewState] = useState<object | null>(null)
  const sessionIdRef = useRef<string | null>(null)
  const extensions = useMemo(() => [new ColorPaletteExtension()], [])

  useLayoutEffect(() => {
    const element = containerRef.current
    if (!element) return
    const measure = () => {
      const bounds = element.getBoundingClientRect()
      const width = Math.max(1, Math.round(bounds.width))
      const height = Math.max(1, Math.round(bounds.height))
      setDimensions((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height },
      )
    }
    measure()
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.max(1, Math.round(entry.contentRect.width))
      const height = Math.max(1, Math.round(entry.contentRect.height))
      setDimensions((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height },
      )
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const detailView = useMemo(
    () =>
      new DetailView({
        id: DETAIL_VIEW_ID,
        width: Math.max(1, dimensions.width),
        height: Math.max(1, dimensions.height),
      }),
    [dimensions.height, dimensions.width],
  )

  const { session } = props

  useLayoutEffect(() => {
    const sessionId = session?.id ?? null
    if (sessionIdRef.current === sessionId) return
    sessionIdRef.current = sessionId
    setViewState(null)
  }, [session])

  useLayoutEffect(() => {
    if (
      !session ||
      viewState ||
      dimensions.width === 0 ||
      dimensions.height === 0
    ) {
      return
    }
    setViewState(
      getDefaultInitialViewState(
        session.loader,
        dimensions,
        0.5,
      ),
    )
  }, [dimensions, session, viewState])

  const hasImage = session !== null
  const layerConfig = {
    loader: session?.loader ?? BLANK_LOADER,
    selections: hasImage ? props.selections : [],
    colors: hasImage ? props.colors : [],
    contrastLimits: hasImage ? props.contrastLimits : [],
    channelsVisible: hasImage ? props.channelsVisible : [],
    extensions,
    pickable: false,
    maxCacheSize: IMAGE_TILE_CACHE_SIZE,
  }

  return (
    <div className="minimal-viewer" ref={containerRef}>
      <VivViewer
        layerProps={[layerConfig]}
        views={[detailView]}
        viewStates={[
          {
            ...(viewState ?? EMPTY_VIEW_STATE),
            id: DETAIL_VIEW_ID,
          },
        ]}
        onViewStateChange={({ viewState }) => {
          if (session) setViewState(viewState)
        }}
        // @ts-expect-error VivViewer accepts useDevicePixels but omits it from its .d.ts
        useDevicePixels={false}
      />
    </div>
  )
}
