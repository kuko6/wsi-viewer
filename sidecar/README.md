# Native sidecars

This directory contains the Python workers used for functionality that should
not run in Electron's renderer or main-process event loop:

- `smart-segmentation` runs click-prompted SAM inference.
- `open-slide` reads OpenSlide-compatible whole-slide formats.

Both workers use length-prefixed stdin/stdout protocols. Protocol data is
written to stdout and diagnostics are written to stderr; avoid adding ordinary
stdout logging to either worker.

## Platform support

The packaged sidecars currently target macOS Apple Silicon only. The build is
pinned to CPython 3.11.9 in `.python-version` and to the exact package versions
in:

- `requirements-macos-arm64.txt`
- `requirements-open-slide-macos-arm64.txt`

The build script rejects other operating systems, architectures, and Python
versions.

## Build

From the repository root, run:

```bash
npm run build:sidecar
```

The script creates or reuses `sidecar/.venv`, installs both dependency sets,
and builds two PyInstaller `onedir` artifacts:

```text
sidecar/dist/smart-segmentation/smart-segmentation
sidecar/dist/open-slide/open-slide
```

Install `uv` to let the script download the pinned Python runtime
automatically. Alternatively, set `PYTHON_BIN` to an existing CPython 3.11.9
interpreter:

```bash
PYTHON_BIN=/path/to/python3.11 npm run build:sidecar
```

`npm run build` rebuilds the sidecars before packaging. `npm run build:app`
reuses the existing `sidecar/dist` artifacts, so run `npm run build:sidecar`
first when Python code, requirements, or PyInstaller specs have changed.
Electron Builder copies both `onedir` directories into the packaged app's
resources.

During development, Electron also uses the executables under `sidecar/dist`.
After changing a Python worker, rebuild it before testing. To run source
directly instead, point Electron at executable wrapper scripts with:

```bash
SMART_SEGMENTATION_SIDECAR=/absolute/path/to/smart-wrapper
OPENSLIDE_SIDECAR=/absolute/path/to/openslide-wrapper
npm run dev
```

Each wrapper must activate or invoke the appropriate Python environment and
forward all command-line arguments to its worker.

## Smart segmentation

The Electron renderer sends a bounded, single-channel level-0 crop, not the
whole-slide path, to `smart_segmentation_sidecar.py`. The worker normalizes the
crop, runs the selected SAM checkpoint with one positive point, isolates the
connected component containing the click, and returns one editable exterior
polygon.

The built-in model is the microscopy-tuned micro-sam `vit_b_lm` checkpoint.
Imported SAM or micro-sam ViT-B, ViT-L, and ViT-H checkpoints are supported;
the sidecar inspects imported files to identify their architecture before
Electron adds them to the model library. MobileSAM/ViT-T, SAM 2, Cellpose, and
checkpoints requiring custom Python code are not supported.

Model weights are intentionally not packaged. On first use, Electron asks for
consent before downloading the official BioImage.IO `diplomatic-bug` v1.2
`vit_b.pt`, verifies micro-sam's pinned XXH128 checksum, and stores the model
plus a SHA-256 manifest under the app's user-data directory.

User-imported checkpoints are copied into `userData/models/custom`, hashed, and
selected from the Smart Segment controls; the original path is not retained.
Imported files must load through PyTorch's `weights_only=True` path. The legacy
pickle fallback is restricted to the checksum-pinned built-in model.

The worker keeps one model loaded and is restarted when model selection
changes. On Apple Silicon it resets the predictor and releases the MPS cache
after every interactive request to reduce idle unified-memory use. This policy
is appropriate for clicks, but should be revisited before adding batched
inference.

## OpenSlide

`open_slide_sidecar.py` owns native OpenSlide handles for `.avs`, `.bif`,
`.czi`, `.dcm`, `.mrxs`, `.ndpi`, `.scn`, `.svs`, `.svslide`, `.vms`, and
`.vmu` files. Electron sends it absolute paths selected by the user, then
requests 256-by-256 RGB tiles by handle, pyramid level, and tile coordinate.
Formats such as MRXS, VMS, VMU, and DICOM may rely on companion files next to
the selected index file; those files must remain together.

OpenSlide is a separate persistent process so smart-segmentation model restarts
and GPU cleanup cannot interrupt image tile I/O. Requests are serialized, slide
handles are closed when their loaders are released, and all remaining handles
are closed when stdin reaches EOF or the process exits.
