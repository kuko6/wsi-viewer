# -*- mode: python ; coding: utf-8 -*-

from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

sidecar_dir = Path(SPEC).resolve().parent
project_dir = sidecar_dir.parent

hiddenimports = (
    collect_submodules("segment_anything")
    + collect_submodules("skimage")
)
datas = collect_data_files("segment_anything")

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
        "matplotlib",
        "notebook",
        "pandas",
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
