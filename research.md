# Research: Cellpose-SAM as third segmentation backend (alongside micro-sam vit_b/vit_t)

## Summary
Cellpose-SAM (cellpose ≥4.x) is automatic whole-field instance segmentation only — **no interactive point/box prompts**, so it does not drop into the current one-click SAM protocol. Weights are a red flag for bundled/commercial distribution (training data CC-BY-NC per upstream notice; code itself BSD-3). Technically it coexists cleanly with segment_anything in one env and PyInstaller-freezes like any torch app, but the interaction model mismatch + license question make it **(b) moderate work** at best, and likely not worth it while micro-sam already covers point-prompt nuclei.

## Findings

1. **No point/box prompting.** `CellposeModel.eval()` signature (cellpose 4.1/4.2 docs) takes only image-level params (`diameter`, `flow_threshold`, `cellprob_threshold`, `channels`, …) — no points/boxes/mask-prompt arguments anywhere in the API. Cellpose-SAM is flow-field-based dense segmentation: feed image → get all masks. The GUI's "manual segmentation" is human drawing + correction, not model prompting. [API docs](https://cellpose.readthedocs.io/en/latest/api.html), [settings note: Cellpose 3 `models.Cellpose` removed in v4, use `CellposeModel`](https://cellpose.readthedocs.io/en/latest/settings.html)
   - Usage: `model = CellposeModel(gpu=True, pretrained_model="cpsam")` (default is now `cpsam_v2`); `masks, flows, styles = model.eval(img, diameter=None)`.

