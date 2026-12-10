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

- Panes: splitting, mirroring, maximizing, floating into a window of their
  own, "vscode-style" reordering — capped at **4**
  visible panes (cap worth reconsidering eventually); several images per
  split as tabs, **64** open images in all, **8** with a live viewer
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
4. Expanded histogram features (the Channels inspector has one shared sampled
   contrast editor; the old full histogram views and CSV exports were removed
   with the legacy UI).
5. User settings — notably user-specified channel colors matched via regex on
   channel names, plus personalization of annotation colors/theme.
6. Extensions idea: non-essential features (e.g. one-click segmentation) could
   ship as extensions rather than core app features.

## What this is

An Electron + React + Vite desktop app that renders whole-slide microscopy
images (OME-TIFF / plain TIFF, OME-Zarr, OpenSlide formats) from **local disk**
using [Viv](https://github.com/hms-dbmi/viv) (deck.gl + luma.gl under the
hood). There is **one renderer**, under `src/app/`. It began as a rewrite
named `src/minimal/` next to a legacy UI, which was removed in Oct 2026, and
was renamed to `src/app/` (classes `app-*`, no `Minimal` prefixes) once it
was the only one. Recover the legacy UI from git history if a removed feature
such as morphology, thresholding, view snapshots or the model library is
needed as reference.
Shared, UI-independent code lives in `src/lib/` (loaders, contrast/color,
GeoJSON parsing and class helpers, pane-layout transforms, smart-segmentation
crop/IPC) and `src/types.ts`.

## Design system

The UI follows the "WSI Viewer" design system:
https://claude.ai/artifact/4PLiiE9VqrnjDBgi4qWSNK
Read its README first, then the guidelines of each component you touch.
Use its token names for CSS variables (for example --surface, --accent,
--radius-md) instead of hard-coded values. Its previews use wsi-* class
names; keep the existing app-* names in code and map them using the
"From the current code" section.

## Commands

```bash
npm install
npm run dev           # Vite + Electron development
npm run build:sidecar # uv/PyInstaller macOS arm64 Python sidecar in sidecar/dist/
npm run build         # build sidecar → tsc → vite build → electron-builder (release/)
npm run build:app     # tsc → vite build → electron-builder; reuses existing sidecar/dist/
npm exec -- tsc --noEmit # clean TypeScript gate without packaging
npm run lint          # eslint, --max-warnings 0 (CI-strict: warnings fail)
```

There is **no test suite or test runner** configured — don't invent one or reference `npm test`.

You don't have to verify the feature yourself, let the user do it and tell you the results.
<!-- Verification is manual: `npm run dev` and exercise the feature. `npm run lint` + the `tsc` step in `build` are the only automated gates. -->

> **`npm run lint` currently fails on a small pre-existing baseline** — six
> deliberate `no-explicit-any` errors in `src/lib/downcast.ts` and
> `src/lib/imageLifecycle.ts` (the Viv `loader` typing, see Conventions, and
> the `Object.create`-based loader wrappers). Do not read a non-zero lint exit
> as "I broke something"; check whether a reported file/line is one you
> touched. `tsc --noEmit` is the clean gate; it passes.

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

### Native menu bridge (`src/app/nativeMenu.ts`)

The menu is native (main process) but its enabled/checked state depends on
renderer state (is an image loaded? can panes link? is this pane the anchor?).

- **main → renderer**: menu clicks are sent as `menu:*` IPC;
  `subscribeNativeMenu` maps each channel onto a workspace handler (one row
  per item in `MENU_EVENT_HANDLERS`).
- **renderer → main**: `Workspace` reports the active pane's state via
  `reportMenuState`, sent as `menu:state`; main rebuilds the whole
  menu from that object (`RendererMenuState` in `electron/main.ts`). That
  state is the pane's `PaneCommandState` (`model/paneCommands.ts`, which the
  pane menus, tab bar and Pane inspector read too, so they cannot disagree)
  plus its split's tab commands. A new pane command goes there once.
- `reportMenuState` **deduplicates** content-equal states (`menuStatesEqual`
  compares every field, all flags; keep them flags): effects re-run
  with fresh objects, and rebuilding the macOS menu every frame makes the
  menubar visibly blink.
- Keep the standard Edit menu (`role: "editMenu"`): on macOS, Cmd+A/C/V/X/Z
  in text fields only work through its items.
