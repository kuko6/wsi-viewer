# Cross-platform deployment (Windows + Linux)

Notes on extending the app's packaging beyond macOS Apple Silicon to Windows and
Linux. The renderer and main process are already cross-platform; the work is
almost entirely in the **Python sidecar** and **CI**.

## Plan (Dec 2026)

Decided after comparing with outliner's packaging. The research below still
holds; this is the order it gets done in.

1. **macOS arm64 releases, sidecars as they are.** Done:
   `.github/workflows/release.yml` builds on a version tag, ad-hoc signs,
   checks the signature and drafts a GitHub release (CLAUDE.md, Releases).
   The workflow is already a matrix with one entry.
2. **Segmentation moves to ONNX** (`onnxruntime-node`, ported from outliner's
   `src/core/segmentation`), removing the 556 MB PyTorch sidecar and every
   CPU-vs-CUDA question below. Model choice stays: a model is an ONNX
   *model package* (`manifest.json` plus encoder, prompt decoder and
   optional automatic-nuclei decoder). `vit_t_lm` is bundled; `vit_b_lm` and
   `vit_l_lm` download on consent once their exports match the PyTorch
   masks. People's own SAM-family checkpoints go through a supported export
   tool (from `experiment/onnx-segmentation`) that runs outside the app; the
   app imports the resulting package. It does not run `.pth` files, since
   that needs PyTorch inside the app. The manifest names the architecture
   family so non-SAM models can be added later.
3. **OpenSlide stays a Python sidecar.** It is small (44 MB) and portable:
   `openslide-bin` publishes wheels with the native library for all three
   OSes. Replace `build-macos-arm64.sh` with a cross-platform uv-driven
   script that builds only `open-slide`, make `target_arch` mac-only in its
   spec, and add `.exe` in `electron/openSlide.ts` on Windows.
4. **Windows and Linux** join the release matrix (`windows-latest`,
   `ubuntu-latest`), each building its own `open-slide` sidecar and
   installer. `onnxruntime-node` is `asarUnpack`ed and trimmed to the
   runner's platform, as in outliner.

Sections 1-5 below were written for keeping PyTorch on every platform; after
step 2 only their `open-slide` parts apply.

## TL;DR

- A GitHub Actions matrix (macOS + Windows + Linux runners) is the right
  approach — and for the sidecar it is **mandatory, not optional**. PyInstaller
  is not a cross-compiler: it freezes the interpreter + native wheels (torch,
  scipy, scikit-image) for the OS/arch it runs on. You **cannot** build the
  Windows or Linux sidecar from a Mac.
- `electron-builder` defaults to packaging for the host OS, so one matrix
  produces all three installers without any cross-building.
- `electron-builder.json5` already declares all three targets: mac `dmg`/arm64,
  win `nsis`/x64, linux `AppImage`. The renderer + main process are already
  portable.

## What needs to change

### 1. The sidecar build is hard-pinned to macOS arm64

- `sidecar/build-macos-arm64.sh:9-12` hard-exits on anything but Darwin/arm64,
  and is zsh-only.
- `sidecar/smart-segmentation.spec:46` hard-codes `target_arch="arm64"` — a
  macOS-only PyInstaller concept that breaks on Win/Linux. Must be `None`
  off-mac.
- `sidecar/requirements-macos-arm64.txt` is mac-specific, mainly because of
  **torch** (see the CPU-vs-CUDA decision below).

**Recommended fix:** replace the single zsh script with a cross-platform Node
entrypoint (`scripts/build-sidecar.mjs`) driven by `uv`. `uv` runs on all three
OSes and can provision the pinned CPython 3.11.9 everywhere. The Node script
handles the `bin/` vs `Scripts/` venv difference and selects the right
requirements file, so `npm run build:sidecar` works uniformly in CI and locally.
Alternative: three separate per-platform scripts (more duplication, less magic).

### 2. Device selection in the Python sidecar is MPS-only

`sidecar/smart_segmentation_sidecar.py` only knows `mps`-or-`cpu`
(`_load_best_device:137`, `_release_working_memory:199`, `_fallback_to_cpu:158`).
Generalize to: prefer `cuda` if `torch.cuda.is_available()`, else `mps`, else
`cpu`; dispatch `empty_cache()` to the matching backend
(`torch.cuda.empty_cache()` vs `torch.mps.empty_cache()`, no-op on CPU). Small,
well-contained change. The MPS memory-management notes in `CLAUDE.md` stay valid
for the MPS path.

