# Repository agent guide

This file provides guidance to coding agents working in this repository.
`AGENTS.md` is a symlink to this file, so keep the instructions here valid for
both entry points.

## Project plan & direction

**Goal:** complete redesign/reimplementation of the app so the code is usable,
readable, maintainable — and the UI is as out of the way as possible:
minimalistic yet complete, recognizable enough that non-technical users feel
at home.

**Open scope question:** department-specific tool vs universally easy-to-use
modern app. Current lean: the second — but that makes the **extensions** idea
important (see below).

**Known pain point:** performance degrades quickly on large images — layer
updates become painfully slow, to the point of unusability. Affects both RGB
and IF images; likely a real architectural issue, not a quick fix.

**Cross-platform deployment** needs thought: make the Python sidecar easier to
deploy beyond macOS arm64 (currently MPS/CPU-only device selection, Mac-only
packaging) and much smaller (~550 MB of the packaged app is bundled Python).

### Currently implemented

- Panes: splitting, mirroring, "vscode-style" reordering — capped at **4**
  visible panes (cap worth reconsidering eventually)
- Channel selection incl. automatic intensity selection, an interactive sampled
  histogram editor, and reversible view-only type conversion; **max 10** active
  channels at once (Viv shader limit)
- Annotations: all types + editing
- Smart segmentation (one-click / drag-box, SAM-family sidecar)

### Future plans (in rough priority)

1. Finish annotations.
2. Rework the Python sidecar — too big, not cross-platform (Mac/Linux/Windows).
3. ~~Update dependencies~~ **done Aug 2026**: Electron 30→43, React 18→19,
   viv 0.22.1 / deck.gl 9.3 / luma.gl 9.3, Vite 8, electron-builder 26.
4. Expanded histogram features (the minimal channel drawer now has one shared
   sampled contrast editor; full views and exports remain legacy-only).
5. User settings — notably user-specified channel colors matched via regex on
   channel names, plus personalization of annotation colors/theme.
6. Extensions idea: non-essential features (e.g. one-click segmentation) could
   ship as extensions rather than core app features.

## What this is