- The preload allowlists (`electron/preload.ts`) list exactly the channels the
  renderer uses. Add a channel there and in main together; remove both when a
  feature goes away.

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
released with the image loader. GeoJSON and cell class files are read as
ordinary `File`s and never registered. Keep
raw paths out of protocol URLs and generic renderer IPC.

## Renderer architecture

`src/main.tsx` mounts `src/app/App.tsx` with `app.css`.

### Component tree (`src/app/`)

```
App
 └─ Workspace (window grid, active pane, native-menu coordination, linking)
     ├─ TitleBar (layout actions for the focused split)
     └─ PaneLayout (recursive split geometry + parked pane rendering)
         └─ Pane (pane-local channels, annotations, file drop, chrome)
             ├─ TabBar (the split's tabs: switch, drag, close, +, split menu)
             ├─ SlideViewer (persistent Viv/deck canvas + annotation layers)
             ├─ ViewerChrome (focused split's rail buttons, inspector, toolbar)
             └─ PaneMenuPopup (the PaneMenu at the pointer: right click and the split menu)
```

#### Pane, image-session, and layout ownership

- `Workspace.tsx` owns the logical `WorkspaceLayout`
  (`lib/workspaceLayout.ts`: the main window's `LayoutNode` tree plus the
  floating panes), active pane, view anchor, delta synchronization, and the
  one floating tool selection. It reuses the pure transforms in
  `lib/paneLayout.ts` and `lib/workspaceLayout.ts` for split, resize, tabs,
  edge docking, maximizing and floating; every change goes through one
  `commitLayout`. Never make the viewer canvas draggable because that would
  steal Viv pan gestures; tabs are the drag handles.
