#!/usr/bin/env python3
"""Length-prefixed smart-segmentation worker for the Electron main process."""

from __future__ import annotations

import argparse
import contextlib
import gc
import json
import os
import pickle
import struct
import sys
import tempfile
import time
import warnings
from pathlib import Path
from typing import Any, BinaryIO


MAX_HEADER_BYTES = 1024 * 1024
MAX_PAYLOAD_BYTES = 64 * 1024 * 1024
SIDECAR_PROTOCOL_VERSION = 3
# vit_t (MobileSAM TinyViT) needs the external mobile_sam package; the ViT
# B/L/H registries come from Meta's segment_anything.
SUPPORTED_MODEL_TYPES = {"vit_b", "vit_l", "vit_h", "vit_t"}

DTYPES = {
    "uint8": "<u1",
    "int8": "<i1",
    "uint16": "<u2",
    "int16": "<i2",
    "uint32": "<u4",
    "int32": "<i4",
    "float32": "<f4",
    "float64": "<f8",
}


def read_exact(stream: BinaryIO, size: int) -> bytes:
    chunks = bytearray()
    while len(chunks) < size:
        chunk = stream.read(size - len(chunks))
        if not chunk:
            raise EOFError
        chunks.extend(chunk)
    return bytes(chunks)


# Framed protocol writes go here. run_worker points this at a duplicated
# original-stdout fd; everything else in the process sees fd 1 redirected to
# stderr, so no third-party/C-level stdout chatter can ever desync the parser.
_protocol_out: BinaryIO = sys.stdout.buffer


def isolate_protocol_stdout() -> None:
    """Re-point fd 1 at stderr; reserve the real stdout for framed replies.

    redirect_stdout() around checkpoint loading only covers Python-level
    prints. A native lib or future dependency writing to fd 1 directly would
    silently corrupt the length-prefixed stream and manifest as garbled
    responses. Duplicating the descriptor first keeps the protocol channel
    alive while fd 1 becomes an alias of stderr for the rest of the process.
    Must not be installed for --inspect-model/--verify-model, whose plain
    stdout output Electron parses directly.
    """
    global _protocol_out
    sys.stdout.flush()
    sys.stderr.flush()
    protocol_fd = os.dup(1)
    os.dup2(2, 1)
    _protocol_out = os.fdopen(protocol_fd, "wb", buffering=0)


def write_message(message: dict[str, Any]) -> None:
    encoded = json.dumps(message, separators=(",", ":")).encode("utf-8")
    _protocol_out.write(struct.pack(">I", len(encoded)))
    _protocol_out.write(encoded)
    _protocol_out.flush()


def verify_model(path: Path, expected_xxh128: str) -> int:
    import xxhash

    digest = xxhash.xxh128()
    with path.open("rb") as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    actual = digest.hexdigest()
    if actual != expected_xxh128.lower():
        print(
            f"Model checksum mismatch: expected {expected_xxh128}, got {actual}",
            file=sys.stderr,
        )
        return 2
    return 0


def load_checkpoint_state(
    torch: Any,
    model_path: Path,
    allow_unsafe_pickle: bool = False,
) -> dict[str, Any]:
    try:
        state = torch.load(
            model_path,
            map_location="cpu",
            weights_only=True,
        )
    except Exception as safe_load_error:
        if not allow_unsafe_pickle:
            raise RuntimeError(
                "Checkpoint could not be loaded safely with "
                f"weights_only=True: {safe_load_error}"
            ) from safe_load_error

        class CheckpointUnpickler(pickle.Unpickler):
            def find_class(self, module: str, name: str) -> Any:
                try:
                    return super().find_class(module, name)
                except (AttributeError, ModuleNotFoundError) as error:
                    warnings.warn(
                        f"Skipping unavailable checkpoint class "
                        f"{module}:{name}: {error}"
                    )
                    return None

        original_unpickler = pickle.Unpickler
        try:
            pickle.Unpickler = CheckpointUnpickler
            state = torch.load(
                model_path,
                map_location="cpu",
                pickle_module=pickle,
                weights_only=False,
            )
        finally:
            pickle.Unpickler = original_unpickler
    if not isinstance(state, dict):
        raise RuntimeError("The checkpoint is not a state dictionary")
    return state


