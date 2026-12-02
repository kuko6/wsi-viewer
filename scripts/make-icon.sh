#!/bin/sh
# Renders resources/icon.svg (the app icon, macOS template: an 824 px rounded
# square on a 1024 px canvas) into resources/icon.png and resources/icon.icns,
# which electron-builder.json5 uses for the packaged app. Run after editing the
# SVG and commit all three files. Needs rsvg-convert (brew install librsvg);
# iconutil ships with macOS.
set -e
cd "$(dirname "$0")/.."
set_dir=$(mktemp -d)/icon.iconset
mkdir -p "$set_dir"
rsvg-convert -w 1024 -h 1024 resources/icon.svg -o resources/icon.png
for size in 16 32 128 256 512; do
  rsvg-convert -w "$size" -h "$size" resources/icon.svg -o "$set_dir/icon_${size}x${size}.png"
  rsvg-convert -w $((size * 2)) -h $((size * 2)) resources/icon.svg -o "$set_dir/icon_${size}x${size}@2x.png"
done
iconutil -c icns "$set_dir" -o resources/icon.icns
echo "Wrote resources/icon.png and resources/icon.icns"