- **Tabs are panes.** A layout leaf is one split: `tabs` lists its panes (one
  image each) in order and `paneId` is the one in front. Background tabs stay
  mounted, laid out hidden at their split's rect (`PaneLayout`), so
  each keeps its own view, channels, display type, and annotation state, keeps
  loading at the right size, and switching is only a layout change: no
  session is released or reopened, though a tab past the live viewer budget
  gets a new viewer (see below). "Visible" panes (`paneIdsInLayout`) are
  the front tabs; "open" panes (`tabIdsInLayout`) include background tabs.
  The pool accepts loads and closes for open panes but syncs and matches
  views only between visible ones (a background tab keeps its view). Focus
  and the view anchor belong to the split and follow its front tab
  (`followFrontTab`). Closing a tab retires only that pane; closing a split's
  last tab closes the split too, except the last split, which stays empty. A dragged tab
  carries one pane: on a split's center it joins that split, on an edge it
  makes a new split, on a tab bar it moves to that position. The Pane menu's
  Show Next/Previous Tab (Ctrl+Tab, Ctrl+Shift+Tab) cycle the focused split.
  **Maximize** (Pane menu, split menu, right click, a tab's double click,
  Cmd/Ctrl+Shift+Enter) makes one split fill the split area: its leaf
  carries `maximized` (`setMaximizedSplit`), and `PaneLayout`
  gives that split the whole area while the others stay at their own rects,
  hidden (`covered` placement) and still "visible" to the pool, so they keep
  their viewers, views, sizes and sync and restoring is instant. Dividers
  hide while maximized; a Restore button shows in that split's tab bar.
  Tab changes copy the leaf, so it stays maximized through tab switches and
  closes; `keepMaximizedSplit` (in `commitLayout`) restores when a split is
  added or removed.
  **Floating** (Float in New Window, in the same menus) moves one pane into
  an `about:blank` child window opened with `window.open`
  (`lib/floatingWindow.ts`; `electron/main.ts` allows only those, by frame
  name, and closes them with the main window). The child shares this
  renderer's JavaScript, so nothing is copied or reopened: every pane renders
  through a `PaneHost` portal into a host element that sits in its layout
  slot (`PaneSlot` in `PaneLayout`) or in the floating window, and moving the
  host keeps the pane's React state. The viewer is dropped and remounted
  around a move (the eviction path, view snapshotted first) because a deck
  canvas must not change documents. A floating pane is a one-tab leaf in
  the layout's `floating` list, so `openPaneIds`/`shownPaneIds` count it
  like a split's front tab: the pool keeps it open and visible, with a live
  viewer and sync, and closing it is the ordinary `closePane`. Actions from
  it that need a split (split, mirror, open) go to the main window's
  focused split (`mainSplitFor`). `useFloatingWindows` owns only the OS
  windows: a pane floats by opening its window, then adopting it in the same
  step as the layout commit, and a window whose pane no longer floats closes
  itself. Their inspectors and toolbar stay in the main window. Pane code in
  a floating window must not assume the global `window`/`document` (use
  `usePaneWindow`; `instanceof` works, see below). Every window
  has its own DOM classes and layout, so `lib/crossWindowDom.ts` (installed
  in `main.tsx`) patches two things for all libraries: DOM `instanceof`
  checks also accept objects from registered floating windows (luma's
  `canvas instanceof HTMLCanvasElement` otherwise fails, and it keeps a
  stretched 300x150 drawing buffer), and the global
  `ResizeObserver`/`IntersectionObserver` observe each element from its
  own window (luma sizes deck's drawing buffer with them).
  A floating window holds one image, so it has no tab strip and refuses tab
  drops: its pane draws a `FloatingTitleBar` instead, with the split menu,
  the window's title, and on macOS the image name in the same hidden inset
  title bar as the main window. The image loaders'
  `instanceof File` is why a floating window opens no images itself (opens
  go to the main window's focused split). Keys and blur/drag ends the
  floating window does not handle are replayed on the main window, where the
  shortcuts listen. Closing the window docks the pane back as a tab;
  closing its image closes the window. The main window runs with
  `backgroundThrottling: false` so floating windows keep animating while it
  is hidden.
  Only the front tab renders the split's tab strip (`PaneLayout` passes the
  others none, or the tab count would be quadratic); the strip's scroll
  position is kept in `PaneLayout` under each tab's pane id.
- The workspace is capped at **four visible splits**, **64 open panes** (tabs
  plus empty splits), and **eight live viewers**. A mounted viewer owns a WebGL
  context (Chromium drops the oldest past 16) and a tile cache, so
  `rankPanesByRecency` ranks panes in `commitLayout` and only the first
  `MAX_LIVE_VIEWERS` get one: panes on screen, then other tabs by when they
  were last shown, then tabs never shown, then parked panes. Eviction is LRU
  and **drops the viewer, never the session**, because annotations and undo
  live only in session-keyed stores. The pane keeps all its state and
  `snapshotViewStates` saves its view for the next mount. With eight panes or
  fewer nothing unmounts. Annotation drafts need no saving: they are discarded
  when a pane loses focus, and only panes off screen are evicted. Automatic
  contrast waits for a pane's first viewer (`useChannels`'s `analysisEnabled`),
  so a large batch does not queue raster reads ahead of the front tab's tiles.
  An evicted session still holds memory: up to 16 MB of TIFF bytes, a fully
  decoded bitmap, an OpenSlide handle, or for OME companion sets everything read
  so far (Viv hardcodes `cacheSize: Infinity` on that path).
  Opened and dropped images become tabs of the target
  split (an empty split takes the first itself); sources beyond the cap have
  their native registrations released before any loading begins. Keep
  `commitLayout()` before `openSource()` for new pane IDs: the pool rejects
  sources for panes not yet in a split.
- `usePanePool.ts` owns physical pane runtimes and async generations.
  Closed panes are **parked offscreen, not unmounted**, then reused by later
  splits and tabs. Within the live viewer budget they keep their viewer and
  context, so ordinary open/close cycles never tear a Deck down.
- `ImageSessionRegistry` owns loader arrays and uses pane IDs as an owner set.
  Mirrors acquire the same exact `ImageSession`; only the final owner disposes
  it. Never release a menu registration separately after a successful
  `loadImage()`—the loader array already owns that capability.
- Image close/replacement follows the essential Viv rule: synchronously
  render `BLANK_LOADER`, wait `afterViewerDiff()` (two animation frames), then
  release the session (see "Memory/lifecycle management"). Preserve generation checks before and
  after load/retirement so stale async results cannot attach to a reused pane.
- View matching copies **position and zoom** from the chosen anchor but leaves
  pane-specific rotation alone. Live synchronization applies pan/zoom deltas
  from whichever pane moves, preserving pre-existing pane offsets. View updates
  travel through imperative `ViewportController`s instead of forcing a
  full React workspace render on every pointer frame.

#### Channels and viewer