def extract_model_state(state: dict[str, Any]) -> dict[str, Any]:
    model_state = state.get("model_state", state)
    if not isinstance(model_state, dict):
        raise RuntimeError("The SAM checkpoint has no model state")
    prefix = "sam."
    return {
        key[len(prefix):] if key.startswith(prefix) else key: value
        for key, value in model_state.items()
    }


def load_checkpoint(
    torch: Any,
    model_path: Path,
    allow_unsafe_pickle: bool = False,
) -> dict[str, Any]:
    state = load_checkpoint_state(
        torch,
        model_path,
        allow_unsafe_pickle=allow_unsafe_pickle,
    )
    return extract_model_state(state)


def load_decoder_checkpoint(torch: Any, decoder_path: Path) -> dict[str, Any]:
    # Decoder checkpoints are always loaded through the safe weights-only path,
    # including checksum-pinned built-ins. A combined custom checkpoint stores
    # the decoder under decoder_state; the official decoder-only files are the
    # state dictionary directly.
    state = load_checkpoint_state(torch, decoder_path)
    decoder_state = state.get("decoder_state", state)
    if not isinstance(decoder_state, dict) or not decoder_state:
        raise RuntimeError("The checkpoint has no micro-sam decoder state")
    return decoder_state


def infer_model_type(state: dict[str, Any]) -> str:
    # MobileSAM's TinyViT encoder nests its stages under
    # image_encoder.layers.<N>.blocks and uses a sequential patch embed;
    # SAM ViT-B/L/H use a flat image_encoder.blocks.<N> list with a proj conv.
    shared_required = {
        "prompt_encoder.pe_layer.positional_encoding_gaussian_matrix",
        "mask_decoder.iou_prediction_head.layers.2.weight",
    }
    tiny_required = shared_required | {
        "image_encoder.patch_embed.seq.0.c.weight",
        "image_encoder.layers.3.blocks.0.attn.qkv.weight",
        "image_encoder.neck.0.weight",
    }
    if tiny_required.issubset(state):
        return "vit_t"
    block_indices = {
        int(parts[2])
        for key in state
        if (parts := key.split("."))
        and len(parts) > 3
        and parts[0] == "image_encoder"
        and parts[1] == "blocks"
        and parts[2].isdigit()
    }
    block_count = max(block_indices, default=-1) + 1
    model_type = {12: "vit_b", 24: "vit_l", 32: "vit_h"}.get(block_count)
    required = shared_required | {
        "image_encoder.patch_embed.proj.weight",
    }
    if model_type is None or not required.issubset(state):
        raise RuntimeError(
            "Unsupported checkpoint. Expected a SAM, MobileSAM, or "
            "micro-sam ViT-B, ViT-L, ViT-H, or ViT-T model."
        )
    return model_type


def inspect_model(path: Path) -> int:
    import torch

    state = load_checkpoint_state(torch, path)
    model_type = infer_model_type(extract_model_state(state))
    print(
        json.dumps(
            {
                "modelType": model_type,
                "hasDecoder": isinstance(state.get("decoder_state"), dict),
            }
        )
    )
    return 0


