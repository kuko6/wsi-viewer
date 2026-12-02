# Third-party notices

WSI Viewer contains the work of others, under these licences. The licences of
the JavaScript libraries bundled into the app (Viv, deck.gl, luma.gl, React,
geotiff.js and others) are in the packaged app's `Contents/Resources/licenses/`
(`renderer.md`, `main.md`), written at build time.

## Electron

Copyright (c) Electron contributors, copyright (c) 2013-2020 GitHub Inc.
Licensed under the [MIT License](https://github.com/electron/electron/blob/main/LICENSE).
It contains Chromium and Node.js; their licences come with each
[Electron release](https://github.com/electron/electron/releases).

## OpenSlide (open-slide sidecar)

The `open-slide` helper in `Contents/Resources/open-slide/` reads Aperio,
Hamamatsu, MIRAX, Leica, Ventana and other slide formats with
[OpenSlide](https://openslide.org/), through
[openslide-python](https://github.com/openslide/openslide-python) and the
prebuilt library from [openslide-bin](https://github.com/openslide/openslide-bin).
OpenSlide is licensed under the
[GNU Lesser General Public License, version 2.1](https://github.com/openslide/openslide/blob/main/COPYING.LESSER).
It is dynamically linked (`libopenslide.1.dylib`) and can be replaced with
another build of the same version. Its source code is available from
<https://github.com/openslide/openslide> and
<https://github.com/openslide/openslide-bin>. The licences of the libraries
openslide-bin bundles (GLib, cairo, libtiff, libpng, OpenJPEG, libjpeg-turbo,
libxml2, SQLite, zlib and others) are in
`open-slide/_internal/openslide_bin-*.dist-info/licenses/`.

## Python runtime (both sidecars)

The `open-slide` and `smart-segmentation` helpers are frozen with
[PyInstaller](https://pyinstaller.org/) (GPL 2.0 with the bootloader
exception, which allows distributing frozen programs) and contain CPython
([PSF License](https://docs.python.org/3/license.html)) and NumPy (BSD-3-Clause).

## Smart segmentation (smart-segmentation sidecar)

The `smart-segmentation` helper in `Contents/Resources/smart-segmentation/`
contains:

- [micro-sam](https://github.com/computational-cell-analytics/micro-sam),
  [torch-em](https://github.com/constantinpape/torch-em) and
  [python-elf](https://github.com/constantinpape/elf): MIT.
- [Segment Anything](https://github.com/facebookresearch/segment-anything) and
  [MobileSAM](https://github.com/ChaoningZhang/MobileSAM): Apache License 2.0.
- [PyTorch](https://github.com/pytorch/pytorch) and torchvision: BSD-3-Clause.
- [timm](https://github.com/huggingface/pytorch-image-models) and
  [Kornia](https://github.com/kornia/kornia): Apache License 2.0.
- SciPy, scikit-image, scikit-learn, pandas: BSD-3-Clause; imageio,
  xxhash: BSD-2-Clause; zarr: MIT; Pillow: MIT-CMU; Matplotlib: the
  [Matplotlib License](https://matplotlib.org/stable/project/license.html).

Each package's own licence file is kept next to it in the helper's
`_internal/` folder.

## Segmentation models (downloaded, not included)

No model weights ship with the app. On first use of Smart segmentation the
app asks before downloading the chosen model from bioimage.io (or, for SAM
ViT-H, from Meta). These are:

- `vit_t_lm`, `vit_b_lm`, `vit_l_lm` (SAM LM Generalist, published on
  bioimage.io as faithful-chicken, diplomatic-bug and idealistic-rat) by
  Anwai Archit and Constantin Pape, University of Göttingen, from micro-sam,
  under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Please cite
  Archit et al., *Segment Anything for Microscopy*,
  [doi:10.1101/2023.08.21.554208](https://doi.org/10.1101/2023.08.21.554208).
- SAM ViT-H by Meta AI, under the Apache License 2.0.
