#!/bin/bash
# Toggle .js <-> .ts import suffixes in src/ for node --experimental-strip-types (local/CI).
set -euo pipefail
dir="$(cd "$(dirname "$0")/../src" && pwd)"
if [ "${1:-}" = "ts" ]; then
  find "$dir" -name '*.ts' -exec sed -i 's/from "\([^"]*\)\.js"/from "\1.ts"/g' {} \;
elif [ "${1:-}" = "js" ]; then
  find "$dir" -name '*.ts' -exec sed -i 's/from "\([^"]*\)\.ts"/from "\1.js"/g' {} \;
else
  echo "usage: strip-imports.sh ts|js" >&2
  exit 1
fi