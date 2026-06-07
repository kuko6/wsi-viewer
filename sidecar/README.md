# Smart-segmentation sidecar

The Electron renderer sends a bounded, single-channel level-0 crop to this
worker over stdin. The worker normalizes the crop, runs the microscopy-tuned
`vit_b_lm` checkpoint with a positive point prompt, isolates the connected
component containing the click, and returns one editable exterior polygon.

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
the app's user-data directory for subsequent verification.
