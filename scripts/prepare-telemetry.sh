#!/usr/bin/env bash
# Run from the repository root before serving public/ locally or on Pages.
set -euo pipefail
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
curl --fail --silent --show-error --location --retry 3 \
  https://registry.npmjs.org/@ffmpeg/core/-/core-0.12.10.tgz -o "$archive"
echo "d00089ce82e1bdf637ddbe42e0c3d41a1ba8cf4c9e825e7fa4d0bb970e844bd4  $archive" | sha256sum --check -
tar -xzf "$archive" -C public/telemetry/vendor --strip-components=3 \
  package/dist/esm/ffmpeg-core.js package/dist/esm/ffmpeg-core.wasm
