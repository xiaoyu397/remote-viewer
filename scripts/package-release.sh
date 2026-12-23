#!/usr/bin/env bash
# Build on the publisher's machine and bundle frontend and npm runtime dependencies.
set -euo pipefail
cd "$(dirname "$0")/.."
output=$(realpath -m "${1:-release}")
mkdir -p "$output"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
bundle="$stage/remote-viewer"
mkdir -p "$bundle"

npm ci --no-audit --no-fund
npm run build
cp -R dist "$bundle/"
cp scripts/portable-launcher.mjs "$bundle/server.mjs"
cp server.mjs "$bundle/service.mjs"
cp html-preview.mjs file-browser.mjs download.mjs download_folder.py update.mjs gpu-server.mjs checkpoint.mjs transcode.mjs archive.mjs markdown-edit.mjs inspect_checkpoint.py inspect_archive.py \
  README.md package.json package-lock.json "$bundle/"
npm ci --prefix "$bundle" --omit=dev --ignore-scripts --no-audit --no-fund
git rev-parse HEAD > "$bundle/REVISION"

# Preserve notices for the client libraries embedded in the Vite bundles.
mkdir -p "$bundle/licenses"
(cd node_modules && find . -type f \( -iname 'license*' -o -iname 'notice*' -o -iname 'copying*' \) \
  -exec cp --parents -t "$bundle/licenses" '{}' +)

tar -C "$stage" -czf "$output/remote-viewer.tar.gz" remote-viewer
(cd "$output" && sha256sum remote-viewer.tar.gz > remote-viewer.tar.gz.sha256)

