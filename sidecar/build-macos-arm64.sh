#!/bin/zsh
set -euo pipefail

SCRIPT_DIR=${0:A:h}
PROJECT_DIR=${SCRIPT_DIR:h}
VENV_DIR="${SCRIPT_DIR}/.venv"
PYTHON_VERSION=$(tr -d '[:space:]' < "${SCRIPT_DIR}/.python-version")

if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
  print -u2 "The v1 smart-segmentation sidecar must be built on macOS arm64."
  exit 1
fi

python_matches_pin() {
  [[ -x "$1" ]] &&
    [[ "$("$1" -c 'import platform; print(platform.python_version())')" == "${PYTHON_VERSION}" ]]
}

if ! python_matches_pin "${VENV_DIR}/bin/python"; then
  if [[ -n "${PYTHON_BIN:-}" ]]; then
    if ! python_matches_pin "${PYTHON_BIN}"; then
      print -u2 "PYTHON_BIN must point to CPython ${PYTHON_VERSION}."
      exit 1
    fi
    "${PYTHON_BIN}" -m venv --clear "${VENV_DIR}"
  elif command -v uv >/dev/null 2>&1; then
    uv venv \
      --clear \
      --managed-python \
      --python "${PYTHON_VERSION}" \
      --seed \
      "${VENV_DIR}"
  else
    print -u2 \
      "CPython ${PYTHON_VERSION} is required. Install uv or set PYTHON_BIN to a matching interpreter."
    exit 1
  fi
fi

if command -v uv >/dev/null 2>&1; then
  uv pip install \
    --python "${VENV_DIR}/bin/python" \
    -r "${SCRIPT_DIR}/requirements-macos-arm64.txt" \
    -r "${SCRIPT_DIR}/requirements-open-slide-macos-arm64.txt"
  uv pip install \
    --python "${VENV_DIR}/bin/python" \
    --no-deps \
    -r "${SCRIPT_DIR}/requirements-microsam-runtime-macos-arm64.txt"
else
  "${VENV_DIR}/bin/python" -m pip install --upgrade pip
  "${VENV_DIR}/bin/python" -m pip install \
    -r "${SCRIPT_DIR}/requirements-macos-arm64.txt" \
    -r "${SCRIPT_DIR}/requirements-open-slide-macos-arm64.txt"
  "${VENV_DIR}/bin/python" -m pip install \
    --no-deps \
    -r "${SCRIPT_DIR}/requirements-microsam-runtime-macos-arm64.txt"
fi

# PyInstaller can bundle native extensions that the host cannot load. Catch
# SciPy/skimage binary incompatibilities before producing a broken sidecar.
"${VENV_DIR}/bin/python" -c \
  'import scipy.sparse.linalg; import skimage.measure; print("Native segmentation imports OK")'

cd "${PROJECT_DIR}"
"${VENV_DIR}/bin/pyinstaller" \
  --noconfirm \
  --clean \
  --distpath "${SCRIPT_DIR}/dist" \
  --workpath "${SCRIPT_DIR}/build" \
  "${SCRIPT_DIR}/smart-segmentation.spec"
"${VENV_DIR}/bin/pyinstaller" \
  --noconfirm \
  --clean \
  --distpath "${SCRIPT_DIR}/dist" \
  --workpath "${SCRIPT_DIR}/build" \
  "${SCRIPT_DIR}/open-slide.spec"
