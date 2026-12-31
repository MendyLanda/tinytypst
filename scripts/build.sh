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
  out=build/suite features="--features suite" name=suite
else
  out=dist features= name=engine
  rm -rf dist && mkdir -p dist
fi
# The builds are independent of each other.
scripts/variant.sh "$target/$name" "$level" -p tinytypst-engine $features &
engine=$!
scripts/variant.sh "$target/extra" z -p tinytypst-pdfimage -p tinytypst-collate
optimize "$target/extra/$wasm/tinytypst_pdfimage.wasm" "$out/pdf.wasm" &
pdf=$!
optimize "$target/extra/$wasm/tinytypst_collate.wasm" "$out/collate.wasm"
wait $pdf
wait $engine
optimize "$target/$name/$wasm/tinytypst_engine.wasm" "$out/tinytypst.wasm"
if [ "$out" = dist ]; then
  cp js/* dist/
  cp -r build/packs dist/packs
fi
