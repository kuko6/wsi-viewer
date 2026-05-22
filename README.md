# Viv Local Perf Test

Throwaway Electron + React + Vite app for measuring how fast `@hms-dbmi/viv`
renders whole-slide microscopy images from **local disk** — no network in the
data path.

## Run

```bash
npm install   # if you haven't
npm run dev
```

This starts Vite, builds the Electron main/preload, and launches the Electron
window. Drag an OME-TIFF onto the window (or click "Choose a file"). Load time
and time-to-first-render are shown in the top-right panel and logged to the
DevTools console.

## What it does

- Drag-and-drop a local `.ome.tif` / `.ome.tiff` file (or pick via file
  dialog). The browser `File` object is passed straight to Viv's `loadOmeTiff`
  — no localhost server, no HTTP range requests.
- Renders with `PictureInPictureViewer` sized to the window.
- Reads channel count from OME metadata and shows a per-channel panel:
  visibility checkbox, color picker, contrast min/max sliders. Initial colors
  and contrast come from the OME metadata when present.
- Measures `loadOmeTiff` completion time and `onViewportLoad` first-tile time
  via `performance.now()`.
- Also accepts an OME-Zarr URL (e.g. an OME-NGFF served by something already on
  disk via `file://` or local HTTP). Only included because Avivator does it;
  the **local-disk path under test is OME-TIFF drag-drop**.

## Notes on test file format (perf-relevant)

For meaningful perf numbers, the test file should be:

- **A proper OME pyramid.** Generate it with
  [`bioformats2raw`](https://github.com/glencoesoftware/bioformats2raw) →
  [`raw2ometiff`](https://github.com/glencoesoftware/raw2ometiff). Flat
  single-resolution TIFFs will make Viv look slow because every zoom-out has
  to subsample full-res tiles.
- **An "Indexed" OME-TIFF with `offsets.json`.** For files with many channels
  (fluorescence!), Viv otherwise scans the whole IFD chain on open. Generate
  with [`generate-tiff-offsets`](https://github.com/hms-dbmi/generate-tiff-offsets)
  and place `offsets.json` next to the TIFF. Without it, load time scales with
  channel count × z-slices.

## Stack

- electron (`vite-plugin-electron/simple`)
- React 18
- `@hms-dbmi/viv` 0.21

Main process is thin (just `BrowserWindow` with `contextIsolation: true` and a
preload script). All Viv usage is in `src/App.tsx`.