An Electron + React + Vite desktop app that renders whole-slide microscopy
images (OME-TIFF / plain TIFF) from **local disk** using [Viv](https://github.com/hms-dbmi/viv)
(deck.gl + luma.gl under the hood). There are currently two renderer surfaces:

- the **legacy/full app** under `src/App.tsx`, with segmentation, smart
  segmentation, measurement, image processing, and the original controls; and
- the **minimal rewrite** under `src/minimal/`, which is the active clean
  foundation for opening images, channels, panes, linked views, image info,
  and manual annotations.

They deliberately share Electron, the secure local-file protocol, image
loaders, color/contrast helpers, and pure pane-layout transforms. Do not assume
that a feature in the legacy surface is already available in the minimal one.

## Design system

The minimal UI follows the "WSI Viewer" design system:
https://claude.ai/artifact/4PLiiE9VqrnjDBgi4qWSNK
Read its README first, then the guidelines of each component you touch.
Use its token names for CSS variables (for example --surface, --accent,
--radius-md) instead of hard-coded values. Its previews use wsi-* class
names; keep the existing minimal-* names in code and map them using the
"From the current code" section.

## Commands

```bash
npm install
npm run dev           # default/legacy Vite + Electron development surface
npm run dev:legacy    # explicit legacy surface
npm run dev:minimal   # minimal rewrite surface
npm run build:sidecar # uv/PyInstaller macOS arm64 Python sidecar in sidecar/dist/
npm run build         # build sidecar → tsc → vite build → electron-builder (release/)
npm run build:app     # tsc → vite build → electron-builder; reuses existing sidecar/dist/
npm run build:app:minimal # tsc → minimal Vite build → electron-builder
npm exec -- tsc --noEmit # clean TypeScript gate without packaging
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

## Renderer surfaces

`src/main.tsx` selects the renderer at build/dev time. Only Vite mode
`minimal` imports `src/minimal/MinimalApp.tsx`; every other mode imports the
legacy `src/App.tsx`. Keep mode-specific CSS dynamically imported beside its
surface so a minimal bundle does not silently pull in the legacy UI.

### Minimal rewrite (`src/minimal/`)

```
MinimalApp
 └─ MinimalWorkspace (layout, active pane, native-menu coordination, linking)
     └─ MinimalPaneLayout (recursive split geometry + parked pane rendering)
         └─ MinimalPane (pane-local channels, annotations, file drop, chrome)
             ├─ MinimalVivViewer (persistent Viv/deck canvas + annotation layers)
             ├─ MinimalViewerChrome (active-pane floating tools/drawers)
             └─ MinimalPaneContextMenu (the same pane actions on right click)
```

#### Pane, image-session, and layout ownership

- `MinimalWorkspace.tsx` owns the logical `LayoutNode`, active pane, view
  anchor, delta synchronization, and the one floating tool selection. It reuses
  the pure transforms in `lib/paneLayout.ts` for split, resize, center-swap, and
  edge docking. The filename chip is the pane drag handle; never make the
  viewer canvas itself draggable because that would steal Viv pan gestures.
- The minimal workspace is capped at **four visible panes**. Multi-file open
  uses the active/origin pane for the first file, creates right-hand panes for
  accepted additional files, and explicitly releases native registrations for
  files beyond capacity. Keep `commitLayout()` before `openSource()` for new
  pane IDs: the pool rejects sources for panes not yet visible.
- `useMinimalPanePool.ts` owns physical pane runtimes and async generations.
  Closed panes are **parked offscreen, not unmounted**, then reused by later
  splits. This intentionally bounds Deck/WebGL contexts by the concurrent-pane
  high-water mark and avoids repeatedly exercising the luma 9.2 canvas-observer
  teardown leak.
- `ImageSessionRegistry` owns loader arrays and uses pane IDs as an owner set.
  Mirrors acquire the same exact `ImageSession`; only the final owner disposes
  it. Never release a menu registration separately after a successful
  `loadImage()`—the loader array already owns that capability.
- Image close/replacement follows the same essential Viv rule as legacy:
  synchronously render `BLANK_LOADER`, wait `afterViewerDiff()` (two animation
  frames), then release the session. Preserve generation checks before and
  after load/retirement so stale async results cannot attach to a reused pane.
- View matching copies **position and zoom** from the chosen anchor but leaves
  pane-specific rotation alone. Live synchronization applies pan/zoom deltas
  from whichever pane moves, preserving pre-existing pane offsets. View updates
  travel through imperative `MinimalViewportController`s instead of forcing a
  full React workspace render on every pointer frame.

#### Minimal channels and viewer

- `useMinimalChannels.ts` owns state per pane, even when mirrored panes share
  an image session. Automatic contrast work is cached per `ImageSession`, while
  each pane keeps independently editable visibility, colors, and limits.
- The channel drawer uses one expandable histogram editor for the selected
  channel rather than repeating plots in every row. Its low/high markers are
  draggable, with numeric inputs retained for precise changes, and bar heights
  use logarithmic scaling so a large background peak does not hide the tissue
  distribution. Raw histograms use the lowest-resolution raster and are cached
  per `ImageSession`, so mirrors share the sampling work. In a converted display
  mode the pane instead computes its histogram from the pane-local type wrapper
  so the plot matches the displayed values. Histogram work does not affect Viv
  channel slots or tile selection.
- **Display type** offers 8-bit, 16-bit, and 32-bit float representations. The
  source representation is labeled in place (for example, `16-bit (source)`),
  not duplicated as a separate Original option; selecting it unwraps any
  preview and restores the exact source windows. Selecting another type
  snapshots the pane's current source-domain contrast windows and maps them
  into that type's canonical display domain via `buildDisplayTypeLoader`. The
  `ImageSession` loader remains raw, so mirrors keep independent display modes
  and Smart/whole-slide segmentation never receives converted pixels.
- RGB-named channels (`Red`, `Green`, `Blue`) always use the canonical integer
  range **0–255**. Contrast inputs accept non-negative finite values (decimals
  for floating-point displays) and do not impose an arbitrary upper bound;
  changing one edge keeps `high > low`.
- Preserve the loaded-slot/visibility split and `MAX_VIV_CHANNELS = 10`.
  Hiding or recoloring a loaded channel must stay a uniform-only update; it
  must not remove its selection and trigger a tile reload. A new channel can
  replace only a hidden loaded slot when all ten slots are occupied.
- `MinimalVivViewer.tsx` keeps one Viv canvas mounted per physical pane, uses
  `useDevicePixels={false}`, and caps the image tile cache at 64. Its view state
  is local/imperative; `initialViewState` is not a general controlled prop.

#### Minimal chrome and pane interactions

- The interface is intentionally full-bleed: no image axes, permanent sidebars,
  or always-visible pane borders. The active pane renders the floating dock via
  `MinimalViewerChrome`; drawers overlay the image and must not resize the Viv
  stage or cause tile refetches.
- Channel and annotation drawers are sticky: ordinary clicks on the image do
  not close them, and switching active panes keeps the surface open while its
  contents update for the new pane. Hiding the dock does deactivate annotation
  drawing so an invisible tool cannot capture the canvas.
- Pane operations are available through both the floating Pane surface and a
  custom right-click context menu. Both use pane-bound callbacks; do not route
  renderer context actions back through global IPC state.
- The minimal native menu uses `src/minimal/nativeMenu.ts`, reports
  `surface: 'minimal'`, and deduplicates content-equal menu states. The legacy
  `menuBridge.ts` remains the full app's bridge; do not make the minimal surface
  depend on it.

#### Minimal annotations

- Annotation documents are session-owned in
  `model/annotationDocument.ts`: a `WeakMap<ImageSession, store>` shares saved
  annotations and bounded undo/redo history between mirrors. The active tool,
  draft gesture, and selection remain pane-local. Export is optional; there are
  deliberately **no unsaved-changes warnings or close/quit blockers**.
- Implemented drawing tools are Smart Click, Freehand, Polygon, Rectangle, and
  Ellipse. Freehand is sampled and simplified to a bounded editable polygon.
  Polygon uses click-to-place, double-click/Enter/click-first-point to finish,
  Backspace/Delete to remove the latest draft point, and Escape to cancel.
  Rectangle/Ellipse use drag-to-create with Shift constraining to a
  square/circle.
- Minimal Smart Click accepts a point or dragged box plus a Nucleus/Clump mode
  and raw source channel. `useMinimalSmartSegmentation.ts` owns its pane-local
  UI/generation state and uses the renderer-global lock plus the shared
  `smartSegmentationExecution.ts` crop/inference path. Successful results are
  committed as ordinary editable polygon annotations; the minimal surface uses
  the default managed model and does not expose the legacy model library.
- Select mode supports moving a whole annotation and dragging vertices.
  Freehand/Polygon edges expose one hover insertion handle; click it to add a
  vertex, and Option-click a real vertex to delete it (never below three).
  Rectangles preserve orthogonal corners. Ellipses expose four resize handles
  derived from the stored geometry extrema, not assumed vertex indexes.
- Committed annotations remain canvas-selectable while the annotation surface is
  closed. A direct annotation hit selects it, reveals the dock, switches to the
  Annotations surface, and opens the annotation list; an empty-canvas hit only
  clears selection.
- Space temporarily restores normal Viv panning while drawing/editing. Every
  annotation click path—including polygon close handles—must ignore events
  while temporary pan is active, or navigation will mutate the document.
- Committed overlays are outline-only `PathLayer`s. Keep committed geometry and
  live draft layers memoized separately so a pointer sample does not rebuild
  every annotation. The selected annotation uses its own color; edit vertices
  are white with a blue outline. Do not reintroduce the discarded inner
  contrast stroke.
- Annotation history has no toolbar buttons. Use `Cmd/Ctrl+Z` for undo and
  `Cmd/Ctrl+Shift+Z` (plus `Ctrl+Y`) for redo. A committed edit clears the redo
  branch; transient geometry previews/cancelled drags do not.
- Group display settings (Show cells/nuclei, Outline/Filled, opacity, Color
  by, class colors and visibility) are **per pane**, like channels:
  `useMinimalAnnotationDisplay.ts` owns them, `model/annotationDisplay.ts`
  resolves per-annotation styles by reusing the legacy
  `enumerateSegmentationClasses` / `makeSegmentationColorAccessor`. They never
  touch the session document or exports. The style resolver's identity
  changes only with settings, so layers use it as their style update trigger;
  keep it independent of document edits. Imported groups with classes split
  into class subgroups in the list; a ClassLegend shows for the most recently
  styled class-colored group.
- Annotation points and exports remain level-0 image-pixel coordinates.
  GeoJSON export is a QuPath-style Polygon FeatureCollection and preserves the
  stable annotation UUID across repeated exports.

### Legacy/full renderer architecture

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

The minimal viewer uses `buildDisplayTypeLoader`: its per-pane Channels drawer
can snapshot the current raw contrast windows and pass a uint8, uint16, or
float32 wrapper to Viv while the session-owned raw loader remains the source
for segmentation. Minimal does not inherit the legacy morphology/threshold
chain.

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

### Prompt-based smart segmentation

Introduced in commit `2402f0a3eb236eedccd45bc8f533ff9e2f5fb867`.

The Smart Segment annotation tool creates one editable polygon from a point
prompt. A dragged Nucleus box enumerates nuclei inside that bounded field and
may create several polygons; large fields are split into overlapping
nucleus-scale inference tiles with disjoint centroid ownership. It does **not**
segment the whole WSI. The tool supports explicit **Nucleus** and **Clump /
Organoid** modes and a single source-channel selector.

The request path crosses all three process boundaries:

1. `LowDprViewer.tsx` reports the point or dragged box in level-0 image
   coordinates.
2. `Pane.tsx` uses `lib/smartSegmentationCrop.ts` to read a bounded crop from
   `image.loader[0]` (the original loader, never `processingInputLoader` or
   `activeLoader`). Metadata-aware fields are ~128 µm for nuclei and ~1 mm for
   clumps, with 512/2048-pixel fallbacks. Large Nucleus boxes use ~256 µm
   automatic-segmentation tiles with a 1024-pixel fallback. Edge-touching masks
   retry with a larger crop up to twice. Source crops are capped at 4096 px,
   tile reads are concurrency-limited, and model input is downsampled to at
   most 1024 px while retaining the source-coordinate transform.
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
   channel and replicates it to RGB. Point and clump-box prompts choose the
   highest-score mask containing the positive point. Nucleus boxes use
   micro-sam 1.8.10 automatic instance segmentation: its decoder-backed AIS
   label pipeline when a matching microscopy decoder is available, and AMG for
   encoder-only checkpoints. AIS avoids materializing one full-size SAM mask
   per candidate nucleus, so dense fields stay bounded and do not hit MPS's
   32-bit tensor-size limit. The default remains microscopy-tuned micro-sam
   `vit_t_lm` through MobileSAM;
   SAM/micro-sam ViT-B, ViT-L, and ViT-H checkpoints remain supported. The
   worker rejects empty/tiny/implausibly large or truncated masks, extracts and
   simplifies exterior contours, and maps them back to source crop coordinates.
   MPS is preferred with CPU fallback.

Returned geometry is committed immediately as one or more normal
`tool: "polygon"` annotations named `Nucleus N` or `Clump N`. Therefore
selection, vertex editing, undo, quantification, cross-pane copy, and GeoJSON
export use the existing annotation pipeline. `ActiveAnnotationTool` includes `"smart"`, but persisted geometry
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
- Checkpoints and matching microscopy decoders are stored under
  `app.getPath("userData")/models`. Their official micro-sam XXH128 hashes are
  verified after download; SHA-256 manifests are then persisted and checked on
  later launches. Downloads use temporary files, expose progress to the
  renderer, and leave no partial model after failure.
  This lifecycle belongs in `electron/smartSegmentationModels.ts`; protocol
  framing and process restart behavior belong in
  `electron/smartSegmentationSidecar.ts`.
- A valid cached model skips both consent and download. Cancel/failure remains
  retryable from the Smart Segment controls.
- After the first renderer load, Electron prepares the cached default model
  and automatic decoder in the background using the existing sidecar and
  request queue. Startup never downloads weights or opens consent dialogs;
  missing or invalid caches stay on the normal first-use path. An early click
  shares preparation, and quitting prevents pending preparation from spawning
  a worker. Successful built-in checksums are cached for the app session and
  invalidated when the model file's identity, size, or timestamps change.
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
- Do not imply arbitrary model compatibility in the UI or docs. The sidecar
  uses MobileSAM for ViT-T and Meta's `segment_anything` registry for ViT-B,
  ViT-L, and ViT-H. SAM 2, Cellpose, and checkpoints requiring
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

- **`MAX_VIV_CHANNELS = 10`** (`constants.ts`): Viv hardcodes 10 channels
  in its shaders and throws past that (still `MAX_CHANNELS = 10` in
  `@vivjs/constants@0.22.x`, verified after the Aug 2026 upgrade).
  Multiplex files (e.g. 18-channel) must be down-selected. `Pane` keeps a
  stable set of "loaded slots" separate from `channelsVisible`: hiding a
  channel is a shader-uniform flip (no tile reload); only loading a *new*
  channel into a slot refetches tiles. Preserve this split.
- **OME-XML namespace stripping** (`lib/loaders.ts`): Viv's OME-XML→JSON
  converter chokes on namespace-prefixed elements (`ome:Image`) that tifffile.py
  writes (still true in 0.22.x). `loadOmeTiffStripNs` monkeypatches
  `DOMParser.prototype.parseFromString`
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

### deck.gl 9.3 stack quirks (Aug 2026 upgrade)

The rendering stack is: `@hms-dbmi/viv@0.22.1` (**exact pin** — Viv minors are
declared breaking by upstream), `deck.gl ~9.3.x`, `@luma.gl/core ^9.3.x`,
React 19, Electron 43, Vite 8/Rolldown, electron-builder 26. Viv declares
`~9.3.x` deck peers — move them **together**, never bump one alone.

- **Per-axis zoom** (`src/lib/orthoViewState.ts`): deck.gl 9.3 changed
  OrthographicView view states to carry `zoomX`/`zoomY` and to *ignore* scalar
  `zoom` when those fields are present. Every view state crossing the deck
  boundary is normalized back to scalar zoom via `normalizeOrthoViewState()` —
  applied in `useViewerInteraction.handleViewStateChange` (legacy) and in
  `MinimalVivViewer`'s `onViewStateChange` (minimal). Both sync layers
  (`App.tsx` linking deltas; `src/minimal/model/viewport.ts`) speak scalar
  zoom; skipping normalization silently kills zoom sync while panning still
  works.
- **Click delay workaround**: deck.gl ≥9.3.4 delays `onClick` by the
  double-click recognition window (visgl/deck.gl#10384) — every canvas click
  (selection, polygon placement) lags visibly. Both viewers pass
  `eventRecognizerOptions: { click: { interval: 1 } }` via `deckProps`.
  Double-click uses a separate recognizer and still works; re-verify if you
  ever remove this.
- **React `<StrictMode>` must stay OFF** (`src/main.tsx` has the full note):
  its dev-only double-mount violates `useMinimalPanePool`'s single-mount
  teardown contract — the unmount cleanup marks every pane runtime dead and
  surviving refs never re-provision, so opening images fails with "target pane
  is no longer available". Production never double-mounts, so leaving it off
  costs nothing. Make the pool idempotent first if you want StrictMode.

### Packaging & toolchain notes (Aug 2026)

- **TypeScript stays on 5.x / 6.x line — do not jump to TS7**: typescript-eslint
  typed linting has no TS7 support yet (no stable compiler API); it would break
  the lint gate.
- `electron-builder.json5` now carries the real `appId`
  (`com.jakub.wsi-viewer`) and `productName` (WSI Viewer). Its `files` config
  **excludes `node_modules` entirely** — Rolldown inlines all dependencies into
  `dist/` + `dist-electron/`; shipping node_modules was ~36k files of dead
  weight. Revisit only for native modules that can't be bundled.
- **Wipe `release/` before repackaging after major toolchain changes**
  (`rm -rf release && npm run build:app:minimal`). A dirty output dir once
  produced a corrupt asar — index pointing at wrong byte ranges, Electron read
  binary garbage where `package.json` should be, and exited silently with code
  1 before any error reporting existed. Symptom: packaged app bounces in the
  Dock and quits with zero output; dev mode runs fine.
- Fresh `npm install` may block Electron's binary download behind npm's
  install-scripts allowlist (`node_modules/electron/dist/` missing → app won't
  start even though tsc passes). Fix: `npm install-scripts approve electron`,
  or run `node install.js` inside `node_modules/electron`.
- macOS builds are ad-hoc signed only (no Developer ID cert on this machine):
  fine locally, real signing + notarization required before distribution.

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
