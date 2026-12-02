# WSI Viewer

A desktop app for viewing and annotating large microscopy images, in brightfield (RGB) or multichannel fluorescence.
Tiled formats load only the parts in view.

![Three views of one tissue core: segmented cells colored by class, brightfield, and multichannel fluorescence](docs/images/screenshot.webp)

Built with Electron, React, and [Viv](https://github.com/hms-dbmi/viv).

## What it does

### View and compare

- Open images from the File menu or drop them on the window.
- Show up to 4 images side by side in resizable splits, with tabs in each
  split (up to 64 open images).
- Mirror an image into a second pane to see it with different settings.
- Match the position and zoom of several panes, or keep their movement
  synchronized.

### Adjust channels

- Show up to 10 channels at once, each with its own color and limits.
- Set contrast automatically, or by hand on a histogram.

### Annotate and measure

- Draw freehand outlines, polygons, rectangles, and ellipses, then move them
  or edit their points, with undo and redo.
- Select an annotation to see its area, perimeter, and the minimum, maximum,
  mean, and median of each visible channel.
- Import and export QuPath-style GeoJSON.

### Segment

- **Smart Click:** click a nucleus or a clump/organoid to outline it, or drag a
  box to outline every nucleus inside.
- **Whole image:** find the nuclei across the entire slide.
- Import cell and nucleus segmentations from GeoJSON, then add cell classes
  from a CSV, TSV, or JSON file (a cell ID, a class, and optionally a color).
- Color cells by class, and hide or highlight classes from a legend.

Smart Click and whole image segmentation run on your computer and currently
need a Mac with Apple Silicon. The model is not bundled: the app asks before
downloading it on first use.

## Supported image formats

| Format | Extensions | Notes |
| --- | --- | --- |
| OME-TIFF | `.ome.tif`, `.ome.tiff` | Multichannel and pyramidal; only the first image in the file is opened; no Zstandard compression |
| TIFF | `.tif`, `.tiff` | Without OME metadata: first image and first channel only, no pyramid; no Zstandard compression |
| OME-Zarr | `.ome.zarr`, `.zarr` | Use File > Open OME-Zarr Dataset…; the folder name must end in `.zarr` and the folder must be a multiscale image at its top level; sharded datasets are not supported |
| PNG | `.png` | Non-pyramidal RGB, up to 4096 x 4096 |
| JPEG | `.jpg`, `.jpeg` | Non-pyramidal RGB, up to 4096 x 4096 |
| Aperio | `.svs` | Read through OpenSlide |
| Leica | `.scn` | Read through OpenSlide |
| Hamamatsu | `.ndpi`, `.vms`, `.vmu` | Read through OpenSlide |
| 3DHISTECH MIRAX | `.mrxs` | Read through OpenSlide |
| Ventana | `.bif` | Read through OpenSlide |
| Zeiss | `.czi` | Read through OpenSlide; uncompressed or Zstandard only, no JPEG XR |
| Sakura | `.svslide` | Read through OpenSlide |
| DICOM WSI | `.dcm` | Read through OpenSlide; whole-slide DICOM only |
| ARGOS | `.avs` | Read through OpenSlide |

Z-stacks and time series show only their first Z plane and first timepoint.

Vendor slides saved as `.tif` or `.tiff` (Philips, Trestle, and some Ventana
slides) are read as TIFF, not through OpenSlide. Without OME metadata they open
as a single channel with no pyramid.

Formats read through OpenSlide need its Python worker (see
[Development](#development)). Support follows the bundled OpenSlide 4.0.1 and
has not been tested with sample files of every format. They are exposed as an
RGB pyramid; vendor-specific multidimensional channels are not preserved, so
fluorescence slides may not open or display correctly. Multi-file formats such as MRXS,
VMS, VMU, and DICOM require their companion files to remain next to the
selected index file.

## Install

Download the dmg from the [latest release](https://github.com/kuko6/wsi-viewer/releases/latest)
(Macs with Apple Silicon, macOS 14 or newer) and drag WSI Viewer to
Applications. The app isn't signed with an Apple Developer ID, so macOS blocks
it the first time: go to System Settings, Privacy & Security and choose
**Open Anyway**.

## Development

### Requirements

- Node.js 22.12 or newer.
- For segmentation and OpenSlide formats: a Mac with Apple Silicon and
  [uv](https://docs.astral.sh/uv/), which provides the pinned Python 3.11.9.
  Without uv, set `PYTHON_BIN` to a matching interpreter.

### Run

```bash
npm install
npm run build:sidecar
npm run dev
```

`npm run build:sidecar` builds the Python workers into `sidecar/dist/`. Run it
once, and again after changing anything in `sidecar/`. You can skip it if you
only need TIFF, OME-Zarr, PNG, and JPEG images without segmentation.

If Electron does not start after a fresh install, its binary download may have
been blocked. Run `node node_modules/electron/install.js` and try again.

### Package

```bash
npm run build:sidecar
npm run dist
```

This writes a dmg for macOS on Apple Silicon to `release/`. Builds are
ad-hoc signed, not signed with a Developer ID or notarized. Releases are built
by GitHub Actions when a `v<version>` tag is pushed (see CLAUDE.md,
Releases).

### Further reading

- [sidecar/README.md](sidecar/README.md): building and running the Python
  workers.
- [docs/cross-platform-deployment.md](docs/cross-platform-deployment.md): the
  plan for Windows and Linux releases.

## License

[MIT](LICENSE). Bundled dependencies and downloaded models keep their own
licenses.