### 3. Windows executable naming

`sidecarExecutablePath()` (`electron/smartSegmentation.ts:105`) returns
`.../smart-segmentation/smart-segmentation`. On Windows, PyInstaller emits
`smart-segmentation.exe`. Add
`process.platform === 'win32' ? 'smart-segmentation.exe' : 'smart-segmentation'`
in both the packaged and dev branches.

### 4. npm scripts

`build:sidecar` currently calls the mac script directly. Point it at the
cross-platform dispatcher so `npm run build` works on every runner.

### 5. CI workflow (`.github/workflows/release.yml`)

Matrix of `macos-14` (arm64), `windows-latest`, `ubuntu-latest`. Each job:
checkout → setup-node + `npm ci` → `astral-sh/setup-uv` → build sidecar →
`npm run build:app` → upload artifacts (and on a tag, attach to a GH Release).
No cross-building; each runner builds its own native sidecar + installer. Linux
AppImage builds cleanly on ubuntu via electron-builder.

## The decision that drives everything: CPU vs CUDA on Win/Linux

On macOS arm64 the default PyPI torch wheel gives MPS for free. On Windows/Linux
you choose:

- **CPU-only torch** (`--index-url https://download.pytorch.org/whl/cpu`):
  ~150–250 MB sidecar, runs anywhere, but ViT-B inference on CPU is several
  seconds/click instead of ~700 ms. One wheel per platform.
- **CUDA torch**: ~2–2.5 GB sidecar, fast — but only on machines with an NVIDIA
  GPU + drivers; CPU users get nothing extra. Much heavier CI artifacts.

**Recommendation:** ship **CPU-only** for Win/Linux v1 (matches the
"works everywhere" intent, keeps artifacts sane); add a CUDA variant later only
if there's demand. Either way it's a per-platform requirements file the build
dispatcher selects.

**Also confirm:** Intel Macs? Current scope is arm64-only. Supporting them means
an extra x64 mac sidecar build (a `macos-13` runner) — easy to add but doubles
mac artifacts. Out of scope unless wanted.

## GitHub-hosted runners: availability & cost

### They all exist

- `ubuntu-latest` (x64)
- `windows-latest` (x64)
- `macos-14` / `macos-latest` — **Apple Silicon (M1, arm64)**, exactly what the
  arm64 sidecar needs. (`macos-13` is Intel x64, for optional Intel Mac builds.)

### Free? Public vs private

**Public repo → free.** Standard runners (all three OSes, including arm64
`macos-14`) consume **zero** minutes on public repos. Unlimited. Easiest path.

**Private repo → free *allotment*, but macOS is expensive.** Monthly included
minutes (GitHub Free: **2,000/mo**, Pro: 3,000, Team: 3,000), billed in
*Linux-equivalent* minutes with multipliers:

| OS      | Multiplier | 15-min build costs |
| ------- | ---------- | ------------------ |
| Linux   | **1×**     | 15 min             |
| Windows | **2×**     | 30 min             |
| macOS   | **10×**    | **150 min**        |

One full matrix release run ≈ **~195 minutes** of quota (mac dominates). On the
Free plan's 2,000/mo that's ~10 release builds/month before paying (~$0.08/min
over the cap, again ×10 for mac).

### What this means

- **Public repo:** the whole matrix is free.
- **Private repo:** workable, but the macOS 10× multiplier is the cost driver.
  Mitigate by:
  - **Caching** the heavy bits (uv-managed CPython + torch/PyInstaller wheels);
    the sidecar's torch install is the slow part.
  - Gating expensive builds on **tags/releases only**; run cheap checks (`tsc`,
    lint, Linux-only) on PRs.

Notes:
- The free *standard* macOS runner is the 3-core M1. Larger/faster macOS runners
  are "larger runners" and are **never** free, even on public repos — not needed
  here.
- Free-tier minute counts and the macOS multiplier are GitHub billing policy
  that shifts over time — confirm current numbers in GitHub's billing docs when
  setting this up. Runner availability (arm64 mac, win, linux) is stable.
