#!/usr/bin/env bash
set -euo pipefail
project_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
rm -rf "$project_root/dist"
mkdir -p "$project_root/dist/server" "$project_root/dist/.openai"
node "$project_root/scripts/build-browser-shell.mjs"
node "$project_root/scripts/build-worker.mjs" "$project_root/public" "$project_root/dist/server/index.js"
if [[ -f "$project_root/.openai/hosting.json" ]]; then
  cp "$project_root/.openai/hosting.json" "$project_root/dist/.openai/hosting.json"
else
  cp "$project_root/.openai/hosting.json.example" "$project_root/dist/.openai/hosting.json"
fi
