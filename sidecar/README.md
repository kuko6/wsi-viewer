# Smart-segmentation sidecar

The Electron renderer sends a bounded, single-channel level-0 crop to this
worker over stdin. The worker normalizes the crop, runs the microscopy-tuned
`vit_b_lm` checkpoint or a user-imported compatible SAM checkpoint with a
positive point prompt, isolates the connected component containing the click,
and returns one editable exterior polygon. ViT-B, ViT-L, and ViT-H checkpoints
from SAM or micro-sam are supported; the sidecar inspects imported files to
detect the architecture before Electron adds them to the model library.

Build the macOS Apple Silicon `onedir` bundle before packaging:

```bash
npm run build:sidecar
```

The build is pinned to CPython 3.11.9 (see `sidecar/.python-version`) and the
exact dependency versions in `requirements-macos-arm64.txt`. When `uv` is
installed, the script downloads that Python runtime automatically and creates
or reuses `sidecar/.venv`. Set `PYTHON_BIN` only to override this with an
existing matching interpreter.

The model checkpoint is intentionally not packaged. Electron downloads the
official BioImage.IO `diplomatic-bug` v1.2 `vit_b.pt` file on first use,
verifies micro-sam's pinned XXH128 checksum, and stores a SHA-256 manifest in
the app's user-data directory for subsequent verification. User-imported
checkpoints are copied into `userData/models/custom`, hashed, and selected from
the Smart Segment controls, so the original file can be moved or deleted.
Imported files must load through PyTorch's safe `weights_only=True` path; the
legacy pickle fallback is reserved for the checksum-pinned built-in model.

The same build command also produces the separate `open-slide` executable.
That process owns native OpenSlide handles for `.svs` and `.scn` files and
returns requested RGB channel tiles to Electron. It is intentionally separate
from smart segmentation so model restarts and GPU cleanup cannot interrupt
image tile I/O.
