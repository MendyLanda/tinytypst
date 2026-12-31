#!/bin/bash
# Builds the package into dist/. With --suite, builds the engine for the test
# suite with the same settings instead, into build/suite/.
set -euo pipefail
cd "$(dirname "$0")/.."
scripts/check-patches.sh
target=${CARGO_TARGET_DIR:-target}
level=${OPT_LEVEL:-s}
optimize() {
  wasm-opt "$1" -o "$2" --strip-debug --strip-producers --converge "-O${WASM_OPT_LEVEL:-s}" \
    --enable-bulk-memory --enable-sign-ext --enable-mutable-globals \
    --enable-nontrapping-float-to-int --enable-reference-types --enable-multivalue
}
wasm=wasm32-unknown-unknown/release
if [ "${1:-}" = --suite ]; then
  scripts/variant.sh "$target/suite" "$level" -p tinytypst-engine --features suite
  scripts/variant.sh "$target/pdfimage" z -p tinytypst-pdfimage
  optimize "$target/suite/$wasm/tinytypst_engine.wasm" build/suite/tinytypst.wasm &
  optimize "$target/pdfimage/$wasm/tinytypst_pdfimage.wasm" build/suite/pdfimage.wasm &
  wait
  exit
fi
rm -rf dist && mkdir -p dist
scripts/variant.sh "$target/engine" "$level" -p tinytypst-engine
scripts/variant.sh "$target/pdfimage" z -p tinytypst-pdfimage
optimize "$target/engine/$wasm/tinytypst_engine.wasm" dist/tinytypst.wasm &
optimize "$target/pdfimage/$wasm/tinytypst_pdfimage.wasm" dist/pdfimage.wasm &
wait
cp js/* dist/
cp -r build/packs dist/packs
node scripts/size.js dist