- `useChannels.ts` owns state per pane, even when mirrored panes share
  an image session. Automatic contrast work is cached per `ImageSession`, while
  each pane keeps independently editable visibility, colors, and limits.
- The Channels inspector has one histogram editor at the top for the
  selected channel (the first visible one by default; clicking that channel
  again folds the editor away) rather than repeating plots in every row. Its low/high markers are
  draggable, with numeric inputs retained for precise changes. Bar heights are
  linear by default; the Log toggle switches to logarithmic counts so a large
  background peak does not hide the tissue distribution. Auto re-estimates the
  limits, Reset sets the type's full range. Raw histograms use the lowest-resolution raster and are cached
  per `ImageSession`, so mirrors share the sampling work. In a converted display
  mode the pane instead computes its histogram from the pane-local type wrapper
  so the plot matches the displayed values. Histogram work does not affect Viv
  channel slots or tile selection.
- **Display type** ("Display as" in the tab bar's `…` split menu, built by
  `lib/displayTypeOptions.ts`) offers 8-bit, 16-bit, and 32-bit float
  representations. The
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
- `SlideViewer.tsx` is mounted per live pane, uses
  `useDevicePixels={false}`, and caps the image tile cache at 128. Its view state
  is local/imperative; `initialViewState` is not a general controlled prop.

#### Chrome and pane interactions

- The UI follows the design system (see "Design system" above). Styling lives
  in `app.css`, which defines every token on `:root`; rules use tokens,
  never literal colors, and surfaces are solid (no backdrop blur).
- The window is a fixed frame: a 35px `TitleBar` (on macOS the native title
  bar is hidden with `titleBarStyle: 'hiddenInset'` and the bar is the drag
  region), a tab bar per split, and a tool rail on the right. These never
  change size at runtime. Slides are full bleed below the title bar and
  under the tab bars, which overlay the slide's top edge and stay translucent
  until hovered, keyboard focused, menu-open or dragged (only colors change,
  so revealing one never resizes the Viv stage). There are no pane borders;
  the accent marker on the focused split's tab is the focus signal.
- The rail strip is a workspace grid column; the active pane's
  `ViewerChrome` portals the rail buttons over it, plus the one open
  inspector (Info, Pane, Channels, Annotations) and the annotation toolbar.
  Inspectors sit beside the rail, vertically centered in the whole split
  area whichever split has focus, as tall as their content up to the dock's
  equal insets above and below (tab bar plus 12px); the annotation toolbar always sits at the bottom center of the whole split
  area. The selected annotation's measurements are a separate card in the
  focused split's bottom-left corner (`AnnotationMeasurementDetails`),
  stacked above the class legend in `.app-stage-corner`, shown whenever
  something is selected and closable per selection. All of these overlay the
  image and must not resize the Viv stage or cause tile refetches. The rail
  has no hide button.
- Inspectors are sticky: ordinary clicks on the image do not close them, and
  switching active panes keeps the surface open while its contents update for
  the new pane. Closing the Annotations inspector deactivates annotation
  drawing so an invisible tool cannot capture the canvas.
- Pane operations are available through the title bar (common layout
  actions), the Pane inspector, the tab bar's `…` split menu, and a custom
  right-click context menu. All use pane-bound callbacks; do not route renderer
  context actions back through global IPC state.

