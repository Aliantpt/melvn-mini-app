#!/usr/bin/env bash
# Run from the repository root before serving public/ locally or on Pages.
set -euo pipefail
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
curl --fail --silent --show-error --location --retry 3 \
  https://registry.npmjs.org/@suemor/libav-hevc/-/libav-hevc-0.2.0.tgz -o "$archive"
echo "a13aa07a5b3719f10621c13b80022dec8e34c26e24d799d0d5b1441998ed799a  $archive" | sha256sum --check -
dest=public/telemetry/vendor/hevc
mkdir -p "$dest"
tar -xzf "$archive" -C "$dest" --strip-components=2 \
  package/dist/libav-6.10.9.0-decoder-hevc.{mjs,wasm.mjs,wasm.wasm}
tar -xzf "$archive" -C "$dest" --strip-components=1 \
  package/LICENSE.md package/THIRD-PARTY-LICENSES.txt

# AVC software fallback is loaded by the browser only if native decoding fails.
version=6.0.0-nightly.29.f420ff.ffmpeg.6.1.1
curl --fail --silent --show-error --location --retry 3 \
  "https://registry.npmjs.org/@uwx/libav.js-all/-/libav.js-all-$version.tgz" -o "$archive"
echo "bd7bc2733de1b25330422740c6ff237bf2c79237dfaaea318d8b7f392e86c144  $archive" | sha256sum --check -
dest=public/telemetry/vendor/avc
mkdir -p "$dest"
tar -xzf "$archive" -C "$dest" --strip-components=2 \
  package/dist/libav-all.mjs "package/dist/libav-$version-all.wasm."{mjs,wasm}
# Declare the worker URL explicitly. This ESM build otherwise tries Node's global.
sed -i '1i var _scriptDir = import.meta.url;' "$dest/libav-$version-all.wasm.mjs"

# Serve as .bin so the hosting provider does not decompress the payload
# before the client counts the bytes. Keep raw WASM for older browsers.
for codec in avc hevc; do
  dir="public/telemetry/vendor/$codec"
  gzip -9cn "$dir"/*.wasm > "$dir/decoder.bin"
done
