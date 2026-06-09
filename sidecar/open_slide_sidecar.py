#!/usr/bin/env python3
from __future__ import annotations

import json
import math
import struct
import sys
import uuid
from collections import OrderedDict
from typing import Any, BinaryIO

import openslide
from PIL import Image


TILE_SIZE = 256
CACHE_TILES = 128
slides: dict[str, openslide.OpenSlide] = {}
tile_cache: OrderedDict[tuple[str, int, int, int], tuple[bytes, bytes, bytes]] = OrderedDict()


def read_exact(stream: BinaryIO, size: int) -> bytes:
    chunks: list[bytes] = []
    remaining = size
    while remaining:
        chunk = stream.read(remaining)
        if not chunk:
            raise EOFError
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def write_response(result: Any = None, payload: bytes = b"", error: str | None = None) -> None:
    header = {
        "ok": error is None,
        "result": result,
        "error": error,
        "payloadLength": len(payload),
    }
    encoded = json.dumps(header, separators=(",", ":")).encode("utf-8")
    sys.stdout.buffer.write(struct.pack(">I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.write(payload)
    sys.stdout.buffer.flush()


def optional_float(properties: dict[str, str], key: str) -> float | None:
    try:
        value = float(properties[key])
        return value if math.isfinite(value) and value > 0 else None
    except (KeyError, TypeError, ValueError):
        return None


def open_slide(file_path: str) -> dict[str, Any]:
    slide = openslide.OpenSlide(file_path)
    handle_id = str(uuid.uuid4())
    slides[handle_id] = slide
    properties = dict(slide.properties)
    return {
        "handleId": handle_id,
        "levelDimensions": [list(value) for value in slide.level_dimensions],
        "levelDownsamples": list(slide.level_downsamples),
        "mppX": optional_float(properties, openslide.PROPERTY_NAME_MPP_X),
        "mppY": optional_float(properties, openslide.PROPERTY_NAME_MPP_Y),
        "vendor": properties.get(openslide.PROPERTY_NAME_VENDOR),
    }


def read_tile(message: dict[str, Any]) -> bytes:
    handle_id = str(message["handleId"])
    slide = slides.get(handle_id)
    if slide is None:
        raise ValueError("OpenSlide handle is stale or closed")
    virtual_level = int(message["level"])
    tile_x = int(message["x"])
    tile_y = int(message["y"])
    if virtual_level < 0 or tile_x < 0 or tile_y < 0:
        raise ValueError("Invalid OpenSlide tile coordinates")
    cache_key = (handle_id, virtual_level, tile_x, tile_y)
    cached = tile_cache.get(cache_key)
    if cached is not None:
        tile_cache.move_to_end(cache_key)
        return b"".join(cached)

    # Viv positions pyramid level N at exactly 2**N relative to level 0.
    # Scanner pyramids are not guaranteed to use binary downsamples, so expose
    # a virtual binary pyramid and resample each tile from OpenSlide's best
    # native level. Passing native levels through directly produces the severe
    # stretching and frame jumps seen when Viv switches zoom levels.
    virtual_downsample = 2**virtual_level
    base_width, base_height = slide.dimensions
    width = max(1, base_width // virtual_downsample)
    height = max(1, base_height // virtual_downsample)
    start_x = tile_x * TILE_SIZE
    start_y = tile_y * TILE_SIZE
    tile_width = max(0, min(TILE_SIZE, width - start_x))
    tile_height = max(0, min(TILE_SIZE, height - start_y))
    if tile_width == 0 or tile_height == 0:
        return b""

    native_level = slide.get_best_level_for_downsample(virtual_downsample)
    native_downsample = slide.level_downsamples[native_level]
    source_width = max(1, math.ceil(tile_width * virtual_downsample / native_downsample))
    source_height = max(1, math.ceil(tile_height * virtual_downsample / native_downsample))
    location = (start_x * virtual_downsample, start_y * virtual_downsample)
    rgba = slide.read_region(location, native_level, (source_width, source_height))
    background = Image.new("RGBA", rgba.size, "white")
    background.alpha_composite(rgba)
    rgb = background.convert("RGB")
    if rgb.size != (tile_width, tile_height):
        rgb = rgb.resize((tile_width, tile_height), Image.Resampling.BILINEAR)
    channels = tuple(rgb.getchannel(index).tobytes() for index in range(3))
    tile_cache[cache_key] = channels
    tile_cache.move_to_end(cache_key)
    while len(tile_cache) > CACHE_TILES:
        tile_cache.popitem(last=False)
    return b"".join(channels)


def handle(message: dict[str, Any]) -> tuple[Any, bytes]:
    request_type = message.get("type")
    if request_type == "open":
        return open_slide(str(message["path"])), b""
    if request_type == "close":
        handle_id = str(message["handleId"])
        slide = slides.pop(handle_id, None)
        if slide is not None:
            slide.close()
        for key in [key for key in tile_cache if key[0] == handle_id]:
            del tile_cache[key]
        return None, b""
    if request_type == "tile":
        return None, read_tile(message)
    raise ValueError(f"Unsupported request type: {request_type}")


def main() -> int:
    while True:
        try:
            prefix = sys.stdin.buffer.read(4)
            if not prefix:
                return 0
            if len(prefix) != 4:
                raise EOFError
            length = struct.unpack(">I", prefix)[0]
            if length <= 0 or length > 1024 * 1024:
                raise ValueError("Invalid request frame")
            message = json.loads(read_exact(sys.stdin.buffer, length))
            result, payload = handle(message)
            write_response(result=result, payload=payload)
        except EOFError:
            return 0
        except Exception as error:
            write_response(error=str(error))


if __name__ == "__main__":
    raise SystemExit(main())
