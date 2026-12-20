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
