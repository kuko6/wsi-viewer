# -*- mode: python ; coding: utf-8 -*-

from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files, collect_submodules, copy_metadata

sidecar_dir = Path(SPEC).resolve().parent
project_dir = sidecar_dir.parent

hiddenimports = (
    collect_submodules("segment_anything")
    + collect_submodules("mobile_sam")
    + collect_submodules("skimage")
    + [
        "micro_sam._vendored",
        "micro_sam.inference",
        "micro_sam.instance_segmentation",
        "micro_sam.util",
        "torch_em.model",
        "torch_em.model.unet",
        "torch_em.model.unetr",
        "torch_em.model.vit",
        "torch_em.util.segmentation",
    ]
)
datas = (
    collect_data_files("segment_anything")
    + copy_metadata("imageio")
    # Kornia uses torch.jit.script at import time and recursively compiles
    # helpers across its geometry modules. Keep executable modules in the fast
    # PYZ archive, but expose their source as data for TorchScript inspection.
    + collect_data_files("kornia", include_py_files=True)
)

analysis = Analysis(
    [str(sidecar_dir / "smart_segmentation_sidecar.py")],
    pathex=[str(project_dir)],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "notebook",
        "tkinter",
    ],
    noarchive=False,
)

pyz = PYZ(analysis.pure)

exe = EXE(
    pyz,
    analysis.scripts,
    [],
    exclude_binaries=True,
    name="smart-segmentation",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    target_arch="arm64",
)

collection = COLLECT(
    exe,
    analysis.binaries,
    analysis.datas,
    strip=False,
    upx=False,
    name="smart-segmentation",
)
