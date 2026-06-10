# -*- mode: python ; coding: utf-8 -*-

from pathlib import Path
from PyInstaller.utils.hooks import collect_all

sidecar_dir = Path(SPEC).resolve().parent
project_dir = sidecar_dir.parent

datas, binaries, hiddenimports = collect_all("openslide")
bin_datas, bin_binaries, bin_hiddenimports = collect_all("openslide_bin")

analysis = Analysis(
    [str(sidecar_dir / "open_slide_sidecar.py")],
    pathex=[str(project_dir)],
    binaries=binaries + bin_binaries,
    datas=datas + bin_datas,
    hiddenimports=hiddenimports + bin_hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["tkinter"],
    noarchive=False,
)

pyz = PYZ(analysis.pure)

exe = EXE(
    pyz,
    analysis.scripts,
    [],
    exclude_binaries=True,
    name="open-slide",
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
    name="open-slide",
)