#### Annotations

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
- Smart Click accepts a point or dragged box plus a Nucleus/Clump mode and
  raw source channel. `useSmartSegmentation.ts` owns its pane-local
  UI/generation state and uses the renderer-global lock plus the shared
  `smartSegmentationExecution.ts` crop/inference path. Successful results are
  committed as ordinary editable polygon annotations (see "Prompt-based smart
  segmentation").
- Select mode supports moving a whole annotation and dragging vertices.
  Freehand/Polygon edges expose one hover insertion handle; click it to add a
  vertex, and Option-click a real vertex to delete it (never below three).
  Option-click anywhere else on an annotation (inside it or on the selected
  outline's edge band) deletes the whole annotation; a vertex handle always
  wins, and a missed Option-click changes nothing. Deleting the selected one
  this way clears the selection rather than moving it to the next list row.
  Rectangles preserve orthogonal corners. Ellipses expose four resize handles
  derived from the stored geometry extrema, not assumed vertex indexes.
- Committed annotations remain canvas-selectable while the annotation surface is
  closed. A direct annotation hit selects it, switches to the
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
  `useAnnotationDisplay.ts` owns them, `model/annotationDisplay.ts`
  resolves per-annotation styles by reusing `enumerateSegmentationClasses` /
  `makeSegmentationColorAccessor` from `lib/geojson.ts`. They never
  touch the session document or exports. The style resolver's identity
  changes only with settings, so layers use it as their style update trigger;
  keep it independent of document edits. Imported groups with classes split
  into class subgroups in the list; a ClassLegend shows for the most recently
  styled class-colored group. It folds to its header (pane state in
  `Pane`) and can hide or show every class at once (`hideAllClasses`
  / `showAllClasses`), as the settings' Classes section can. Double clicking
  a row shows only that class (`isolateClass`, judged from the state before
  the double click's first click, which already toggled it). Hovering or
  focusing a legend row picks its class out on the slide, a hidden class
  too (`highlighted` in `useAnnotationLayers`): every other annotation
  fades through the layers' `opacity`, a uniform that rebuilds no
  attributes, and one small layer redraws just that class. Keep it that way;
  restyling tens of thousands of cells per hover would stall. The whole image nuclei are a `'model'` group
  with the same settings (Outline/Filled, opacity, One color or Per nucleus):
  `useWholeSlideSegmentationLayers` styles the chunk layers from it,
  and `modelNucleusColor` keys Per nucleus hues by the run ordinal so
  chunked and editable nuclei match. Their visibility is that group's
  per-pane Hide, like any group: mirrors share the nuclei but can each hide
  them (the segmentation store's own `visible` flag is no longer read).
- The list's search (`lib/annotationSearch.ts`, shown past 8 rows) matches
  names case-insensitively across every group, class subgroup and the whole
  image nuclei (chunked nuclei by the "Nucleus N" name their rows show). A
  cell row also matches by its folded nucleus and is shown expanded. While
  searching, matching groups show open without touching `groupOpen`.
- Which groups are expanded in the list is also pane state in
  `useAnnotationDisplay` (`groupOpen`), because the list unmounts
  whenever the inspector closes or focus moves; only a new selection expands
  a group on its own, and it folds back what the previous selection expanded
  (`autoOpenedRef`; keys the user toggled since are left alone). Collapse
  all, beside the search, closes one level per
  click (`collapseAllGroups`): open class subgroups and cell rows first,
  then the groups themselves. Reopening Annotations from the rail keeps the list
  hidden if the toolbar's list button hid it.
- Annotation points and exports remain level-0 image-pixel coordinates.
  GeoJSON export is a QuPath-style Polygon FeatureCollection and preserves the
  stable annotation UUID across repeated exports.

### The loader-wrapper pattern (display type)

`lib/downcast.ts` implements **view-only** pixel conversion by wrapping each
pyramid level's `getTile`/`getRaster` with `Object.create(level)` and
overriding the two readers — the underlying loader is never mutated.
Re-wrapping changes the loader array identity, which is exactly what makes Viv
refetch tiles (its cache key is `[loader, selections]`).

`buildDisplayTypeLoader` backs the split menu's Display as: the pane
snapshots its raw contrast windows and passes a uint8, uint16, or float32
wrapper to Viv while the session-owned raw loader remains the source for
measurements and segmentation. Smart and whole-slide segmentation have their
own raw-pixel preprocessing path and **must not** read display-converted or
contrast-adjusted output. Live per-tile filters stay in JS; on-demand model
work belongs in Python.

### Prompt-based smart segmentation

Introduced in commit `2402f0a3eb236eedccd45bc8f533ff9e2f5fb867`.

The Smart Segment annotation tool creates one editable polygon from a point
prompt. A dragged Nucleus box enumerates nuclei inside that bounded field and
may create several polygons; large fields are split into overlapping
nucleus-scale inference tiles with disjoint centroid ownership. It does **not**
segment the whole WSI. The tool supports explicit **Nucleus** and **Clump /
Organoid** modes and a single source-channel selector.

The request path crosses all three process boundaries:

1. `useAnnotationInteraction.ts` reports the point or dragged box in
   level-0 image coordinates.
2. `useSmartSegmentation.ts` calls `executeSmartSegmentation`
   (`lib/smartSegmentationExecution.ts`), which uses
   `lib/smartSegmentationCrop.ts` to read a bounded crop from the session's raw
   loader (never the pane's display-type wrapper). Metadata-aware fields are ~128 µm for nuclei and ~1 mm for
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
   download, and integrity verification;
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
selection, vertex editing, undo, quantification, and GeoJSON export use the
existing annotation pipeline. `ActiveAnnotationTool` includes `"smart"`, but persisted geometry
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
  retryable by clicking again.
- After the first renderer load, Electron prepares the cached default model
  and automatic decoder in the background using the existing sidecar and
  request queue. Startup never downloads weights or opens consent dialogs;
  missing or invalid caches stay on the normal first-use path. An early click
  shares preparation, and quitting prevents pending preparation from spawning
  a worker. Successful built-in checksums are cached for the app session and
  invalidated when the model file's identity, size, or timestamps change.
- There is currently **no UI or IPC to add or remove checkpoints** (the model
  library went with the legacy UI). `list-models` still reports built-in
  models and any entries already in `userData/models/custom-models.json`,
  verified against their stored SHA-256 on first use each launch; the
  whole-image segmentation setup lets the user pick among them. If import
  comes back: inspect the architecture in the sidecar before accepting, copy
  into `userData/models/custom`, never retain or send the user's original
  path, and load custom checkpoints only through PyTorch's
  `weights_only=True` — never enable pickle fallback for user files. Changing
  the selected model restarts the persistent sidecar because one process owns
  one loaded model.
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

### GeoJSON import (`lib/geojson.ts`, `useAnnotationImport.ts`)

QuPath-style GeoJSON → `partitionGeoJsonFeatures` splits `objectType:
"annotation"` features (ordinary annotations, plus the whole-slide nuclei
collection) from the rest. Polygon segmentation features become **editable
polygon annotations** via `importedSegmentationItems`
(`app/lib/importedSegmentationAnnotations.ts`): cells and their
`nucleusGeometry` go into paired `imported-segmentation:cell|nucleus:` collections
that keep the source properties (including `classification`), so class
display, deletion of a cell with its nucleus, and re-export all work on the
normal annotation document. The editor supports one exterior ring, so holes
are dropped on import and the Annotations inspector reports how many were
filled (re-export writes the filled outline). In the annotation list a cell and its
nucleus are one row (`foldImportedRows`): the cell's row draws the nucleus
inside its icon, and its chevron shows the nucleus as a nested row below.
Which cell rows are expanded is pane state with the open groups
(`cellRowOpenKey` in `groupOpen`); a nucleus selected on the slide expands
its cell's row. This applies while the group shows both; showing only cells
or only nuclei lists those, unnested.

#### Cell class files (`lib/cellClasses.ts`, `app/lib/importedCellClasses.ts`)

Classes usually come after segmentation, so they can arrive in their own
small file instead of a reclassified GeoJSON: a CSV/TSV (`cell_id,class`,
optional color column; header names are guessed, no header means ID then
class) or a JSON map/array. Import… and a drop accept them next to GeoJSON
(a drop imports GeoJSON first); an imported group's display settings have
Import classes…, which targets that group, while Import… picks the group
whose cells the file names most. IDs match the source feature id
leniently (`cell15250` = `15250` = `15250.0`), or the 1-based position
("Cell N") when the GeoJSON had no ids. A match writes the normal
`classification: { name, color }` into the cell's and nucleus's
`sourceProperties` (`setClassifications`, one undo step), so class display,
the legend and the QuPath-style export need nothing else. Classes are keyed
by color, so distinct names always get distinct colors: the file's, else the
color a class of that name already has, else a palette pick. The importing
split switches that group to Color by Class with every class shown.

### Memory/lifecycle management (`lib/imageLifecycle.ts`)

WSI loaders are large and leaks are real; this code fights them deliberately:

- `releaseLoaderArray` calls every disposer (`abort/close/destroy/dispose`) and
  empties the array, WeakSet-guarded against double-release. `ImageSession`
  disposal goes through it once the last owning pane lets go.
- **The deck.gl teardown dance**: a pane keeps its viewer mounted across image
  close (swap to `BLANK_LOADER`), and closed panes are parked rather than
  unmounted. Close/replace renders the blank loader first, then waits
  `afterViewerDiff()` (two `requestAnimationFrame`s, `model/retireSession.ts`)
  so deck.gl finalizes layer state through the working *finalize-on-diff* path
  before the session is released. Keep this two-phase pattern in
  `usePanePool.ts`.
- **Evicting a viewer is the one real Deck teardown.** It skips the blank phase
  because it releases no loader, and `LayerManager.finalize()` finalizes every
  layer anyway. `Deck.finalize()` leaves the luma device running (its
  `CanvasObserver` keeps a `matchMedia` listener and DOM observers, which retain
  the context), so `SlideViewer` stops them with `canvasContext.destroy()` and
  frees the context with `loseDevice()`. That runs in a timeout from a
  **passive** cleanup so deck has finalized first. Each eviction logs a Chromium
  context-lost line; that is expected.
- Per-pane async generations invalidate in-flight loads when a newer
  load/close supersedes them.

## Important constraints & gotchas

- **`MAX_VIV_CHANNELS = 10`** (`constants.ts`): Viv hardcodes 10 channels
  in its shaders and throws past that (still `MAX_CHANNELS = 10` in
  `@vivjs/constants@0.22.x`, verified after the Aug 2026 upgrade).
  Multiplex files (e.g. 18-channel) must be down-selected.
  `useChannels` keeps a stable set of "loaded slots" separate from
  visibility: hiding a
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
- Annotations carry **image-pixel coordinates**; mirrors share them, and any
  future cross-image copy assumes the images are registered to the same frame.
- The annotate-vs-pan cursor is driven from **CSS** (`.app-viewer canvas`
  rules in `app.css`), not deck — `VivViewer` hardcodes `getCursor` after spreading
  `deckProps`, so a `getCursor` passed in is ignored.

### deck.gl 9.3 stack quirks (Aug 2026 upgrade)

The rendering stack is: `@hms-dbmi/viv@0.22.1` (**exact pin** — Viv minors are
declared breaking by upstream), `deck.gl ~9.3.x`, `@luma.gl/core ^9.3.x`,
React 19, Electron 43, Vite 8/Rolldown, electron-builder 26. Viv declares
`~9.3.x` deck peers — move them **together**, never bump one alone.

- **Per-axis zoom** (`src/lib/orthoViewState.ts`): deck.gl 9.3 changed
  OrthographicView view states to carry `zoomX`/`zoomY` and to *ignore* scalar
  `zoom` when those fields are present. Every view state crossing the deck
  boundary is normalized back to scalar zoom via `normalizeOrthoViewState()` in
  `SlideViewer`'s `onViewStateChange`. The sync layer
  (`src/app/model/viewport.ts`) speaks scalar zoom; skipping normalization silently kills zoom sync while panning still
  works.
- **Click delay workaround**: deck.gl ≥9.3.4 delays `onClick` by the
  double-click recognition window (visgl/deck.gl#10384) — every canvas click
  (selection, polygon placement) lags visibly. The viewer passes
  `eventRecognizerOptions: { click: { interval: 1 } }` via `deckProps`.
  Double-click uses a separate recognizer and still works; re-verify if you
  ever remove this.
- **React `<StrictMode>` must stay OFF** (`src/main.tsx` has the full note):
  its dev-only double-mount violates `usePanePool`'s single-mount
  teardown contract — the unmount cleanup marks every pane runtime dead and
  surviving refs never re-provision, so opening images fails with "target pane
  is no longer available". Production never double-mounts, so leaving it off
  costs nothing. Make the pool idempotent first if you want StrictMode.

### Packaging & toolchain notes (Aug 2026)

- **TypeScript stays on 5.x / 6.x line — do not jump to TS7**: typescript-eslint
  typed linting has no TS7 support yet (no stable compiler API); it would break
  the lint gate.
- `electron-builder.json5` now carries the real `appId`
  (`com.japo.wsi-viewer`) and `productName` (WSI Viewer). Its `files` config
  **excludes `node_modules` entirely** — Rolldown inlines all dependencies into
  `dist/` + `dist-electron/`; shipping node_modules was ~36k files of dead
  weight. Revisit only for native modules that can't be bundled.
- **Wipe `release/` before repackaging after major toolchain changes**
  (`rm -rf release && npm run build:app`). A dirty output dir once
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
- **UI text never uses the middle dot (`·`).** Join facts with ` / `
  ("Smart nuclei / DAPI", "2,383 cells / 3 classes") and a channel number and
  its name with ` - ` ("1 - DAPI").
