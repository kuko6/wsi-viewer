# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

An Electron + React + Vite desktop app that renders whole-slide microscopy
images (OME-TIFF / plain TIFF) from **local disk** using [Viv](https://github.com/hms-dbmi/viv)
(deck.gl + luma.gl under the hood). On top of viewing it adds: a multi-pane
workspace, channel/contrast controls, QuPath-style GeoJSON segmentation
overlays, manual annotations + per-channel quantification, and view-only
image processing (downcast to 8-bit, morphology, thresholding).

## Commands

```bash
npm install
npm run dev           # Vite dev server + Electron (vite-plugin-electron); opens devtools
npm run build:sidecar # uv/PyInstaller macOS arm64 Python sidecar in sidecar/dist/
npm run build         # build sidecar → tsc → vite build → electron-builder (release/)
npm run build:app     # tsc → vite build → electron-builder; reuses existing sidecar/dist/
npm run lint          # eslint, --max-warnings 0 (CI-strict: warnings fail)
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
renderer state (is an image loaded? which pane is active? is an annotation selected?).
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
  annotation vertex drag re-runs the menu-state effect every frame, and without the
  dedupe main would rebuild the native menu each frame, making the macOS
  menubar visibly blink. Preserve this when adding menu state fields (extend
  `publishedStateEqual`).

### `viv-file://` streaming protocol

Local files are **not** read into memory and shipped over IPC. Instead
the main process registers each user-selected file under a random UUID and
returns an opaque `viv-file://<id>/<display-name>` capability. The handler in `main.ts`
resolves only registered IDs and streams bytes off disk **honoring HTTP Range
requests**. This lets GeoTIFF.js / `loadOmeTiff` lazily pull only the IFDs +
visible tiles, so menu-opened files are as fast as drag-dropped ones.

Native dialogs are registered directly in main. Drag-dropped files cross a
dedicated preload API that calls `webUtils.getPathForFile(file)`; synthetic
renderer-created `File` objects have no path and cannot register arbitrary
filesystem locations. Registrations are tied to the originating renderer and
released with the image loader (or immediately after GeoJSON parsing). Keep
raw paths out of protocol URLs and generic renderer IPC.

## Renderer architecture

```
App (multi-pane manager)
 └─ Pane (per-image state: channels, segmentation, annotations, processing)
     ├─ LowDprViewer (the actual deck.gl/Viv canvas + overlays + interaction)
     ├─ ControlsPanel / HistogramStrip (channel UI)
     ├─ SegmentationInspector / AnnotationInspector (floating panels)
     └─ Modals: HistogramModal, MorphologyModal, ThresholdModal
```

- **`App.tsx`** owns the array of panes (`PaneSlot[]`), layout state,
  split/mirror/close orchestration, and pane "linking" (Match-to-First +
  delta-based Synchronize Movement). Pure pane-tree transforms, ordering,
  resizing, and rectangle geometry live in `lib/paneLayout.ts`. Panes are
  keyed by a stable `id` so per-pane state follows the pane through reorders.
  Files are routed to panes via one-shot
  `pendingFile` / `pendingSegmentationFile` / `pendingAnnotations` slots that the pane
  consumes on mount/change and then clears.
- **`Pane.tsx`** coordinates the per-image domains and delegates their state
  and lifecycle to focused controllers. It reinitializes display,
  segmentation, and annotation state whenever the `image` identity changes.
  Many handlers read state through
  `*Ref` mirrors so their identity stays stable for the memoized children (the
  Pane re-renders on every pan via `viewState`).
- Per-image domains with independent state and lifecycle live in focused hooks,
  including the display controller (`usePaneDisplay`, which owns channels,
  contrast, histograms, and view processing), annotation, segmentation,
  smart-segmentation, menu, keyboard, measurement, snapshot-export, drag/drop,
  and viewport controllers.
- `ControlsPanel.tsx` is only the sidebar composition shell. Its grouped
  display, channel, annotation, and segmentation contracts render through the
  matching components under `components/controls/`; state ownership remains
  in the pane controllers.
- **`LowDprViewer.tsx`** drops below Viv's high-level components to `VivViewer`
  specifically to force `useDevicePixels={false}` (Viv hardcodes `true`, which
  4×'s texture VRAM on Retina). It composes the image layer config with
  `useViewerOverlayLayers`; pointer, selection, annotation editing, and
  right-button pan state live in `useViewerInteraction`.

### The loader-wrapper pattern (downcast / morphology / threshold)

`downcast.ts` and `morphology.ts` implement **view-only filters** by wrapping
each pyramid level's `getTile`/`getRaster` with
`Object.create(level)` and overriding the two readers — the underlying loader is
never mutated. Re-wrapping changes the loader array identity, which is exactly
what makes Viv refetch tiles (its cache key is `[loader, selections]`).

In `usePaneDisplay.ts` the chain is: `image.loader` → `processingInputLoader`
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
  dark channel into a bright plane. Annotation summary statistics, annotation histogram
  dialogs, and annotation histogram exports always read the original
  `image.loader`; view processing never changes measurements. Image histograms
  used by the processing UI continue to read `processingInputLoader`.

- Morphology is a **per-tile** op so it replicate-pads at tile borders → thin
  seams on the ~256px tile grid (documented, accepted). Threshold is pointwise
  and seam-free.
- This morphology is intentionally **view-only and JS-only**. Smart
  segmentation has its own raw-pixel preprocessing path and **must not** reuse
  downcast, contrast, morphology, threshold, grayscale, or inversion output.
  Live per-tile filters stay in JS; on-demand model work belongs in Python.

### Click-based smart segmentation

Introduced in commit `2402f0a3eb236eedccd45bc8f533ff9e2f5fb867`.

The Smart Segment annotation tool creates one editable polygon from one click;
it does **not** segment the whole WSI. It supports explicit **Nucleus** and
**Clump / Organoid** modes and a single source-channel selector.

The request path crosses all three process boundaries:

1. `LowDprViewer.tsx` reports the click in level-0 image coordinates.
2. `Pane.tsx` uses `lib/smartSegmentationCrop.ts` to read a bounded crop from
   `image.loader[0]` (the original loader, never `processingInputLoader` or
   `activeLoader`). Metadata-aware fields are ~128 µm for nuclei and ~1 mm for
   clumps, with 512/2048-pixel fallbacks. Edge-touching masks retry with a
   larger crop up to twice. Source crops are capped at 4096 px, tile reads are
   concurrency-limited, and model input is downsampled to at most 1024 px while
   retaining the source-coordinate transform.
3. `lib/smartSegmentation.ts` invokes Electron IPC with typed raw pixel bytes.
   A renderer-global lock prevents concurrent clicks across panes; per-pane
   generation/abort refs discard stale results after image replacement, close,
   or pane destruction.
4. `electron/smartSegmentation.ts` validates and globally serializes requests.
   `electron/smartSegmentationModels.ts` owns checkpoint storage, consent,
   download, import, and integrity verification;
   `electron/smartSegmentationSidecar.ts` owns the one persistent process and
   length-prefixed stdin/stdout protocol. Never send the WSI path to Python
   and do not replace this transport with a localhost server.
5. `sidecar/smart_segmentation_sidecar.py` robustly normalizes the selected
   channel, replicates it to RGB, runs the selected SAM checkpoint with one
   positive point, and chooses the highest-score mask containing the click. The
   default is microscopy-tuned micro-sam `vit_b_lm`; imported SAM/micro-sam
   ViT-B, ViT-L, and ViT-H checkpoints are also supported. It keeps only the
   clicked connected component, rejects empty/tiny/implausibly large or
   truncated masks, extracts and simplifies the exterior contour, and maps it
   back to source crop coordinates. MPS is preferred with CPU fallback.

The returned geometry is committed immediately as a normal `tool: "polygon"`
annotation named `Nucleus N` or `Clump N`. Therefore selection, vertex editing, undo,
quantification, cross-pane copy, and GeoJSON export use the existing annotation
pipeline. `ActiveAnnotationTool` includes `"smart"`, but persisted geometry
must remain a polygon. Optional provenance (`mode`, source channel, model,
score, generation time, crop attempts) is preserved in GeoJSON; polygon holes
are intentionally omitted because the editor supports one exterior ring.

#### Model and sidecar lifecycle

- v1 packaging is macOS Apple Silicon only. `sidecar/build-macos-arm64.sh`
  uses `uv` to provision pinned CPython 3.11.9, installs the pinned
  dependencies, and creates a PyInstaller `onedir` artifact. Electron Builder
  includes it through `extraResources`; `.venv`, `build`, and `dist` stay
  untracked.
- The runtime is bundled but model weights are not. On the first click without
  a valid cached model, Electron displays a native consent dialog containing
  the exact BioImage.IO download URL. No network request starts before the user
  chooses **Download Model**.
- The checkpoint is stored under `app.getPath("userData")/models`. Its official
  micro-sam XXH128 is verified after download; a SHA-256 manifest is then
  persisted and checked on later launches. Downloads use a temporary file,
  expose progress to the renderer, and leave no partial model after failure.
  This lifecycle belongs in `electron/smartSegmentationModels.ts`; protocol
  framing and process restart behavior belong in
  `electron/smartSegmentationSidecar.ts`.
- A valid cached model skips both consent and download. Cancel/failure remains
  retryable from the Smart Segment controls.
- The Smart Segment controls expose a model library. **Add checkpoint...**
  opens a native file picker for `.pt`/`.pth` files. Electron asks the sidecar
  to inspect the checkpoint architecture before accepting it, copies accepted
  files into `userData/models/custom`, stores their SHA-256 in
  `custom-models.json`, and verifies that hash on first use each launch. The
  original user-selected path is never retained or sent with inference
  requests. Custom checkpoints must load through PyTorch's
  `weights_only=True`; never enable pickle fallback for user files. Custom
  models can be selected per pane and removed; changing the selected model
  restarts the persistent sidecar because one process owns one loaded model.
- Do not imply arbitrary model compatibility in the UI or docs. The current
  sidecar uses Meta's `segment_anything` registry and accepts only SAM-shaped
  ViT-B, ViT-L, and ViT-H checkpoints. MobileSAM/ViT-T, SAM 2, Cellpose, and
  architecture-specific custom Python code need separate runtime support.
- Keep timing logs for model cold load, crop extraction, embedding, inference,
  model total, and total click latency; these are the manual performance
  diagnostics for Apple Silicon.
- **The sidecar's memory footprint is GPU, not CPU — don't chase a Python
  "leak."** The ~4 GB you see in Activity Monitor during/after a click is the
  **MPS Metal driver pool** in unified memory; `ps` RSS tops out at ~350–800 MB.
  Measured profile: ~750 MB CPU + ~400 MB driver after model load → the ViT-B
  image encoder in `predictor.set_image` balloons the driver pool to **~3.7 GB**
  → `torch.mps.empty_cache()` returns it to **~400 MB**. The sidecar therefore
  reclaims after **every** request — `predictor.reset_image()` + `gc.collect()`
  + `torch.mps.empty_cache()` in a `finally` so it runs on success, error, and
  the MPS→CPU fallback alike — plus `del state; gc.collect()` after
  `load_state_dict` so the fresh model and the checkpoint state dict aren't both
  resident during `model.to(device)`. This lowers the **idle** footprint (4 GB →
  ~1.1 GB between clicks) but **not** the ~3.7 GB inference **peak**, which is
  the encoder's fixed 1024² working set — only a smaller backbone (`vit_t_lm`)
  cuts the peak.
- The per-request `empty_cache()` is **free only because clicks are
  interactive**, and that's load-bearing: a click is ~700 ms of GPU compute,
  re-growing the pool on the next click is sub-millisecond and pipelines with
  that compute (unified memory, no host→device copy), and the free itself runs
  after the result is sent. The caching allocator only earns its keep under
  high-frequency alloc churn — **if you ever batch many crops back-to-back, do
  not free per crop**; keep the pool warm and call `empty_cache()` once at the
  end. (Dev gotcha: the app spawns the prebuilt `sidecar/dist/` bundle, so
  changes to `smart_segmentation_sidecar.py` need `npm run build:sidecar` — or
  point `SMART_SEGMENTATION_SIDECAR` at the `.venv` python + source — before
  they take effect.)

### Segmentation pipeline (`lib/geojson.ts` + `types.ts`)

GeoJSON (QuPath-style) → `partitionGeoJsonFeatures` splits `objectType:
"annotation"` features into the annotation path and the rest into segmentation →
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
- Annotations carry **image-pixel coordinates**, so "copy to other panes"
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
