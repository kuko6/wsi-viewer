# Sidecar size & runtime research (Aug 2026)

Companion to [cross-platform-deployment.md](cross-platform-deployment.md), which
owns the CI-matrix/packaging plan. This file owns **why the bundle is big** and
the ranked options for shrinking it, with measurements taken on this machine.

## Where the bytes are

`sidecar/dist/smart-segmentation` = 567 MB after adding micro-sam 1.8.10
automatic-instance inference, of which `_internal/torch` = 319 MB
(`libtorch_cpu.dylib` alone is 249 MB). The previous prompt-only bundle was
469 MB; micro-sam's inference import graph accounts for the increase. open-slide
adds 45 MB. Model weights are not bundled (downloaded on consent), so all of
this is runtime.

`sidecar/dist/tiff-crop` (85 MB) was an orphaned July artifact with no spec and
no references anywhere in the repo — not shipped via extraResources; safe to
delete locally.

## Measured wins (mac arm64, torch 2.12.0)

| Change | Measured/expected saving | Risk |
|---|---|---|
| `strip -x` on libtorch dylibs | libtorch_cpu 249→186 MB, libtorch_python 27→18 MB = **−72 MB verified** | Low. Plain `strip` FAILS on these dylibs (indirect symbol table) — must use `-x`. Add to build script/spec post-step. |
| Keep `torchvision` while ViT-T ships | MobileSAM's TinyViT path adds `timm`, which declares `torchvision`; removal now needs a frozen-runtime import and inference check | Do not remove yet |
| PyInstaller excludes: `torch.distributed*`, `torch._dynamo`, `torch._inductor`, `torch.onnx`, `torch.testing`, `torch.utils.tensorboard`, `torch.utils.benchmark` | tens of MB (Python-side mostly); verify each exclude empirically per torch version, cold-start test after every change | Low-medium |
| scipy/skimage stay | sidecar needs `scipy.ndimage` + `skimage.measure`; skimage hard-depends on scipy anyway | — |

Realistic first-pass outcome: **~567 → ~475–500 MB**. Going lower now also
requires narrowing micro-sam/torch-em's imported plotting and data stack, with
frozen AIS/AMG tests after every exclusion. Community claims of 130–200 MB
torch bundles extrapolate from Linux; macOS arm64 ships one unified MPS wheel
(no smaller CPU variant exists), so don't expect them here.

## Runtime replacement option (strategic)

Replace torch with **ONNX Runtime**: official mac arm64 wheel ≈ 35–45 MB
installed, CoreML EP included (Windows wheel carries DirectML). Estimated
sidecar ~80–150 MB, GPU acceleration survives on all three platforms.

Blockers before committing:

- Meta's segment-anything exports only prompt encoder + mask decoder officially;
  full image-encoder export needs third-party tooling (samexporter,
  sam_onnx_full_export). micro-sam `vit_t_lm` has a proven ONNX export;
  `vit_b_lm` fidelity is unverified.
- User-imported ViT-T/B/L/H checkpoints would need a per-checkpoint ONNX
  export step at import time (or keep a thin torch conversion path).
- CoreML EP latency for the ViT-B 1024² encoder vs today's ~700 ms MPS click is
  unbenchmarked; CoreML has first-call compilation cost (cache the compiled
  model).
- Mask-selection logic (score picking, connected-component filtering) currently
  in Python/torch would need porting if we ever drop Python entirely
  (onnxruntime-node endgame).

Rejected by research consensus: ExecuTorch desktop (immature for vision),
sam.cpp (unmaintained since 2023, CPU-only, no micro-sam weight story),
python-build-standalone raw shipping (dominated by CI PyInstaller matrix — same
torch size problem plus manual signing surface), first-launch pip install
(breaks offline/Gatekeeper).

## Recommended order

1. Apply `strip -x` now (−72 MB verified), then test PyInstaller excludes one
   at a time. Keep `torchvision` until TinyViT passes a frozen build without it.
2. Cross-platform CI matrix per cross-platform-deployment.md; linux/win use
   CPU-only torch wheels (`--index-url https://download.pytorch.org/whl/cpu`),
   which ARE much smaller there — no CUDA libs.
3. ONNX prototype gated on a benchmark day: export vit_b_lm encoder+decoder,
   compare mask parity + CoreML/CPU latency against MPS. Commit only if it wins.
