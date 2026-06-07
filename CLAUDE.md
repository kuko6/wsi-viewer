# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An Electron + React + Vite desktop app that renders whole-slide microscopy
images (OME-TIFF / plain TIFF) from **local disk** using [Viv](https://github.com/hms-dbmi/viv)
(deck.gl + luma.gl under the hood). On top of viewing it adds: a multi-pane
workspace, channel/contrast controls, QuPath-style GeoJSON segmentation
overlays, manual ROI annotation + per-channel quantification, and view-only
image processing (downcast to 8-bit, morphology, thresholding).

## Commands

```bash
npm install
npm run dev      # Vite dev server + Electron (vite-plugin-electron); opens devtools
npm run build    # tsc typecheck → vite build → electron-builder (packaged app in release/)
npm run lint     # eslint, --max-warnings 0 (CI-strict: warnings fail)
```

There is **no test suite or test runner** configured — don't invent one or reference `npm test`.

You don't have to verify the feature yourself, let the user do it and tell you the results.
<!-- Verification is manual: `npm run dev` and exercise the feature. `npm run lint` + the `tsc` step in `build` are the only automated gates. -->

> **`npm run lint` currently fails on a pre-existing baseline** — do not read a
> non-zero lint exit as "I broke something." The `@typescript-eslint/recommended`
> `no-explicit-any` rule flags dozens of deliberate `any`s: the Viv
> `loader`/`viewState` typing (see Conventions) *and* the `Object.create`-based
> loader-wrapper / tile-reader code in `downcast.ts`, `morphology.ts`,
> `histogram.ts`, `imageLifecycle.ts`, `types.ts`, and parts of `Pane.tsx`
> (plus one `react-hooks/exhaustive-deps` warning in `Pane.tsx`, which also trips
> `--max-warnings 0`). These predate any single change. To judge *your* diff,
> check whether a reported file/line is one you actually touched (or diff the
> lint output against HEAD) rather than the raw count — and don't mass-"fix"
> the baseline as a side effect of an unrelated feature. `tsc --noEmit` is the
> clean gate; it passes.

## Process architecture (the IPC split)

Three boundaries, all in play at once — a change to menus or file-opening
usually touches all three:

- **`electron/main.ts`** — the native menu lives here and is the source of
  truth for menu items. It also registers the **`viv-file://` protocol** (see
  below) and the file-open dialogs.
- **`electron/preload.ts`** — exposes a minimal `window.ipcRenderer`
  (on/off/send/invoke) via `contextBridge`. `nodeIntegration` is off,
  `contextIsolation` on. Built to `dist-electron/preload.mjs`.
- **`src/`** — the React renderer. Pure browser bundle; **do not enable the
  Vite renderer Node polyfill** (it injects `__require("child_process")` shims
  that crash at runtime — see the comment in `vite.config.ts`).

### Menu ↔ renderer bridge (`src/lib/menuBridge.ts`)

The menu is native (main process) but its enabled/checked state depends on
renderer state (is an image loaded? which pane is active? is a ROI selected?).
The bridge keeps them in sync:

- **main → renderer**: menu clicks are sent as `menu:*` IPC, re-dispatched on a
  local `EventTarget`; components subscribe via `onMenuEvent(name, handler)`.
- **renderer → main**: each pane reports its slice via `reportPaneMenuState`;
  App reports the active pane + app-global flags. `menuBridge` aggregates,
  surfaces **only the active pane's state**, and ships it as `menu:state`; main
  rebuilds the whole menu from that object.
- A menu action is broadcast to *every* pane — each pane handler guards on
  `isActiveRef.current` so only the active pane acts.
- `publish()` **deduplicates** redundant `menu:state` sends. This matters: a
  ROI vertex drag re-runs the menu-state effect every frame, and without the
  dedupe main would rebuild the native menu each frame, making the macOS
  menubar visibly blink. Preserve this when adding menu state fields (extend
  `publishedStateEqual`).

### `viv-file://` streaming protocol

Local files are **not** read into memory and shipped over IPC. Instead
`pathToLocalUrl(absPath)` (in `menuBridge.ts`) encodes the path as
`viv-file://local/<encodeURIComponent(absPath)>`, and the handler in `main.ts`
streams bytes off disk **honoring HTTP Range requests**. This lets GeoTIFF.js /
`loadOmeTiff` lazily pull only the IFDs + visible tiles, so menu-opened files
are as fast as drag-dropped ones. Drag-dropped files with an Electron `.path`
are re-routed through this same URL path (`App.tsx` `toImageSource`) because the
Blob/FileReader path serializes tile reads and stalls at high zoom.

> Security note (intentional, deferred): the protocol handler streams **any**
> absolute path with no validation — an arbitrary-file-read reachable from the
> renderer via `fetch()`. This is currently safe only because every
> `viv-file://` URL traces to an explicit user file-pick. If you build a feature
> that makes the renderer request paths the user didn't hand-pick (e.g.
> "auto-open images from the same treatment"), add a directory-scoped allowlist
> in the protocol handler **first**. The contextBridge is not the boundary here
> — `fetch()` bypasses it; the protocol handler is.