class PredictorRuntime:
    def __init__(
        self,
        model_path: Path,
        decoder_path: Path | None,
        model_type: str,
        model_name: str,
        allow_unsafe_pickle: bool,
    ) -> None:
        if model_type not in SUPPORTED_MODEL_TYPES:
            raise ValueError(f"Unsupported SAM model type: {model_type}")
        self.model_path = model_path
        self.decoder_path = decoder_path
        self.model_type = model_type
        self.model_name = model_name
        self.allow_unsafe_pickle = allow_unsafe_pickle
        self.predictor: Any = None
        self.automatic_segmenter: Any = None
        self.automatic_method = "amg"
        self.device = "cpu"
        self._torch: Any = None
        self._load_best_device()

    def _load(self, device: str) -> None:
        import torch

        # torch-em imports matplotlib even though inference does not plot.
        # Keep its config/cache out of a potentially read-only app directory.
        os.environ.setdefault(
            "MPLCONFIGDIR",
            str(Path(tempfile.gettempdir()) / "wsi-viewer-matplotlib"),
        )
        if self.model_type == "vit_t":
            from mobile_sam import SamPredictor, sam_model_registry
        else:
            from segment_anything import SamPredictor, sam_model_registry
        from micro_sam.instance_segmentation import (
            AutomaticMaskGenerator,
            InstanceSegmentationWithDecoder,
            get_decoder,
        )

        started = time.perf_counter()
        state = load_checkpoint(
            torch,
            self.model_path,
            allow_unsafe_pickle=self.allow_unsafe_pickle,
        )
        detected_type = infer_model_type(state)
        if detected_type != self.model_type:
            raise RuntimeError(
                f"Checkpoint is {detected_type}, not configured {self.model_type}"
            )
        model = sam_model_registry[self.model_type]()
        model.load_state_dict(state)
        # Drop the CPU checkpoint copy before moving weights onto the device so
        # we don't transiently hold two full sets of model weights (the freshly
        # constructed model + the loaded state dict) during model.to().
        del state
        gc.collect()
        model.to(device=device)
        model.eval()
        self.predictor = SamPredictor(model)
        # Nucleus drags are automatic instance segmentation, not a box-prompt
        # task. Microscopy presets ship a matching decoder, so use micro-sam's
        # decoder + watershed AIS pipeline. Unlike APG, AIS produces one label
        # image directly instead of accumulating a full 1024-squared SAM mask
        # for every candidate nucleus. This is both the micro-sam default for
        # decoder-backed models and avoids MPS's INT_MAX tensor limit in dense
        # fields. Encoder-only custom/generic SAM checkpoints retain the
        # official AMG fallback.
        if self.decoder_path is not None:
            decoder_state = load_decoder_checkpoint(torch, self.decoder_path)
            decoder = get_decoder(
                image_encoder=model.image_encoder,
                decoder_state=decoder_state,
                device=device,
            )
            del decoder_state
            gc.collect()
            self.automatic_segmenter = InstanceSegmentationWithDecoder(
                self.predictor,
                decoder,
            )
            self.automatic_method = "ais"
        else:
            self.automatic_segmenter = AutomaticMaskGenerator(self.predictor)
            self.automatic_method = "amg"
        self.device = device
        self._torch = torch
        self.model_load_ms = (time.perf_counter() - started) * 1000

    def _load_best_device(self) -> None:
        import torch

        preferred = (
            "mps"
            if torch.backends.mps.is_built() and torch.backends.mps.is_available()
            else "cpu"
        )
        try:
            with contextlib.redirect_stdout(sys.stderr):
                self._load(preferred)
        except Exception as error:
            if preferred != "mps":
                raise
            print(
                f"MPS model initialization failed; falling back to CPU: {error}",
                file=sys.stderr,
            )
            with contextlib.redirect_stdout(sys.stderr):
                self._load("cpu")

    def _fallback_to_cpu(self) -> None:
        if self.device == "cpu":
            return
        self.predictor = None
        self.automatic_segmenter = None
        gc.collect()
        if self._torch is not None and hasattr(self._torch, "mps"):
            self._torch.mps.empty_cache()
        with contextlib.redirect_stdout(sys.stderr):
            self._load("cpu")

    def segment(self, header: dict[str, Any], payload: bytes) -> dict[str, Any]:
        try:
            return self._segment_once(header, payload)
        except RuntimeError as error:
            if self.device != "mps":
                raise
            # Torch OOMs surface as bare RuntimeError and cannot be
            # reliably distinguished from non-GPU bugs, so any RuntimeError
            # retries on CPU — but the fallback is permanent for the
            # session, so log it loudly enough to diagnose a healthy-MPS
            # false downgrade.
            print(
                f"MPS inference failed; retrying on CPU: {error}",
                file=sys.stderr,
            )
            self._fallback_to_cpu()
            print(
                "Smart-segmentation sidecar downgraded to CPU for the "
                "rest of this session",
                file=sys.stderr,
            )
            return self._segment_once(header, payload)

    def release_working_memory(self) -> None:
        # The SAM ViT-{B/L/T} image encoder's peak gets parked in the torch caching
        # allocator after set_image and never returned to the OS, pinning the
        # sidecar's RSS at the first-inference peak for the life of the process.
        # Interactive clicks are seconds apart and each recomputes the embedding
        # from a fresh crop, so their default policy releases after every
        # request. Batch callers retain the pool between fields and send one
        # explicit release at the end. That keeps batch throughput warm without
        # leaving the sidecar at its first-inference peak while idle.
        if self.predictor is not None:
            with contextlib.suppress(Exception):
                self.predictor.reset_image()
        if self.automatic_segmenter is not None:
            with contextlib.suppress(Exception):
                self.automatic_segmenter.clear_state()
        gc.collect()
        if (
            self.device == "mps"
            and self._torch is not None
            and hasattr(self._torch, "mps")
        ):
            with contextlib.suppress(Exception):
                self._torch.mps.empty_cache()

    def _contour_polygon(
        self,
        component: "np.ndarray[Any, Any]",
        tolerance: float,
        scale_x: float,
        scale_y: float,
        offset_x: int = 0,
        offset_y: int = 0,
    ) -> list[list[float]] | None:
        import numpy as np
        from skimage.measure import approximate_polygon, find_contours

        # regionprops returns a tight component crop. Pad it so contours remain
        # closed even though the object necessarily touches that crop's edges.
        padded = np.pad(component.astype(np.uint8), 1)
        contours = find_contours(padded, 0.5)
        if not contours:
            return None
        contour = max(contours, key=len)
        contour -= 1
        contour = approximate_polygon(contour, tolerance=tolerance)
        if len(contour) > 1 and np.allclose(contour[0], contour[-1]):
            contour = contour[:-1]
        if len(contour) < 3:
            return None
        return [
            [
                float((column + offset_x) * scale_x),
                float((row + offset_y) * scale_y),
            ]
            for row, column in contour
        ]

    def _segment_automatic(
        self,
        header: dict[str, Any],
        rgb: "np.ndarray[Any, Any]",
        prompt_box: "np.ndarray[Any, Any]",
        width: int,
        height: int,
        total_started: float,
        normalize_ms: float,
        embedding_ms: float,
    ) -> dict[str, Any]:
        import numpy as np
        from skimage.measure import regionprops

        min_area = 25
        margin = 2
        x0, y0, x1, y1 = (float(value) for value in prompt_box)
        x0, x1 = sorted((max(0.0, x0), min(float(width - 1), x1)))
        y0, y1 = sorted((max(0.0, y0), min(float(height - 1), y1)))
        image_embeddings = {
            "features": self.predictor.features,
            "input_size": self.predictor.input_size,
            "original_size": self.predictor.original_size,
        }

        inference_started = time.perf_counter()
        with self._torch.inference_mode():
            self.automatic_segmenter.initialize(
                image=rgb,
                image_embeddings=image_embeddings,
                verbose=False,
            )
            if self.automatic_method == "ais":
                segmentation = self.automatic_segmenter.generate(
                    min_size=min_area,
                    center_distance_threshold=0.5,
                    boundary_distance_threshold=0.5,
                    foreground_threshold=0.5,
                    output_mode="instance_segmentation",
                )
            else:
                # These are micro-sam's microscopy-tuned AMG thresholds. AMG
                # remains the compatible fallback for encoder-only checkpoints.
                pred_iou = {
                    "vit_t": 0.6,
                    "vit_b": 0.65,
                    "vit_l": 0.65,
                    "vit_h": 0.65,
                }[self.model_type]
                stability = {
                    "vit_t": 0.65,
                    "vit_b": 0.7,
                    "vit_l": 0.73,
                    "vit_h": 0.7,
                }[self.model_type]
                segmentation = self.automatic_segmenter.generate(
                    pred_iou_thresh=pred_iou,
                    stability_score_thresh=stability,
                    # A non-zero value pulls in OpenCV solely to remove tiny
                    # islands/holes. The sidecar applies its own bounded area
                    # and exterior-contour filtering below, so avoid that
                    # redundant heavyweight dependency.
                    min_mask_region_area=0,
                    output_mode="instance_segmentation",
                    with_background=True,
                )
        inference_ms = (time.perf_counter() - inference_started) * 1000

        postprocess_started = time.perf_counter()
        scale_x = float(header["sourceScaleX"])
        scale_y = float(header["sourceScaleY"])
        max_area = width * height * 0.25
        polygons: list[dict[str, Any]] = []
        edge_touched = False
        segmentation = np.asarray(segmentation)
        if segmentation.shape != (height, width):
            raise RuntimeError(
                "Automatic segmentation returned an unexpected label shape: "
                f"{segmentation.shape}"
            )
        for region in regionprops(segmentation):
            area = int(region.area)
            if area < min_area or area > max_area:
                continue
            center_y, center_x = region.centroid
            if not (
                np.isfinite(center_x)
                and np.isfinite(center_y)
                and x0 <= center_x <= x1
                and y0 <= center_y <= y1
            ):
                continue
            min_y, min_x, max_y, max_x = region.bbox
            if (
                min_y < margin
                or min_x < margin
                or max_y > height - margin
                or max_x > width - margin
            ):
                # Retry if any selected nucleus is truncated, even if other
                # complete nuclei survived, so we never commit a partial box.
                edge_touched = True
                continue
            polygon = self._contour_polygon(
                region.image,
                tolerance=1.0,
                scale_x=scale_x,
                scale_y=scale_y,
                offset_x=min_x,
                offset_y=min_y,
            )
            if polygon is None:
                continue
            # AIS has no per-instance SAM IoU prediction because it derives
            # labels directly from the decoder maps. AMG also loses its scores
            # when requested as a compact label image. The score is provenance
            # only; selection and ownership do not depend on it.
            polygons.append({"polygon": polygon, "score": 1.0})

        postprocess_ms = (time.perf_counter() - postprocess_started) * 1000
        return {
            "type": "result",
            "polygons": polygons,
            "model": self.model_name,
            "device": self.device,
            "automaticMethod": self.automatic_method,
            "needsLargerCrop": edge_touched,
            "timings": {
                "normalizeMs": normalize_ms,
                "embeddingMs": embedding_ms,
                "inferenceMs": inference_ms,
                "postprocessMs": postprocess_ms,
                "totalMs": (time.perf_counter() - total_started) * 1000,
            },
        }

    def _segment_once(
        self,
        header: dict[str, Any],
        payload: bytes,
    ) -> dict[str, Any]:
        import numpy as np
        from scipy import ndimage
        from skimage.measure import approximate_polygon, find_contours

        total_started = time.perf_counter()
        dtype_name = str(header["dtype"])
        dtype = DTYPES.get(dtype_name)
        if dtype is None:
            raise ValueError(f"Unsupported pixel dtype: {dtype_name}")
        width = int(header["width"])
        height = int(header["height"])
        expected = width * height * np.dtype(dtype).itemsize
        if len(payload) != expected:
            raise ValueError(
                f"Pixel payload has {len(payload)} bytes; expected {expected}"
            )

        normalize_started = time.perf_counter()
        image = np.frombuffer(payload, dtype=np.dtype(dtype)).reshape(height, width)
        values = image.astype(np.float32, copy=False)
        finite = np.isfinite(values)
        if not finite.any():
            raise ValueError("The selected crop contains no finite pixels")
        samples = values[finite]
        lower, upper = np.percentile(samples, (1.0, 99.5))
        if not np.isfinite(lower) or not np.isfinite(upper) or upper <= lower:
            lower = float(samples.min())
            upper = float(samples.max())
        if upper <= lower:
            raise ValueError("The selected crop has no intensity variation")
        normalized = np.nan_to_num(
            values,
            nan=lower,
            posinf=upper,
            neginf=lower,
        )
        normalized = np.clip((normalized - lower) / (upper - lower), 0, 1)
        normalized = (normalized * 255).astype(np.uint8)
        rgb = np.repeat(normalized[..., None], 3, axis=2)
        normalize_ms = (time.perf_counter() - normalize_started) * 1000

        embedding_started = time.perf_counter()
        with self._torch.inference_mode():
            self.predictor.set_image(rgb)
        embedding_ms = (time.perf_counter() - embedding_started) * 1000

        click_x = float(header["clickX"])
        click_y = float(header["clickY"])
        if not (0 <= click_x < width and 0 <= click_y < height):
            # Reject rather than clamp: a clamped click silently segments
            # whatever object sits at the crop border, producing a confidently
            # wrong polygon for coordinates the renderer should never send.
            raise ValueError(
                "Click coordinates lie outside the segmentation crop"
            )
        prompt_box = None
        if all(
            key in header
            for key in ("boxX0", "boxY0", "boxX1", "boxY1")
        ):
            prompt_box = np.asarray(
                [
                    float(header["boxX0"]),
                    float(header["boxY0"]),
                    float(header["boxX1"]),
                    float(header["boxY1"]),
                ],
                dtype=np.float32,
            )

        # A nucleus box means automatic instance segmentation inside the ROI.
        # Use micro-sam AIS when a matching decoder is available, with the
        # official AMG implementation as the encoder-only fallback.
        if header.get("mode") == "nucleus" and prompt_box is not None:
            return self._segment_automatic(
                header,
                rgb,
                prompt_box,
                width,
                height,
                total_started,
                normalize_ms,
                embedding_ms,
            )

        inference_started = time.perf_counter()
        with self._torch.inference_mode():
            masks, scores, _logits = self.predictor.predict(
                point_coords=np.asarray([[click_x, click_y]], dtype=np.float32),
                point_labels=np.asarray([1], dtype=np.int32),
                box=prompt_box,
                multimask_output=True,
            )
        inference_ms = (time.perf_counter() - inference_started) * 1000

        postprocess_started = time.perf_counter()
        px = min(width - 1, max(0, int(round(click_x))))
        py = min(height - 1, max(0, int(round(click_y))))
        containing = [
            index for index, mask in enumerate(masks) if bool(mask[py, px])
        ]
        if not containing:
            raise ValueError("The model did not find an object at the clicked point")
        best = max(containing, key=lambda index: float(scores[index]))
        mask = masks[best].astype(bool, copy=False)
        labels, _count = ndimage.label(
            mask,
            structure=np.ones((3, 3), dtype=np.uint8),
        )
        component_id = int(labels[py, px])
        if component_id == 0:
            raise ValueError("The clicked object could not be isolated")
        component = labels == component_id
        area = int(component.sum())
        if area < 16:
            raise ValueError("The clicked object is too small to produce an outline")
        margin = 2
        touches_edge = bool(
            component[:margin, :].any()
            or component[-margin:, :].any()
            or component[:, :margin].any()
            or component[:, -margin:].any()
        )
        if touches_edge:
            postprocess_ms = (time.perf_counter() - postprocess_started) * 1000
            return {
                "type": "result",
                "polygon": [],
                "score": float(scores[best]),
                "model": self.model_name,
                "device": self.device,
                "needsLargerCrop": True,
                "timings": {
                    "normalizeMs": normalize_ms,
                    "embeddingMs": embedding_ms,
                    "inferenceMs": inference_ms,
                    "postprocessMs": postprocess_ms,
                    "totalMs": (time.perf_counter() - total_started) * 1000,
                },
            }
        if area > width * height * 0.85:
            raise ValueError("The predicted object occupies almost the entire crop")

        contours = find_contours(component.astype(np.uint8), 0.5)
        if not contours:
            raise ValueError("The predicted mask has no exterior contour")
        contour = max(contours, key=len)
        tolerance = 1.0 if header["mode"] == "nucleus" else 2.0
        contour = approximate_polygon(contour, tolerance=tolerance)
        if len(contour) > 1 and np.allclose(contour[0], contour[-1]):
            contour = contour[:-1]
        if len(contour) < 3:
            raise ValueError("The predicted contour is too small to edit")
        scale_x = float(header["sourceScaleX"])
        scale_y = float(header["sourceScaleY"])
        polygon = [
            [float(column * scale_x), float(row * scale_y)]
            for row, column in contour
        ]
        postprocess_ms = (time.perf_counter() - postprocess_started) * 1000
        return {
            "type": "result",
            "polygon": polygon,
            "score": float(scores[best]),
            "model": self.model_name,
            "device": self.device,
            "needsLargerCrop": False,
            "timings": {
                "normalizeMs": normalize_ms,
                "embeddingMs": embedding_ms,
                "inferenceMs": inference_ms,
                "postprocessMs": postprocess_ms,
                "totalMs": (time.perf_counter() - total_started) * 1000,
            },
        }


