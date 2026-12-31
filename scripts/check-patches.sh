#!/bin/bash
# Cargo at most warns if a patched crate isn't used, for example because the
# lockfile has a different version. That would quietly test the wrong thing.
cd "$(dirname "$0")/.."
tree=$(cargo tree --target wasm32-unknown-unknown -p tinytypst-engine --prefix none 2>/dev/null)
for crate in hypher hayagriva moxcms ttf-parser wasmi crc32fast fancy-regex regex-syntax syntect; do
  found=$(grep -E "^$crate v" <<< "$tree" | sort -u)
  if [ -z "$found" ] || grep -qv "($PWD/" <<< "$(sed 's/ (\*)//' <<< "$found")"; then
    echo "error: $crate is not the patched version: ${found:-missing}"; exit 1
  fi
done