2. **Licensing — real red flag for bundling.**
   - Code: BSD 3-Clause, © HHMI. Permissive.
   - **Weights**: upstream states "The Cellpose-SAM model is trained on data licensed under CC-BY-NC"; the annotated dataset is also CC-BY-NC. No explicit separate weights license published on the HF repo. Active image.sc thread debates whether commercial bioimage software (ZEISS arivis, Thermo Amira advertise cpsam workflows) may redistribute/use the pretrained weights; no clear HHMI statement resolved it. For an app with download-consent flow this is at minimum a "research-only unless you obtain clarity" flag. [image.sc thread](https://forum.image.sc/t/question-about-cellpose-sam-pretrained-model-licensing-in-commercial-bioimage-software/121128), [HF ONNX mirror notice](https://huggingface.co/keejkrej/cellpose-cpsam-onnx)

3. **Package/runtime cost.**
   - Checkpoint `cpsam` / `cpsam_v2`: **~1.23 GB each** (SAM ViTL backbone); repo total ~4 GB incl. new cpdino models. Bigger than micro-sam vit_b (~375 MB) and way bigger than vit_t. [HF mouseland/cellpose-sam](https://huggingface.co/mouseland/cellpose-sam/tree/main)
   - pip deps beyond torch/torchvision (cellpose 4.2): numpy, scipy, natsort, tifffile, tqdm, opencv-python-headless, fastremap, imagecodecs, roifile, fill-voids — and notably **`segment_anything` itself is already a dependency**, so zero conflict with your existing sidecar stack. torch constraint loose (`>=1.6`). [PyPI](https://pypi.org/project/cellpose/)
   - Coexistence with mobile_sam/SAM checkpoints: fine — same torch, disjoint code paths; your sidecar's `segment_anything` registry is literally what cellpose pulls in.
   - Sidecar size impact: modest vs existing torch install; checkpoint is downloaded-on-consent, so packaged-app delta ≈ pip deps only.

4. **MPS latency/memory.** No published per-click numbers for a 1024² crop. Relevant reports:
   - MPS works via `--use_gpu` / auto-detect on Apple Silicon in cellpose 4 ([installation docs](https://cellpose.readthedocs.io/en/latest/installation.html)).
   - Known MPS gap: sparse-tensor ops unsupported → `NotImplementedError ... 'SparseMPS' backend` in some paths, CPU fallback ([issue #1063](https://github.com/MouseLand/cellpose/issues/1063)). Verify against current torch.
   - image.sc benchmarking thread: Apple Silicon GPU gives substantial speedup over CPU but lags CUDA ([thread](https://forum.image.sc/t/benchmarking-cellpose-on-mac-metal-gpu/101106)).
   - Unverified estimate (flag): cpsam ViTL encoder at 1024² on MPS should be roughly comparable to or slower than micro-sam ViT-B (~700 ms click today) — expect **~0.7–2 s per full-image eval of a small crop**, plus cellpose flow-following post-processing which adds time proportional to mask count. Treat as hypothesis until benchmarked.

5. **Quality positioning.**
   - Cellpose-SAM paper claims "superhuman generalization", outperforming inter-human agreement across Cellpose benchmark suite including nuclei sets (MoNuSeg etc.), beating vanilla SAM and prior cellpose models zero-shot ([bioRxiv 2025.04.28.651001](https://www.biorxiv.org/content/10.1101/2025.04.28.651001v1)).
   - Independent comparison ("Revisiting foundation models for cell instance segmentation") evaluates Cellpose-SAM vs µSAM vs others — mixed results, µSAM remains competitive especially when fine-tuned ([arXiv 2603.17845](https://arxiv.org/html/2603.17845v1)); Nature Methods µSAM paper positions µSAM as covering both interactive *and* automatic ([link](https://www.nature.com/articles/s41592-024-02580-4)).
   - Net: cpsam strong for automatic whole-field nuclei; for *one-click single object*, micro-sam's interactive path is the differentiator and cpsam can't replicate it.

6. **PyInstaller feasibility.** No cellpose-4-specific freezing bugs surfaced (GitHub/image.sc searches). Deps are ordinary (torch, opencv-headless, scipy, imagecodecs) — same class of hidden-import care you already handle. Watch: `cellpose.models` lazy/model-download paths want a writable MODELS_DIR (you already manage userData/models + consent download, so compatible). GUI extras (`cellpose[gui]`) unnecessary — skip. No blocker identified, but untested here.

## Verdict
**(b) moderate work, with a licensing asterisk.**
- Architecturally compatible (same sidecar, same torch/MPS, same consent-download pattern; `segment_anything` dep shared).
- But it solves a different job than Smart Click: whole-field instance segmentation, no prompts. Adding it means a new "Segment All" surface (crop→eval all→commit many polygons), not a third checkpoint in the model library dropdown. Also note cellpose 4 refuses to run older cellpose models in some versions (#1176) — irrelevant to you since you'd ship cpsam only.
- Licensing red flag: cpsam weights' training data CC-BY-NC; commercial redistribution/use unclear. If app distribution may be commercial, get clarity from Stringer/Pachitariu lab before adding a Download Model button for cpsam — or gate it as user-supplied checkpoint import only (your existing custom-checkpoint path would reject it though: not SAM-shaped).
- Recommendation: skip for now; micro-sam covers point-prompt nuclei. Revisit if a batch "segment everything in view" feature is wanted — then cpsam_v2 is best-in-class for that and integration is moderate work.

## Sources
- Kept: cellpose API docs (eval signature — proves no prompts); cellpose models docs (cpsam/cpsam_v2/cpdino inventory); HF mouseland/cellpose-sam (1.23 GB weights); PyPI cellpose 4.2 (dependency list incl. segment_anything); image.sc licensing thread (CC-BY-NC issue); Cellpose-SAM bioRxiv paper (benchmarks, architecture); arXiv 2603.17845 (independent µSAM comparison); cellpose installation docs + issues #1063/#1152 (MPS support, sparse-op fallback); image.sc Metal benchmark thread.
- Dropped: keejkrej ONNX port (unofficial, not needed); deepwiki mirrors (secondary); PyInstaller generic issue pages (no cellpose relevance).

## Gaps
- Exact MPS latency for cpsam ViTL @1024² — must benchmark locally against your measured 700 ms micro-sam baseline.
- Definitive weight-license answer — image.sc thread unresolved; contact lab for written clarification if pursuing bundling.
- Whether cellpose's own "human-in-the-loop" GUI retrain loop could substitute for prompting (it's retraining, not inference-time prompting — almost certainly wrong fit, unverified).

## Acceptance

```acceptance-report
{
  "criteriaSatisfied": [
    {
      "id": "criterion-1",
      "status": "satisfied",
      "evidence": "Six concrete findings with source URLs: no prompt API (eval signature), CC-BY-NC weights flag, 1.23GB cpsam + dep list incl. segment_anything, MPS caveats, benchmark positioning vs micro-sam, PyInstaller assessment; verdict (b) moderate work with licensing asterisk."
    }
  ],
  "changedFiles": ["research.md"],
  "testsAddedOrUpdated": [],
  "commandsRun": [
    {
      "command": "web_search x3 + fetch attempts",
      "result": "passed",
      "summary": "API docs, HF repo sizes, PyPI deps, licensing thread, benchmarks located"
    }
  ],
  "validationOutput": [
    "Research-only task; findings sourced inline"
  ],
  "residualRisks": [
    "MPS latency number for cpsam unverified — needs local benchmark",
    "Weights license ambiguity unresolved upstream"
  ],
  "noStagedFiles": true,
  "diffSummary": "Added research.md evaluating Cellpose-SAM backend",
  "reviewFindings": ["no blockers"],
  "manualNotes": "Verdict: (b) moderate work; recommend skipping while micro-sam covers point prompts; resolve weight licensing before any bundled download flow."
}
```