def run_worker(
    model_path: Path,
    decoder_path: Path | None,
    model_type: str,
    model_name: str,
    allow_unsafe_pickle: bool,
) -> int:
    isolate_protocol_stdout()
    runtime = PredictorRuntime(
        model_path,
        decoder_path,
        model_type,
        model_name,
        allow_unsafe_pickle,
    )
    write_message(
        {
            "type": "ready",
            "protocolVersion": SIDECAR_PROTOCOL_VERSION,
            "device": runtime.device,
            "model": runtime.model_name,
            "modelLoadMs": runtime.model_load_ms,
            "automaticMethod": runtime.automatic_method,
        }
    )
    while True:
        try:
            raw_length = read_exact(sys.stdin.buffer, 4)
        except EOFError:
            return 0
        # Header failures are fatal because the raw pixel payload follows the
        # JSON header without its own frame prefix. Once the header is invalid,
        # its payload length is unknown and the next frame cannot be recovered.
        try:
            header_length = struct.unpack(">I", raw_length)[0]
            if header_length <= 0 or header_length > MAX_HEADER_BYTES:
                raise ValueError("Invalid smart-segmentation header length")
            header = json.loads(
                read_exact(sys.stdin.buffer, header_length).decode("utf-8")
            )
            if not isinstance(header, dict):
                raise ValueError("Request header is not a JSON object")
        except Exception as error:
            print(f"Malformed request header: {error}", file=sys.stderr)
            write_message(
                {"type": "error", "message": f"Malformed request: {error}"}
            )
            return 1
        request_type = header.get("type")
        payload_length = int(header.get("payloadLength", 0))
        if request_type == "release-working-memory":
            if payload_length != 0:
                message = "Memory-release request must not contain a payload"
                print(message, file=sys.stderr)
                write_message({"type": "error", "message": message})
                return 1
            try:
                runtime.release_working_memory()
                write_message({"type": "working-memory-released"})
            except Exception as error:
                print(f"Memory release failed: {error}", file=sys.stderr)
                write_message({"type": "error", "message": str(error)})
            continue
        if request_type != "segment":
            message = "Unknown smart-segmentation request type"
            print(message, file=sys.stderr)
            write_message({"type": "error", "message": message})
            return 1
        if payload_length <= 0 or payload_length > MAX_PAYLOAD_BYTES:
            # Unlike a bad header, the announced pixel payload has NOT been
            # consumed, so frame alignment is unrecoverable. Fail cleanly and
            # let Electron's lazy restart handle reinitialization.
            message = "Invalid smart-segmentation payload length"
            print(message, file=sys.stderr)
            write_message({"type": "error", "message": message})
            return 1
        payload = read_exact(sys.stdin.buffer, payload_length)
        retain_working_memory = bool(header.get("retainWorkingMemory", False))
        try:
            result = runtime.segment(header, payload)
        except Exception as error:
            print(f"Segmentation request failed: {error}", file=sys.stderr)
            write_message({"type": "error", "message": str(error)})
        else:
            write_message(result)
        finally:
            # Flush the current result before reclaiming MPS memory. The worker
            # remains sequential, so a following request may enter stdin while
            # cleanup runs but cannot begin inference until cleanup completes.
            # Batch requests retain the allocator and release it explicitly
            # once after their final field.
            if not retain_working_memory:
                runtime.release_working_memory()


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", type=Path)
    parser.add_argument("--decoder", type=Path)
    parser.add_argument("--model-type", choices=sorted(SUPPORTED_MODEL_TYPES))
    parser.add_argument("--model-name")
    parser.add_argument("--allow-unsafe-checkpoint", action="store_true")
    parser.add_argument("--inspect-model", type=Path)
    parser.add_argument("--verify-model", type=Path)
    parser.add_argument("--expected-xxh128")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.verify_model:
        if not args.expected_xxh128:
            raise SystemExit("--expected-xxh128 is required with --verify-model")
        return verify_model(args.verify_model, args.expected_xxh128)
    if args.inspect_model:
        return inspect_model(args.inspect_model)
    if not args.model:
        raise SystemExit("--model is required")
    if not args.model_type:
        raise SystemExit("--model-type is required")
    if not args.model_name:
        raise SystemExit("--model-name is required")
    return run_worker(
        args.model,
        args.decoder,
        args.model_type,
        args.model_name,
        args.allow_unsafe_checkpoint,
    )


if __name__ == "__main__":
    # PyInstaller replaces this no-op-on-POSIX helper with a dispatcher for
    # multiprocessing resource-tracker and worker invocations. It must run
    # before argparse sees the helper process's -B/-S/-I/-c arguments.
    import multiprocessing

    multiprocessing.freeze_support()
    raise SystemExit(main())
