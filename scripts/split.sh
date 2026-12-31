#!/bin/bash
# Usage: split.sh <engine> <output dir>
# Moves functions that common documents don't need into deferred.wasm. What
# those are is determined by compiling the documents in bench/profile.
set -euo pipefail
cd "$(dirname "$0")/.."
features="--enable-bulk-memory --enable-sign-ext --enable-mutable-globals --enable-nontrapping-float-to-int --enable-reference-types --enable-multivalue"
work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
wasm-split --instrument "$1" -o "$work/instrumented.wasm" --profile-export=__write_profile $features
node scripts/profile.js "$work/instrumented.wasm" "$work/profile"
wasm-split "$1" --profile="$work/profile" -o1 "$2/tinytypst.wasm" -o2 "$2/deferred.wasm" --export-prefix=% $features