## Renderer architecture

```
App (multi-pane manager)
 └─ Pane (per-image state: channels, segmentation, ROIs, processing)
     ├─ LowDprViewer (the actual deck.gl/Viv canvas + overlays + interaction)
     ├─ ControlsPanel / HistogramStrip (channel UI)
     ├─ SegmentationInspector / RoiInspector (floating panels)
     └─ Modals: HistogramModal, MorphologyModal, ThresholdModal
```

- **`App.tsx`** owns the array of panes (`PaneSlot[]`), split/mirror/close,
  drag-resize, drag-reorder, and pane "linking" (Match-to-First + delta-based
  Synchronize Movement). Panes are keyed by a stable `id` so per-pane state
  follows the pane through reorders. Files are routed to panes via one-shot
  `pendingFile` / `pendingSegmentationFile` / `pendingRois` slots that the pane
  consumes on mount/change and then clears.
- **`Pane.tsx`** is the largest file (~2000 lines) and holds essentially all
  per-image state. It reinitializes channel/contrast/segmentation/ROI state
  whenever the `image` identity changes. Many handlers read state through
  `*Ref` mirrors so their identity stays stable for the memoized children (the
  Pane re-renders on every pan via `viewState`).
- **`LowDprViewer.tsx`** drops below Viv's high-level components to `VivViewer`
  specifically to force `useDevicePixels={false}` (Viv hardcodes `true`, which
  4×'s texture VRAM on Retina). It builds the image layer config, the
  segmentation layers, and the annotation layers, and implements all
  pointer/annotation interaction (drawing, vertex editing, right-button pan).

### The loader-wrapper pattern (downcast / morphology / threshold)

`downcast.ts` and `morphology.ts` implement **view-only filters** by wrapping
each pyramid level's `getTile`/`getRaster` with
`Object.create(level)` and overriding the two readers — the underlying loader is
never mutated. Re-wrapping changes the loader array identity, which is exactly
what makes Viv refetch tiles (its cache key is `[loader, selections]`).

In `Pane.tsx` the chain is: `image.loader` → `processingInputLoader`
(downcast wrap, if 8-bit mode) → `activeLoader` (morphology stack + previews
wrapped outermost).
Morphology ops **stack** (saved ops chain in order, then the
unsaved Morphology/Threshold previews on top). Downcast bakes the snapshotted
contrast windows into uint8 and clamps the contrast UI to `[0,255]`;
toggling off restores `preDowncastLimits`.

- **Grayscale** and **Invert background** are independent display-only
  controls. Grayscale restricts channel selection to exactly one channel and
  forces white `activeColors`; selecting another channel switches the active
  radio-style selection. Inversion uses
  `InvertColorExtension` to flip the final composited image RGB in the fragment
  shader. Applying inversion after channel compositing avoids turning every
  dark channel into a bright plane. Histograms (`processingInputLoader`) and ROI
  quantification (`activeLoader`) keep reading the original data.

- Morphology is a **per-tile** op so it replicate-pads at tile borders → thin
  seams on the ~256px tile grid (documented, accepted). Threshold is pointwise
  and seam-free.
- This morphology is intentionally **view-only and JS-only**. Future automatic
  segmentation (Cellpose/StarDist/SAM) is planned as a **Python sidecar**
  spawned from Electron main, returning GeoJSON into the existing segmentation
  pipeline — it will do its own preprocessing and **must not** reuse this JS
  morphology. Live per-tile filters stay in JS; on-demand whole-region
  model work belongs in Python.

### Segmentation pipeline (`lib/geojson.ts` + `types.ts`)

GeoJSON (QuPath-style) → `partitionGeoJsonFeatures` splits `objectType:
"annotation"` features into the ROI path and the rest into segmentation →
`geojsonToBinary` pre-triangulates into `BinaryFeatureCollection` (Float32
positions, polygon indices, earcut triangles) so `GeoJsonLayer` skips JSON
normalization/earcut on every rebuild. A QuPath feature's `nucleusGeometry`
(sibling to `geometry`) becomes a parallel nucleus binary; `nucleusToCellIdx` /
`cellToNucleusIdx` translate between the two arrays.

- **Picking is done in JS, not deck.gl.** Layers are `pickable: false`; clicks
  go through a deck-level `onClick` + point-in-polygon hit test against a
  precomputed bbox/ring index (`PolygonHitIndex`), so clicks anywhere *inside*
  a cell register — not just on the 1px stroke.
- **LOD**: below `LOD_PIXEL_THRESHOLD` on-screen cell size (and while actively
  panning), polygons are swapped for a `ScatterplotLayer` of centroid dots.
  Both layer sets stay mounted; only `visible` flips, so the GPU keeps buffers.

### Memory/lifecycle management (`lib/imageLifecycle.ts`)

WSI loaders and segmentation buffers are large (tens of MB); leaks are real and
this code fights them deliberately:

- `releaseLoaderArray` calls every disposer (`abort/close/destroy/dispose`) and
  empties the array; `releaseSegmentation` zeroes out the binary typed-arrays in
  place so any surviving deck.gl tesselator reference points at empty buffers.
  Both are WeakSet-guarded against double-release.
- **The deck.gl teardown dance**: the viewer stays mounted across image-close
  (swap to `BLANK_LOADER`) to avoid a luma.gl WebGLDevice resize-listener leak
  on full teardown. Closing a pane / replacing an image uses `flushSync` to
  commit `image=null` (→ `BLANK_LOADER`, `selections=[]`, segmentation layers
  removed) in one render so deck.gl finalizes layer state through the working
  *finalize-on-diff* path, then waits **two `requestAnimationFrame`s** before
  actually unmounting/loading-new so deck.gl's animation loop processes the diff
  first. If you touch close/replace logic in `App.tsx` (`closePane`) or
  `Pane.tsx` (`loadFile`, `closeImage`), keep this two-phase pattern.
- `loadGenerationRef` is a per-pane counter that invalidates in-flight async
  loads when a newer load/close supersedes them.

## Important constraints & gotchas

- **`MAX_VIV_CHANNELS = 10`** (`constants.ts`): Viv 0.21 hardcodes 10 channels
  in its shaders and throws past that. Multiplex files (e.g. 18-channel) must be
  down-selected. `Pane` keeps a stable set of "loaded slots" separate from
  `channelsVisible`: hiding a channel is a shader-uniform flip (no tile reload);
  only loading a *new* channel into a slot refetches tiles. Preserve this split.
- **OME-XML namespace stripping** (`lib/loaders.ts`): Viv 0.21's OME-XML→JSON
  converter chokes on namespace-prefixed elements (`ome:Image`) that tifffile.py
  writes. `loadOmeTiffStripNs` monkeypatches `DOMParser.prototype.parseFromString`
  globally, **reference-counted** so parallel loads don't restore it mid-parse.
- `loadAnyTiff` tries `loadOmeTiff` first, falls back to single-channel
  `loadMultiTiff` for plain TIFFs.
- A single app-wide `geotiff` worker `Pool` (`lib/loaders.ts`) decompresses
  tiles off the main thread; never torn down, sized to `hardwareConcurrency-1`
  capped at 8.
- ROI annotations carry **image-pixel coordinates**, so "copy to other panes"
  assumes the panes show the same tissue (different treatments registered to the
  same frame).
- The annotate-vs-pan cursor is driven from **CSS** (`.pane.annotating` in
  `index.css`), not deck — `VivViewer` hardcodes `getCursor` after spreading
  `deckProps`, so a `getCursor` passed in is ignored.

## Conventions

- TypeScript strict mode, including `noUnusedLocals`/`noUnusedParameters` — dead
  vars fail the build, not just lint.
- The codebase leans on **dense explanatory comments** for the non-obvious
  deck.gl/Viv/Electron workarounds above. Match that: when you add or change one
  of these subtle behaviors, explain *why* in a comment — much of the logic here
  exists to work around third-party quirks and reads as wrong without the reason.
- `loader` / `viewState` are intentionally typed `any[]` / `any` (Viv exposes no
  stable public types for these); follow the existing pattern rather than
  inventing partial types.
